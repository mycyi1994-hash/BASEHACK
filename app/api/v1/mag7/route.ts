import { engineEnv } from "@/lib/engine/api-helpers";
import { SettlementClient } from "@/lib/engine/settlement";
import { cachedRead } from "@/lib/read-cache";
import { POOL_FACTORY, POOL_TICK_SPACING, POOL_TOLERANCE, STOCK_POOLS } from "@/lib/stocks/pool-prices";
import { FEED_MAX_AGE_MS } from "@/lib/stocks/chainlink-prices";
import { STOCKS_CHAIN, STOCKS_CONSTITUENTS, STOCKS_PRODUCT } from "@/lib/stocks/basket";
import { COINBASE_API_URL } from "@/lib/stocks/coinbase-api";
import { COINBASE_STOCKS } from "@/lib/stocks/constituents";
import { marketSession, SESSION_TIME_ZONE } from "@/lib/stocks/market-session";
import { FUND_DEPLOYMENT } from "@/lib/stocks/fund";
import { navForRequest } from "@/lib/stocks/nav-api";
import { isDeployed, isFundDeployed, notDeployedBody } from "@/lib/deployment";

export const dynamic = "force-dynamic";

// Any site or app may read this: a public record, no cookies, no credentials.
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, OPTIONS", "Access-Control-Max-Age": "86400" };

function json(value: unknown, status: number, cache: string): Response {
  return new Response(JSON.stringify(value, null, 2), { status, headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": cache } });
}

/** GrabitBasketFund.MAX_NAV_AGE: orders and loans use a record for one hour after its time. */
const NAV_VALIDITY_MS = 3_600_000;
const usd = (micros: string) => `${BigInt(micros) / 1_000_000n}.${(BigInt(micros) % 1_000_000n).toString().padStart(6, "0")}`;

/**
 * Each Worker isolate keeps what it served for 30 seconds. Behind that, the once-a-minute cron's
 * snapshot is served while under 90 seconds old, and Base Sepolia is read only when it is older; when
 * Base Sepolia cannot be read, a snapshot up to 10 minutes old is served, marked stale.
 */
export const NAV_FRESH_MS = 30_000;
export const NAV_STALE_MS = 10 * 60_000;

/** The latest MAG7 NAV record, read from the registry on Base Sepolia at readAt. Reads only. */
export async function GET(request: Request) {
  if (!isFundDeployed() || !isDeployed("feed", "pool", "arbitrage", "keeper", "lending")) return json(notDeployedBody(), 503, "no-store");
  const env = engineEnv();
  const origin = new URL(request.url).origin;
  const registry = env.NAV_REGISTRY_ADDRESS ?? "";
  const settlement = new SettlementClient(env);
  try {
    const { value: read, stale: memoryStale } = await cachedRead("mag7-nav", () => navForRequest(env, NAV_STALE_MS), { freshMs: NAV_FRESH_MS, staleMs: NAV_STALE_MS });
    const { record, transactionHash, calculatedAt, wallets } = read.body;
    // A record taken while the fund's share count could not be read has no count: null, never the registry's 0.
    const recordedShares = read.body.sharesUnavailable ? null : record.sharesOutstandingMicros;
    const stale = memoryStale || read.stale;
    return json({
      product: { id: STOCKS_PRODUCT.id, ticker: "MAG7", name: "Magnificent 7 Basket", constituents: STOCKS_CONSTITUENTS.map(constituent => constituent.symbol) },
      nav: {
        perShareUsd: usd(record.navPerShareMicros),
        perShareMicros: record.navPerShareMicros,
        sharesOutstandingMicros: recordedShares,
        effectiveAt: record.effectiveAt,
        calculatedAt,
        validUntil: new Date(Date.parse(record.effectiveAt) + NAV_VALIDITY_MS).toISOString(),
        usableForOrders: Date.now() < Date.parse(record.effectiveAt) + NAV_VALIDITY_MS,
        timeRule: "effectiveAt is the time of the Base block the NAV feeds were read at, never later than calculatedAt; each feed's own last update is in the composition document as feedUpdatedAt. The fund and the lending market accept the NAV until validUntil, one hour after effectiveAt; usableForOrders says whether that is still so. stale describes this read, not the record.",
        recordedAt: record.publishedAt,
        holdingsHash: record.holdingsHash,
      },
      record: {
        network: settlement.chain.name,
        chainId: settlement.chain.chainId,
        registry: registry.toLowerCase(),
        transactionHash,
        explorerUrl: transactionHash ? `${settlement.chain.explorerUrl}/tx/${transactionHash}` : `${settlement.chain.explorerUrl}/address/${registry.toLowerCase()}`,
      },
      pricing: {
        source: "Coinbase Chainlink NAV feeds", chain: STOCKS_CHAIN.name, chainIndex: STOCKS_CHAIN.chainIndex, rpcUrl: STOCKS_CHAIN.rpcUrl, interval: "5 minutes, during the US equity session",
        priceRule: "Each token's price is its feed's latestRoundData() answer (8 decimals), which already includes the token's multiplier; the multiplier is recorded beside it and never applied again.",
        feeds: COINBASE_STOCKS.map((stock) => ({ symbol: stock.symbol, token: stock.token, feed: stock.feed, description: stock.description, multiplier: stock.multiplier })),
        staleness: { maxFeedAgeSeconds: FEED_MAX_AGE_MS / 1000, rule: "A NAV is not recorded if any feed's updatedAt is more than 24 hours and 15 minutes old: the feeds update on a 0.5% move or a 24-hour heartbeat." },
        session: {
          ...marketSession(Date.now()),
          timeZone: SESSION_TIME_ZONE,
          rule: "A NAV is recorded only Monday to Friday, 04:00 to 20:00 New York time, except NYSE full-day holidays, and only to 17:00 on NYSE early-close days. Outside it nothing is recorded (the feeds themselves still update on weeknights and freeze from Friday 20:00 to Sunday 20:00 New York and on holidays), so once the last record is an hour old the fund closes cash orders until the session reopens.",
        },
        listingCheck: {
          source: "Coinbase Tokenized Stocks API", url: COINBASE_API_URL,
          rule: "Each constituent must be listed with empty paused_features, its pinned multiplier and 8 decimals, and /nav-feeds must map it to its pinned feed. Otherwise, or if the API cannot be read, nothing is recorded. The mapping is read every cycle and the token list at most every 30 minutes; in between, every cycle reads each token's pause flag and multiplier from Coinbase's oracle registry on Base at the feeds' block, and a pause, a multiplier other than the pinned one or an unreadable registry stops the record.",
        },
        // The second source every record is compared with, so a partner can repeat the comparison from the chain.
        crossCheck: {
          source: "Aerodrome Slipstream c-token/USDC pools on Base mainnet", factory: POOL_FACTORY, tickSpacing: POOL_TICK_SPACING,
          toleranceBps: { nav: POOL_TOLERANCE.navBps },
          rule: "A NAV is not recorded if its value at the pool prices differs by more than toleranceBps.nav; the limit applies to the NAV only, and when the pools cannot be read the record goes ahead with a warning. Pools trade around the clock; the comparison applies when a record is taken, which is only during the US session.",
          pools: STOCK_POOLS.map((entry) => ({ symbol: entry.symbol, pool: entry.pool, token: entry.token, quote: entry.stable.symbol })),
        },
      },
      shares: {
        token: FUND_DEPLOYMENT.fund,
        symbol: "MAG7",
        decimals: 6,
        network: FUND_DEPLOYMENT.name,
        chainId: FUND_DEPLOYMENT.chainId,
        rule: "invest() and redeem() fill at this registry's latest NAV when it is at most an hour old; nothing else issues shares.",
        paidWith: { token: FUND_DEPLOYMENT.dollar, symbol: "dUSD", value: "none (testnet demo dollars)" },
        explorerUrl: `${FUND_DEPLOYMENT.explorerUrl}/token/${FUND_DEPLOYMENT.fund}`,
        outstanding: {
          recordedMicros: recordedShares,
          recordedState: recordedShares === null ? "unavailable" : "recorded",
          ...(recordedShares === null ? { recordedReason: "The fund's share count could not be read on Base Sepolia when this record was taken. The registry stores 0 for it, which is not a count; inWalletsMicros is the count read now." } : {}),
          inWalletsMicros: wallets?.sharesMicros ?? null,
          rule: "Every share is this token, held in wallets: it trades in the pools and serves as loan collateral. inWalletsMicros is read now; the recorded count is as of the NAV, or null (recordedState unavailable) when it could not be read then.",
        },
      },
      feed: {
        address: FUND_DEPLOYMENT.feed,
        interface: "AggregatorV3Interface",
        description: "MAG7 / USD",
        decimals: 8,
        network: FUND_DEPLOYMENT.name,
        chainId: FUND_DEPLOYMENT.chainId,
        rule: "latestRoundData() answers this registry's latest NAV with 8 decimals; roundId and updatedAt are its effective time.",
        explorerUrl: `${FUND_DEPLOYMENT.explorerUrl}/address/${FUND_DEPLOYMENT.feed}`,
      },
      market: {
        pool: FUND_DEPLOYMENT.pool,
        arbitrage: FUND_DEPLOYMENT.arbitrage,
        keeper: FUND_DEPLOYMENT.keeper,
        network: FUND_DEPLOYMENT.name,
        chainId: FUND_DEPLOYMENT.chainId,
        rule: "A constant-product MAG7/dUSD pool with a 0.3% fee; premiumBps() gives its gap to the NAV, and the arbitrage contract closes it through the fund in one transaction; a keeper checks every five minutes and does so when closing the gap earns at least a cent.",
        explorerUrl: `${FUND_DEPLOYMENT.explorerUrl}/address/${FUND_DEPLOYMENT.pool}`,
      },
      lending: {
        market: FUND_DEPLOYMENT.lending,
        network: FUND_DEPLOYMENT.name,
        chainId: FUND_DEPLOYMENT.chainId,
        rule: "Borrow demo dollars up to 50% of MAG7 collateral valued at the fund's currentNav(); past 65% anyone can repay up to half and take MAG7 worth 8% more.",
        explorerUrl: `${FUND_DEPLOYMENT.explorerUrl}/address/${FUND_DEPLOYMENT.lending}`,
      },
      verify: {
        page: `${origin}/products/mag7/transparency`,
        documents: `${origin}/api/stocks`,
        rule: "sha256 of the composition document equals holdingsHash, and the sum of token units × price equals perShareMicros.",
      },
      environment: "Base Sepolia record of a model basket. Shares are bought with demo dollars that have no value; not an offer.",
      readAt: new Date(read.readAt).toISOString(),
      stale,
      readRule: "readAt is when Base Sepolia was read: a scheduled job reads the registry every minute and this API serves that read while it is under 90 seconds old (each server instance keeps what it served for up to 30 seconds), reading Base Sepolia itself only when it is older; when Base Sepolia cannot be read, a read up to 10 minutes old is served with stale set to true.",
    }, 200, stale ? "public, max-age=15" : "public, max-age=30");
  } catch (error) {
    console.error("Public NAV read failed", (error instanceof Error ? error.message : String(error)).replace(/https?:\/\/\S+/g, "[rpc]"));
    return json({ error: "The NAV record on Base Sepolia could not be read. Try again shortly.", code: "nav_unavailable" }, 503, "no-store");
  }
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS });
}
