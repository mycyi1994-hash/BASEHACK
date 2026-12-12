import { engineEnv } from "@/lib/engine/api-helpers";
import { EngineRepository } from "@/lib/engine/repository";
import { SettlementClient } from "@/lib/engine/settlement";
import { ToolInputError, type McpTool } from "@/lib/mcp/server";
import { STATE_CONFIRMED, STATE_DOCUMENT_PREFIX, STATE_HISTORY, type Publication } from "@/lib/stocks/cycle";
import {
  FUND_CLAIM_MICROS, FUND_DEPLOYMENT, FUND_MIN_INVESTMENT_MICROS, FUND_WALLET_CHAIN, POOL_FEE_BPS, POOL_ORDER_SECONDS,
  fundCalls, poolCalls, pricePerShare, readChainTime, readFundAccount, routeOrder, withSlippage, type TransactionCall,
} from "@/lib/stocks/fund";
import { readLiquidity } from "@/lib/stocks/liquidity";
import { readLatestNav, type OnchainNav } from "@/lib/stocks/onchain";
import { verifyComposition } from "@/lib/stocks/proof";
import { attributed, builderCodeSuffix } from "@/lib/builder-code";
import { frozenLabel, gaugeUnitsOf, readDexNavGauge } from "@/lib/stocks/dex-nav-gauge";
import type { Composition } from "@/lib/stocks/basket";
import { formatFeePips, readV4Quote, v4PoolDeployment, v4SwapCalls, type V4Deployment } from "@/lib/stocks/v4-liquidity";
import { rangeErrorMessage, rangePoolDeployment } from "@/lib/stocks/range-liquidity";
import { NotDeployedError, isDeployed, isFundDeployed } from "@/lib/deployment";
import { FAUCET_TERMS } from "@/lib/faucet-terms";
import { GET as readNavApi } from "../api/v1/mag7/route";
import { GET as readPoolsApi } from "../api/v1/mag7/pools/route";
import { GET as readActivityApi } from "../api/v1/mag7/activity/route";
import { GET as readCallsApi } from "../api/v1/mag7/calls/route";
import { GET as readPutsApi } from "../api/v1/mag7/puts/route";
import { indexDetailResponse, indexListResponse } from "@/lib/stocks/indexes-api";
import { FactoryNotDeployedError } from "@/lib/stocks/index-builder";
import { cachedSessionBody } from "@/lib/stocks/session-api";

// The tools Basegate's MCP server offers (lib/mcp/server.ts): reads of MAG7 on Base Sepolia for AI
// agents, built on the public APIs and the same checks the Transparency page runs. None signs or
// writes. Demo dollars and MAG7 on Base Sepolia have no value.

const ONE = 1_000_000n;
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
/** "99.754470" from micros, six decimals; "-0.050500" below zero. */
const usd = (micros: bigint | string) => { const value = BigInt(micros); const size = value < 0n ? -value : value; return `${value < 0n ? "-" : ""}${size / ONE}.${(size % ONE).toString().padStart(6, "0")}`; };
const mag7 = usd;
const NO_INPUT = { type: "object" as const, properties: {}, additionalProperties: false };
const DEMO = "Base Sepolia with demo dollars (dUSD) that have no value. Not investment advice or an offer.";
type Venue = "fund" | "pool" | "v4" | "range";
const VENUE_ACTIONS: Record<"buy" | "sell", Record<Venue, string>> = {
  buy: { fund: "Invest at the fund at the NAV", pool: "Buy on the constant-product pool", v4: "Buy on the Uniswap v4 pool", range: "Buy on the range pool" },
  sell: { fund: "Redeem at the fund at the NAV", pool: "Sell on the constant-product pool", v4: "Sell on the Uniswap v4 pool", range: "Sell on the range pool" },
};
const ORDERS_PAUSED = "The latest NAV record is over an hour old, so the fund, the lending market and the two NAV-guarded pools (Uniswap v4 and the range pool) refuse orders until the next record. The constant-product pool still trades, at its own price, which drifts from the NAV while no record lands.";

async function json(response: Response): Promise<Record<string, unknown>> {
  if (!response.ok) {
    // An API reading a contract that is not deployed says so; the tool says the same.
    const body = await response.json().catch(() => null) as { code?: string } | null;
    if (body?.code === "not_deployed") throw new NotDeployedError([]);
    throw new Error(`upstream ${response.status}`);
  }
  return await response.json() as Record<string, unknown>;
}

/** The latest record on Base Sepolia and the document it fingerprints, checked as the Transparency page checks it. */
async function verifiedRecord(): Promise<{ record: OnchainNav; publication: Publication | null; checks: Awaited<ReturnType<typeof verifyComposition>> | null; registry: string }> {
  const env = engineEnv();
  if (!isDeployed("registry")) throw new NotDeployedError(["registry"]);
  const registry = env.NAV_REGISTRY_ADDRESS ?? "";
  if (!/^0x[a-fA-F0-9]{40}$/.test(registry)) throw new Error("registry not configured");
  const settlement = new SettlementClient(env);
  const record = await readLatestNav(settlement.rpcUrl, registry, { chainId: settlement.chain.chainId });
  const repo = new EngineRepository(env.DB);
  const [history, confirmed, document] = await Promise.all([
    repo.getState(STATE_HISTORY), repo.getState(STATE_CONFIRMED), repo.getState(`${STATE_DOCUMENT_PREFIX}${record.holdingsHash}`),
  ]);
  const entries = [
    ...(history ? JSON.parse(history.value) as Publication[] : []),
    ...(confirmed ? [JSON.parse(confirmed.value) as Publication] : []),
    ...(document ? [JSON.parse(document.value) as Publication] : []),
  ];
  const publication = entries.find(entry => entry.holdingsHash.toLowerCase() === record.holdingsHash.toLowerCase() && typeof entry.canonical === "string") ?? null;
  return { record, publication, checks: publication ? await verifyComposition(publication.canonical, record) : null, registry };
}

/** The DEX-vs-NAV gauge for a record's units, read from Base mainnet now; its reason when it cannot be read. */
async function dexVsNav(composition: Composition) {
  const gauge = await readDexNavGauge(gaugeUnitsOf(composition));
  if (gauge.state === "unavailable") return gauge;
  return {
    state: gauge.state, label: gauge.frozenSince ? frozenLabel(gauge.frozenSince, undefined, gauge.feedsLive) : null, feedsLive: gauge.feedsLive, poolsReadAt: gauge.pools.blockTime,
    constituents: gauge.rows.map(row => ({ symbol: row.symbol, poolUsd: usd(row.poolMicros), navFeedUsd: usd(row.navMicros), gapPercent: (row.gapBps / 100).toFixed(2), feedUpdatedAt: row.feedUpdatedAt })),
    basket: gauge.basket.state === "unavailable" ? gauge.basket : { state: gauge.basket.state, dexUsd: usd(gauge.basket.dexMicros), navUsd: usd(gauge.basket.navMicros), gapPercent: (gauge.basket.gapBps / 100).toFixed(2) },
    // Only while the US session is closed. Indicative: a DEX TWAP, never a NAV.
    indicative: gauge.indicative === null ? null : gauge.indicative.state === "unavailable" ? gauge.indicative
      : { state: "indicative", label: gauge.indicative.label, notANav: true, valueUsd: usd(BigInt(gauge.indicative.valueMicros)), frozenNavUsd: usd(BigInt(gauge.indicative.frozenNavMicros)), gapPercent: (gauge.indicative.gapBps / 100).toFixed(2), windowMinutes: gauge.indicative.windowSeconds / 60, readAt: gauge.indicative.blockTime },
  };
}

/** An amount argument: a positive number of at most six decimals, as micros. */
function amountMicros(value: unknown, label: string, min: bigint, max: bigint): bigint {
  const text = typeof value === "number" ? String(value) : typeof value === "string" ? value.replace(/[,$\s]/g, "") : "";
  const match = /^(\d+)(?:\.(\d{1,6}))?$/.exec(text);
  if (!match) throw new ToolInputError(`${label} must be a positive number with at most six decimals.`);
  const micros = BigInt(match[1]) * ONE + BigInt((match[2] ?? "").padEnd(6, "0"));
  if (micros < min || micros > max) throw new ToolInputError(`${label} must be between ${usd(min)} and ${usd(max)}.`);
  return micros;
}

export function mag7Tools(origin: string): McpTool[] {
  const page = (path: string) => `${origin}${path}`;
  // The latest NAV record, stale or not: the fund accepts it for an hour (validUntil).
  const lastRecord = async () => {
    try {
      const nav = (await json(await readNavApi(new Request(page("/api/v1/mag7"))))).nav as Record<string, string>;
      const validUntil = Date.parse(nav.validUntil);
      return { navMicros: BigInt(nav.perShareMicros), effectiveAt: nav.effectiveAt, open: Number.isFinite(validUntil) && Date.now() < validUntil };
    } catch {
      return null;
    }
  };
  /** How far an order's price per share is from the last NAV, in percent: above it buying, below it selling. */
  const gapToNav = (side: "buy" | "sell", amount: bigint, out: bigint, navMicros: bigint) => {
    const perShare = side === "buy" ? pricePerShare(amount, out) : pricePerShare(out, amount);
    return Number((perShare - navMicros) * 10_000n / navMicros) / 100;
  };
  const gapNote = (side: "buy" | "sell", gap: number, record: { navMicros: bigint; effectiveAt: string }) =>
    `That price is ${Math.abs(gap).toFixed(2)}% ${gap >= 0 ? "above" : "below"} the last NAV of $${usd(record.navMicros)} (recorded at ${record.effectiveAt}); ${side === "buy" ? "buying" : "selling"} there ${(side === "buy") === (gap >= 0) ? "costs" : "gains"} that much against the NAV.`;
  return [
    {
      name: "get_mag7_nav",
      title: "MAG7 NAV on Base Sepolia",
      description: "The latest net asset value per MAG7 share, read from the NAV registry on Base Sepolia at call time: the price per share, when its prices were taken, until when the fund accepts it, the shares outstanding, and the recording transaction. Prices come from Coinbase Chainlink NAV feeds on Base every five minutes.",
      inputSchema: NO_INPUT,
      run: async () => {
        const body = await json(await readNavApi(new Request(page("/api/v1/mag7"))));
        const nav = body.nav as Record<string, string>;
        const validUntil = Date.parse(nav.validUntil);
        return {
          ticker: "MAG7", name: "Magnificent 7 Basket", constituents: (body.product as { constituents: string[] }).constituents,
          navUsd: nav.perShareUsd, effectiveAt: nav.effectiveAt, recordedAt: nav.recordedAt, validUntil: nav.validUntil,
          usableForOrders: Number.isFinite(validUntil) && Date.now() < validUntil, ageSeconds: Math.max(0, Math.round((Date.now() - Date.parse(nav.effectiveAt)) / 1000)),
          ...(Number.isFinite(validUntil) && Date.now() < validUntil ? {} : { ordersNote: ORDERS_PAUSED }),
          sharesOutstanding: mag7(nav.sharesOutstandingMicros), holdingsHash: nav.holdingsHash,
          record: body.record, pricedBy: "Coinbase Chainlink NAV feeds on Base", feed: body.feed,
          verifyYourself: page("/products/mag7/transparency"), environment: DEMO,
        };
      },
    },
    {
      name: "verify_mag7_nav",
      title: "Verify the MAG7 NAV record",
      description: "Checks the latest MAG7 record on Base Sepolia against its document: the SHA-256 of the document's exact bytes must equal the fingerprint in the registry, every holding's units × price must add up exactly to the recorded NAV, and no price may be older than the record's time. Returns each check with its detail and the record it checked.",
      inputSchema: NO_INPUT,
      run: async () => {
        const { record, publication, checks, registry } = await verifiedRecord();
        const verified = checks?.hash.state === "pass" && checks.nav.state === "pass";
        return {
          verified,
          checks: checks ? { fingerprint: checks.hash, arithmetic: checks.nav } : { fingerprint: { state: "pending", detail: "This server no longer keeps the document of this record; the record on Base Sepolia still stands." } },
          record: {
            navUsd: usd(record.navPerShareMicros), effectiveAt: record.effectiveAt, recordedAt: record.publishedAt, holdingsHash: record.holdingsHash,
            registry, chainId: FUND_DEPLOYMENT.chainId, transactionHash: publication?.txHash ?? null,
            explorerUrl: publication?.txHash ? `${FUND_DEPLOYMENT.explorerUrl}/tx/${publication.txHash}` : null,
          },
          note: "Basegate's server ran these checks against a direct read of Base Sepolia. Anyone can run the same checks in a browser at the Transparency page, or on a downloaded evidence file with `npm run verify:evidence`. They show the record is consistent with its document; they cannot show the prices themselves are right, which the publisher compares with the tokens' Aerodrome pools on Base mainnet before recording.",
          verifyYourself: page("/products/mag7/transparency"), environment: DEMO,
        };
      },
    },
    {
      name: "get_mag7_holdings",
      title: "What one MAG7 share holds",
      description: "The Coinbase tokenized stocks one MAG7 share tracks in the latest verified record (the demo fund on Base Sepolia holds none of them): each token's Base mainnet address, units per share, NAV-feed price (with the feed, its last update and the token multiplier it includes), value per share and weight, and the live gap between each token's deepest Aerodrome pool on Base and its NAV feed, with the basket valued at the pools against the NAV.",
      inputSchema: NO_INPUT,
      run: async () => {
        const { record, checks } = await verifiedRecord();
        const composition = checks?.composition;
        if (!composition) throw new Error("composition unavailable");
        return {
          navUsd: usd(composition.navPerShareMicros), asOf: composition.asOf, basketFixedAt: composition.basketFixedAt, verified: checks.hash.state === "pass" && checks.nav.state === "pass",
          holdings: composition.holdings.map(holding => ({
            symbol: holding.symbol, tokenAddress: holding.address, chain: "Base mainnet (8453)",
            unitsPerShare: (Number(BigInt(holding.unitsWad)) / 1e18).toString(), priceUsd: usd(holding.priceMicros), valuePerShareUsd: usd(holding.valueMicros),
            weightPercent: (Number(BigInt(holding.valueMicros) * 10_000n / BigInt(composition.navPerShareMicros)) / 100).toFixed(2), priceTime: holding.priceTime, priceSource: holding.priceSource, feed: holding.feed ?? null, feedUpdatedAt: holding.feedUpdatedAt ?? null, multiplier: holding.multiplier ?? null,
          })),
          holdingsHash: record.holdingsHash,
          dexVsNav: await dexVsNav(composition),
          note: "The testnet fund issues MAG7 at this NAV but holds no tokenized stocks; the units say what a share tracks. dexVsNav compares each token's deepest Aerodrome pool on Base with its NAV feed now, and these units at the pools with the same units at the feeds; outside the US session the feeds are frozen while the pools trade.",
          environment: DEMO,
        };
      },
    },
    {
      name: "quote_mag7_order",
      title: "Quote a MAG7 order",
      description: "What an order of MAG7 would get right now at each venue on Base Sepolia: the fund at the recorded NAV (no fee), the MAG7/dUSD constant-product pool (0.3% fee) and the Uniswap v4 pool held at the NAV (a fee from 0.30% to 1.00% as the record ages; while the US market is closed, 1% rising to 5% over 24 hours for a trade away from the last NAV, marketClosed true), and which gives the most. Buying, amount is in demo dollars; selling, in MAG7. Quotes only: the user places the order with their own wallet.",
      inputSchema: {
        type: "object",
        properties: {
          side: { type: "string", enum: ["buy", "sell"], description: "buy MAG7 with demo dollars, or sell MAG7 for them" },
          amount: { type: "number", description: "buy: demo dollars to spend (10 to 1,000,000); sell: MAG7 to sell (0.000001 to 100,000)" },
        },
        required: ["side", "amount"],
        additionalProperties: false,
      },
      run: async (args) => {
        const side = args.side;
        if (side !== "buy" && side !== "sell") throw new ToolInputError("side must be \"buy\" or \"sell\".");
        const amount = side === "buy" ? amountMicros(args.amount, "amount (demo dollars)", FUND_MIN_INVESTMENT_MICROS, 1_000_000n * ONE) : amountMicros(args.amount, "amount (MAG7)", 1n, 100_000n * ONE);
        if (!isFundDeployed() || !isDeployed("pool")) throw new NotDeployedError(["fund", "pool"]);
        const V4_POOL_DEPLOYMENT = v4PoolDeployment();
        const RANGE_POOL_DEPLOYMENT = rangePoolDeployment();
        const [{ pool }, v4, range, record] = await Promise.all([
          readLiquidity(null),
          V4_POOL_DEPLOYMENT ? readV4Quote(V4_POOL_DEPLOYMENT, side, amount, ZERO_ADDRESS).catch(() => null) : Promise.resolve(null),
          RANGE_POOL_DEPLOYMENT ? readV4Quote(RANGE_POOL_DEPLOYMENT, side, amount, ZERO_ADDRESS, { describe: rangeErrorMessage }).catch(() => null) : Promise.resolve(null),
          lastRecord(),
        ]);
        const nav = pool.nav.navMicros;
        const route = routeOrder(side, amount, nav, pool);
        const out = (micros: bigint | null) => micros === null ? null : side === "buy" ? `${mag7(micros)} MAG7` : `${usd(micros)} dUSD`;
        const price = (micros: bigint | null) => micros === null ? null : usd(side === "buy" ? pricePerShare(amount, micros) : pricePerShare(micros, amount));
        const venues = {
          fund: { name: side === "buy" ? "Invest at the fund at the NAV" : "Redeem at the fund at the NAV", receive: out(route.fund), pricePerShareUsd: route.fund === null ? null : nav === null ? null : usd(nav), fee: "none",
            unavailable: route.fund === null ? (nav === null ? ORDERS_PAUSED : "The fund takes buys of at least $10.") : null },
          pool: { name: "MAG7/dUSD constant-product pool", receive: out(route.pool), pricePerShareUsd: price(route.pool), fee: `${Number(POOL_FEE_BPS) / 100}%`, unavailable: route.pool === null ? "No liquidity for this order." : null },
          v4: V4_POOL_DEPLOYMENT ? { name: "Uniswap v4 pool held at the NAV", receive: out(v4?.amountOut ?? null), pricePerShareUsd: price(v4?.amountOut ?? null),
            fee: v4?.feePips != null ? formatFeePips(v4.feePips) : null, marketClosed: v4?.marketClosed ?? null, unavailable: v4 === null ? "The v4 pool could not be quoted right now." : v4.reason } : null,
          range: RANGE_POOL_DEPLOYMENT ? { name: "Range pool of providers' own bins, guarded by the NAV", receive: out(range?.amountOut ?? null), pricePerShareUsd: price(range?.amountOut ?? null),
            fee: range?.feePips != null ? formatFeePips(range.feePips) : null, marketClosed: range?.marketClosed ?? null, unavailable: range === null ? "The range pool could not be quoted right now." : range.reason } : null,
        };
        const candidates: Array<[string, bigint | null]> = [["fund", route.fund], ["pool", route.pool], ["v4", v4?.amountOut ?? null], ["range", range?.amountOut ?? null]];
        const best = candidates.reduce<[string, bigint] | null>((top, [name, value]) => value !== null && (top === null || value > top[1]) ? [name, value] : top, null);
        // Each venue's price against the last NAV record, stale or not, and a warning when the one that gives the most is far from it.
        const gaps = record ? Object.fromEntries(candidates.filter(([, value]) => value !== null).map(([name, value]) => [name, gapToNav(side, amount, value!, record.navMicros)])) : {};
        const bestGap = best && record ? gaps[best[0]] : null;
        const warnings = [
          ...(record && !record.open ? [ORDERS_PAUSED] : []),
          ...(bestGap !== null && record && Math.abs(bestGap) > 2 ? [gapNote(side, bestGap, record)] : []),
        ];
        return {
          side, amount: side === "buy" ? `${usd(amount)} dUSD` : `${mag7(amount)} MAG7`, navUsd: nav === null ? null : usd(nav),
          lastNav: record ? { navUsd: usd(record.navMicros), effectiveAt: record.effectiveAt, ordersOpen: record.open } : null,
          venues, vsLastNavPercent: gaps, best: best?.[0] ?? null, ...(warnings.length ? { warnings } : {}),
          howToExecute: `Open ${page("/products/mag7")}, connect a wallet on Base Sepolia, and the order panel routes to the best venue; or call prepare_mag7_order for the transactions a wallet would sign. Every order needs the user's own signature.`,
          environment: DEMO,
        };
      },
    },
    {
      name: "prepare_mag7_order",
      title: "Prepare a MAG7 order for a wallet to sign",
      description: "The unsigned transactions a wallet would sign on Base Sepolia (chain 84532) to place a MAG7 order where it gets the most right now, or at the venue named: claiming demo dollars when buying with too few, an approval when the allowance falls short, then the order, with a minimum of the quote less 1% and, at a pool, a ten-minute deadline. Nothing is signed or sent here: the wallet signs each transaction in order, after the one before is mined, and the order should be dry-run first. While the NAV record is over an hour old the fund and the NAV-guarded pools refuse orders, so only the constant-product pool can be offered.",
      inputSchema: {
        type: "object",
        properties: {
          side: { type: "string", enum: ["buy", "sell"], description: "buy MAG7 with demo dollars, or sell MAG7 for them" },
          amount: { type: "number", description: "buy: demo dollars to spend (10 to 1,000,000); sell: MAG7 to sell (0.000001 to 100,000)" },
          wallet: { type: "string", description: "the 0x address that will sign; its balances and allowances are read from Base Sepolia" },
          venue: { type: "string", enum: ["best", "fund", "pool", "v4", "range"], description: "where to place the order; best, the default, is the venue that gives the most" },
        },
        required: ["side", "amount", "wallet"],
        additionalProperties: false,
      },
      run: async (args) => {
        const side = args.side;
        if (side !== "buy" && side !== "sell") throw new ToolInputError("side must be \"buy\" or \"sell\".");
        const amount = side === "buy" ? amountMicros(args.amount, "amount (demo dollars)", FUND_MIN_INVESTMENT_MICROS, 1_000_000n * ONE) : amountMicros(args.amount, "amount (MAG7)", 1n, 100_000n * ONE);
        if (typeof args.wallet !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(args.wallet)) throw new ToolInputError("wallet must be a 0x address of 40 hex digits.");
        const wallet = args.wallet.toLowerCase();
        const asked = args.venue ?? "best";
        if (asked !== "best" && asked !== "fund" && asked !== "pool" && asked !== "v4" && asked !== "range") throw new ToolInputError("venue must be best, fund, pool, v4 or range.");
        if (!isFundDeployed() || !isDeployed("pool")) throw new NotDeployedError(["fund", "pool"]);
        const pools: Record<"v4" | "range", V4Deployment | null> = { v4: v4PoolDeployment(), range: rangePoolDeployment() };
        const [account, v4, range, chainTime, record] = await Promise.all([
          readFundAccount(wallet),
          pools.v4 ? readV4Quote(pools.v4, side, amount, wallet).catch(() => null) : Promise.resolve(null),
          pools.range ? readV4Quote(pools.range, side, amount, wallet, { describe: rangeErrorMessage }).catch(() => null) : Promise.resolve(null),
          readChainTime().catch(() => 0),
          lastRecord(),
        ]);
        const nav = account.nav.navMicros;
        const route = routeOrder(side, amount, nav, account.pool);
        const outs: Record<Venue, bigint | null> = { fund: route.fund, pool: route.pool, v4: v4?.amountOut ?? null, range: range?.amountOut ?? null };
        const why: Record<Venue, string> = {
          fund: nav === null ? ORDERS_PAUSED : "The fund takes buys of at least $10.",
          pool: "The constant-product pool has no liquidity for this order.",
          v4: v4?.reason ?? "The v4 pool could not be quoted right now.",
          range: range?.reason ?? "The range pool could not be quoted right now.",
        };
        const venue: Venue | null = asked === "best"
          ? (Object.keys(outs) as Venue[]).reduce<Venue | null>((top, name) => outs[name] !== null && (top === null || outs[name]! > outs[top]!) ? name : top, null)
          : asked;
        const now = Math.max(Math.floor(Date.now() / 1000), chainTime);
        const held = side === "buy" ? account.dollarsMicros : account.sharesMicros;
        const base = {
          chain: FUND_WALLET_CHAIN, from: wallet, side, amount: side === "buy" ? `${usd(amount)} dUSD` : `${mag7(amount)} MAG7`,
          balance: side === "buy" ? `${usd(held)} dUSD` : `${mag7(held)} MAG7`, ...(account.gasWei < FAUCET_TERMS.lowWei ? { gas: `The wallet has almost no test ETH for gas: ${page("/pools")} or POST /api/faucet gives 0.0005 once.` } : {}),
          environment: DEMO,
        };
        const out = venue ? outs[venue] : null;
        if (!venue || out === null) return { ...base, venue, transactions: [], unavailable: venue ? why[venue] : "No venue can fill this order right now." };
        const receive = (micros: bigint) => side === "buy" ? `${mag7(micros)} MAG7` : `${usd(micros)} dUSD`;
        const gap = record ? gapToNav(side, amount, out, record.navMicros) : null;
        // While orders are paused only the constant-product pool trades, at a price that drifts from the NAV: it is prepared only when asked for by name.
        if (asked === "best" && nav === null) {
          return { ...base, venue: null, transactions: [], unavailable: `${ORDERS_PAUSED}${gap !== null && record ? ` ${gapNote(side, gap, record)}` : ""} Name venue "pool" to trade there anyway.` };
        }
        const warning = gap !== null && record && Math.abs(gap) > 2 ? gapNote(side, gap, record) : null;
        const minimum = withSlippage(out);
        const deadline = now + POOL_ORDER_SECONDS;
        const swap = venue === "v4" || venue === "range" ? v4SwapCalls(pools[venue]!) : null;
        const order: TransactionCall = venue === "fund" ? (side === "buy" ? fundCalls.invest(amount, minimum) : fundCalls.redeem(amount, minimum))
          : swap ? swap.swap(side, amount, minimum, deadline)
          : side === "buy" ? poolCalls.buy(amount, minimum, deadline) : poolCalls.sell(amount, minimum, deadline);
        // What the order spends is approved to whoever takes it: the fund, the pool or the v4 router. Redeeming burns MAG7 and needs none.
        const allowance = venue === "fund" ? (side === "buy" ? account.allowanceMicros : null)
          : swap ? (venue === "v4" ? v4 : range)!.allowanceMicros
          : side === "buy" ? account.poolDollarAllowanceMicros : account.poolShareAllowanceMicros;
        const approval = allowance === null || allowance >= amount ? null
          : venue === "fund" ? fundCalls.approve(amount)
          : swap ? (side === "buy" ? swap.approveDollars(amount) : swap.approveShares(amount))
          : side === "buy" ? poolCalls.approveDollars(amount) : poolCalls.approveShares(amount);
        const claim = side === "buy" && held < amount && account.nextClaimAt <= now;
        // Each call carries the Builder Code suffix when one is configured (lib/builder-code.ts).
        const suffix = builderCodeSuffix(engineEnv().BASE_BUILDER_CODE);
        const transactions = [
          ...(claim ? [{ ...attributed(fundCalls.claim(), suffix), value: "0x0", purpose: `Claim ${usd(FUND_CLAIM_MICROS)} demo dollars (once a day)` }] : []),
          ...(approval ? [{ ...attributed(approval, suffix), value: "0x0", purpose: side === "buy" ? `Approve ${usd(amount)} demo dollars` : `Approve ${mag7(amount)} MAG7` }] : []),
          { ...attributed(order, suffix), value: "0x0", purpose: `${VENUE_ACTIONS[side][venue]}: at least ${receive(minimum)}` },
        ];
        return {
          ...base, venue, receive: receive(out), minimumReceive: receive(minimum), ...(venue === "fund" ? {} : { deadline: new Date(deadline * 1000).toISOString() }),
          ...(gap !== null ? { vsLastNavPercent: gap } : {}), ...(warning ? { warning } : {}),
          enough: held >= amount || (claim && held + FUND_CLAIM_MICROS >= amount),
          transactions,
          howToSign: "Send each transaction from the wallet with eth_sendTransaction, in order, each after the one before it is mined, and dry-run the order with eth_call first. The quote is for the latest block: if the price moves past the minimum, the order reverts rather than filling worse.",
        };
      },
    },
    {
      name: "get_mag7_pools",
      title: "MAG7 liquidity pools",
      description: "The MAG7/dUSD pools on Base Sepolia: the constant-product pool, the Uniswap v4 pool held at the NAV and the range pool of providers' own bins. For each: price, fee, value at the NAV, and for the first two what their trades made or lost for their liquidity providers at the NAV over the same NAV records (the constant-product pool loses to arbitrage after each record; the v4 pool moves to the NAV first). When the NAV record is over an hour old, values at the NAV are null and navUnavailable says why",
      inputSchema: NO_INPUT,
      run: async () => {
        const body = await json(await readPoolsApi());
        const pools = (body.pools as Array<Record<string, unknown>>).map(pool => ({
          id: pool.id, type: pool.type, valueUsd: pool.valueMicros ? usd(pool.valueMicros as string) : null, priceUsd: pool.priceMicros ? usd(pool.priceMicros as string) : null, navUsd: pool.navMicros ? usd(pool.navMicros as string) : null,
          fee: pool.feeBps !== undefined ? `${Number(pool.feeBps) / 100}%` : pool.feePips != null ? formatFeePips(Number(pool.feePips)) : null,
          ...(pool.navMicros ? {} : { navUnavailable: (pool.navUnavailable as string | null | undefined) ?? ORDERS_PAUSED }),
          lpResult: pool.lpResult && {
            trades: (pool.lpResult as Record<string, unknown>).trades, resultUsd: usd((pool.lpResult as Record<string, string>).resultMicros),
            lostToArbitrageUsd: usd((pool.lpResult as Record<string, string>).arbitrageResultMicros), arbitrages: (pool.lpResult as Record<string, unknown>).arbitrages,
            per10kPerYearUsd: (pool.lpResult as Record<string, string | null>).per10kYearMicros ? usd((pool.lpResult as Record<string, string>).per10kYearMicros) : null,
            repegs: (pool.lpResult as Record<string, unknown>).repegs ?? null,
          },
          explorerUrl: pool.explorerUrl,
        }));
        return { pools, lpResultsWindow: body.lpResults, page: page("/pools"), environment: DEMO };
      },
    },
    {
      name: "get_index",
      title: "User-created stock indexes on Base",
      description: "Indexes anyone created with Basegate's index factory on Base mainnet: each is a basket of up to ten Coinbase tokenized stocks with chosen weights, started at $100 and priced on chain from the Coinbase Chainlink NAV feeds as its own Chainlink-compatible feed. Without an address: the newest indexes and their NAV now. With an address: its constituents, weights and units, its on-chain NAV and the NAV recomputed from the same feed reads. While the factory is not deployed on Base, it says so.",
      inputSchema: { type: "object", properties: { address: { type: "string", pattern: "^0x[0-9a-fA-F]{40}$", description: "an index's address; omit for the list" } }, additionalProperties: false },
      run: async (args) => {
        if (args.address !== undefined && (typeof args.address !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(args.address))) throw new ToolInputError("address must be 0x followed by 40 hexadecimal characters.");
        const response = args.address === undefined ? await indexListResponse() : await indexDetailResponse(args.address as string);
        const body = await response.json() as Record<string, unknown>;
        if (body.code === "not_deployed") throw new FactoryNotDeployedError();
        if (body.code === "not_found") throw new ToolInputError(String(body.error));
        if (!response.ok) throw new Error(String(body.error ?? "Base could not be read."));
        return { ...body, page: page(args.address === undefined ? "/indexes" : `/indexes/${String(args.address).toLowerCase()}`), environment: "Base mainnet, read only. An index is a price feed, not a fund: nothing here holds or sells its stocks." };
      },
    },
    {
      name: "get_session_status",
      title: "US equity session, by the calendar and on chain",
      description: "Whether the US equity session is open now, and when it next opens or closes: by Basegate's NYSE calendar (holidays and early closes included) in two modes, extended hours (Mon–Fri 04:00–20:00 New York) and feed hours (Sunday 20:00 to Friday 20:00 New York, while the Coinbase NAV feeds update), and by each GrabitSessionGuard contract pinned on Base and Base Sepolia, read live, with whether the contract agrees with the calendar. A guard that is not deployed says so; one that cannot be read says unavailable.",
      inputSchema: NO_INPUT,
      run: async () => ({ ...(await cachedSessionBody()), page: page("/status"), environment: "Read only: the calendar and public chain state. Nothing here transacts." }),
    },
    {
      name: "get_mag7_market_activity",
      title: "MAG7 market activity",
      description: "The latest events of the MAG7 market on Base Sepolia, newest first: investments and redemptions at the NAV, trades in the pools, the keeper's arbitrage, liquidity and lending, each with its transaction; and the last 24 hours' trades and volume.",
      inputSchema: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 40, description: "rows to return, 10 if not given" } }, additionalProperties: false },
      run: async (args) => {
        const limit = args.limit === undefined ? 10 : Number(args.limit);
        if (!Number.isInteger(limit) || limit < 1 || limit > 40) throw new ToolInputError("limit must be a whole number from 1 to 40.");
        const body = await json(await readActivityApi());
        const rows = (body.rows as Array<Record<string, unknown>>).slice(0, limit).map(row => ({
          kind: row.kind, at: row.at, dollars: row.dollarsMicros ? usd(row.dollarsMicros as string) : null, mag7: row.sharesMicros ? mag7(row.sharesMicros as string) : null,
          navUsd: row.navMicros ? usd(row.navMicros as string) : null, account: row.account, explorerUrl: row.explorerUrl,
        }));
        const day = body.day as Record<string, unknown>;
        return {
          last24h: { trades: day.trades, volumeUsd: usd(day.volumeMicros as string), arbitrages: day.arbitrages, arbitrageEarnedUsd: usd(day.earnedMicros as string), loanActions: day.loans, complete: day.complete },
          rows, environment: DEMO,
        };
      },
    },
    {
      name: "get_mag7_calls",
      title: "MAG7 covered call desk",
      description: "The covered call desk on Base Sepolia (GrabitCallDesk): MAG7 holders deposit shares for a weekly epoch and receive the premiums of one-week calls the desk sells on them for demo dollars. Returns the fixed terms (strike above the starting NAV, volatility, rate), the current epoch (strike, expiry, MAG7 deposited and sold, premiums), the price of one call now as the contract computes it by Black–Scholes with this server's recomputation beside it, the next epoch's deposits, and settled epochs. Calls settle in MAG7 against the first NAV record at or after expiry.",
      inputSchema: NO_INPUT,
      run: async () => {
        const body = await json(await readCallsApi());
        const epoch = (value: unknown) => {
          if (!value) return null;
          const e = value as Record<string, unknown> & { settlement: Record<string, unknown> | null };
          return {
            id: e.id, status: e.status, startedAt: e.startedAt, expiry: e.expiry, strikeUsd: usd(e.strikeMicros as string), startPremiumPerShareUsd: usd(e.startPremiumPerShareMicros as string),
            depositedMag7: mag7(e.depositedSharesMicros as string), soldMag7: mag7(e.soldSharesMicros as string), availableMag7: mag7(e.availableSharesMicros as string), premiumsUsd: usd(e.premiumsMicros as string),
            settlement: e.settlement && { navUsd: usd(e.settlement.navMicros as string), effectiveAt: e.settlement.effectiveAt, final: e.settlement.final, payoutMag7: e.settlement.payoutSharesMicros ? mag7(e.settlement.payoutSharesMicros as string) : null },
          };
        };
        const quote = body.quote as Record<string, unknown> | null;
        return {
          terms: body.terms, currentEpoch: epoch(body.currentEpoch),
          callPrice: !quote ? null : quote.perShareMicros === null ? { available: false, reason: quote.reason } : {
            available: true, perShareUsd: usd(quote.perShareMicros as string), navUsd: usd(quote.navMicros as string), navEffectiveAt: quote.navEffectiveAt,
            recomputedPerShareUsd: quote.recomputedPerShareMicros ? usd(quote.recomputedPerShareMicros as string) : null, recomputationMatches: quote.recomputationMatches,
          },
          nextEpoch: { id: (body.pendingEpoch as Record<string, unknown>).id, depositedMag7: mag7((body.pendingEpoch as Record<string, string>).depositedSharesMicros) },
          settled: (body.history as unknown[]).map(epoch), readAt: body.readAt, stale: body.stale, page: page("/options"), explorerUrl: (body.desk as Record<string, unknown>).explorerUrl, environment: DEMO,
        };
      },
    },
    {
      name: "get_mag7_puts",
      title: "MAG7 cash-secured put desk",
      description: "The cash-secured put desk on Base Sepolia (GrabitPutDesk): writers deposit demo dollars as collateral for a weekly epoch and receive the premiums of one-week puts on MAG7 the desk sells against it. Returns the fixed terms (strike below the starting NAV, volatility, rate), the current epoch (strike, expiry, collateral, the MAG7 it secures and the puts sold, premiums), the price of one put now as the contract computes it by Black–Scholes with this server's recomputation beside it, the next epoch's collateral, and settled epochs. Puts settle in demo dollars against the first NAV record at or after expiry and never pay more than the collateral.",
      inputSchema: NO_INPUT,
      run: async () => {
        const body = await json(await readPutsApi());
        const epoch = (value: unknown) => {
          if (!value) return null;
          const e = value as Record<string, unknown> & { settlement: Record<string, unknown> | null };
          return {
            id: e.id, status: e.status, startedAt: e.startedAt, expiry: e.expiry, strikeUsd: usd(e.strikeMicros as string), startPremiumPerShareUsd: usd(e.startPremiumPerShareMicros as string),
            collateralUsd: usd(e.collateralMicros as string), capacityMag7: mag7(e.capacitySharesMicros as string), soldMag7: mag7(e.soldSharesMicros as string), availableMag7: mag7(e.availableSharesMicros as string), premiumsUsd: usd(e.premiumsMicros as string),
            settlement: e.settlement && { navUsd: usd(e.settlement.navMicros as string), effectiveAt: e.settlement.effectiveAt, final: e.settlement.final, payoutUsd: e.settlement.payoutMicros ? usd(e.settlement.payoutMicros as string) : null },
          };
        };
        const quote = body.quote as Record<string, unknown> | null;
        return {
          terms: body.terms, currentEpoch: epoch(body.currentEpoch),
          putPrice: !quote ? null : quote.perShareMicros === null ? { available: false, reason: quote.reason } : {
            available: true, perShareUsd: usd(quote.perShareMicros as string), navUsd: usd(quote.navMicros as string), navEffectiveAt: quote.navEffectiveAt,
            recomputedPerShareUsd: quote.recomputedPerShareMicros ? usd(quote.recomputedPerShareMicros as string) : null, recomputationMatches: quote.recomputationMatches,
          },
          nextEpoch: { id: (body.pendingEpoch as Record<string, unknown>).id, collateralUsd: usd((body.pendingEpoch as Record<string, string>).collateralMicros) },
          settled: (body.history as unknown[]).map(epoch), readAt: body.readAt, stale: body.stale, page: page("/options/puts"), explorerUrl: (body.desk as Record<string, unknown>).explorerUrl, environment: DEMO,
        };
      },
    },
  ];
}
