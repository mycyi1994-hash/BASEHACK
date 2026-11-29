/**
 * The one-click basket buy on Base mainnet: from the visitor's own wallet, USDC buys each constituent
 * of MAG7 (or of an index a user created) in its weight through the pinned Aerodrome Slipstream pools,
 * and the tokens go straight to that wallet. Grabit never holds the funds and issues nothing. This
 * is a real-money path. It is ENABLED by the owner's decision of 29 Nov 2026: `ONE_CLICK_BUY_ENABLED`
 * (a Worker var) is pinned to "true" in vite.config.ts, behind the caps and gates below. It is still
 * untested with a real wallet and real USDC until the owner's own first small order. To switch it off,
 * set the var to "false" in vite.config.ts and redeploy: with anything but the exact string "true" the
 * page shows the live, read-only preview and says "One-click buying is not enabled", the server
 * refuses to prepare an order (403 `one_click_disabled`) and the sender refuses before the wallet is
 * asked.
 *
 * This module is the arithmetic and the calls, pure and tested (tests/one-click.test.mjs): legs and
 * their weights, the split of the order, each leg's minimum from a fresh quote and the slippage,
 * the caps, the gates, and the batch (one exact USDC approval to the router, then one
 * `exactInputSingle` per stock, recipient the buyer, with a deadline).
 */
import { equalWeightsBps } from "../stocks/basket";
import { COINBASE_STOCKS } from "../stocks/constituents";
import { FEED_MAX_AGE_MS } from "../stocks/chainlink-prices";
import { POOL_TICK_SPACING, POOL_TOLERANCE, STOCK_POOLS, USDC } from "../stocks/pool-prices";
import type { MarketSession } from "../stocks/market-session";
import { AERO_SWAP_ROUTER, approveUsdcData, exactInputSingleData } from "./aero";

export const ONE_CLICK_DEFAULTS = { maxOrderUsd: 25, dailyUsd: 50, maxSlippageBps: 50 } as const;
/** The smallest order: $1, so no leg of seven is quoted at a few cents. */
export const ONE_CLICK_MIN_ORDER_MICROS = 1_000_000n;
/** How long a signed order stays valid, counted from the Base block it was quoted at. */
export const ONE_CLICK_DEADLINE_SECONDS = 600;
/** The quote's Base block may be this old when the wallet is asked; older, the order is quoted again. */
export const ONE_CLICK_QUOTE_MAX_AGE_MS = 2 * 60_000;
/** The slippage may never be set above 1%. */
export const ONE_CLICK_SLIPPAGE_CEILING_BPS = 100;
export const ONE_CLICK_DISABLED = "One-click buying is not enabled";

export type OneClickConfig = { enabled: boolean; maxOrderUsd: number; dailyUsd: number; maxSlippageBps: number };

/** The Worker's settings: enabled only for the exact string "true" (an absent or any other value is off); the caps and slippage positive, the slippage at most 1%. */
export function oneClickConfig(env: { ONE_CLICK_BUY_ENABLED?: string; ONE_CLICK_MAX_USD?: string; ONE_CLICK_DAILY_USD?: string; ONE_CLICK_MAX_SLIPPAGE_BPS?: string }): OneClickConfig {
  const positive = (value: string | undefined, fallback: number, ceiling = Infinity) => { const parsed = Number(value); return Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, ceiling) : fallback; };
  return {
    enabled: env.ONE_CLICK_BUY_ENABLED === "true",
    maxOrderUsd: positive(env.ONE_CLICK_MAX_USD, ONE_CLICK_DEFAULTS.maxOrderUsd),
    dailyUsd: positive(env.ONE_CLICK_DAILY_USD, ONE_CLICK_DEFAULTS.dailyUsd),
    maxSlippageBps: Math.floor(positive(env.ONE_CLICK_MAX_SLIPPAGE_BPS, ONE_CLICK_DEFAULTS.maxSlippageBps, ONE_CLICK_SLIPPAGE_CEILING_BPS)),
  };
}

const usdMicros = (usd: number) => BigInt(Math.round(usd * 1_000_000));

export type Leg = { symbol: string; token: string; pool: string; weightBps: number };
export type LegTarget = { kind: "mag7" } | { kind: "index"; address: string; holdings: readonly { symbol: string | null; weightBps: number }[] };

/**
 * The stocks to buy and their weights. MAG7: the seven, equal weight (the basket is equal weight at
 * each fixing). An index: its constituents' weights as given (current value weights), each of which must
 * have a pinned Base pool; the weights are rescaled to sum to 10,000.
 */
export function basketLegs(target: LegTarget): { legs: Leg[] } | { problem: string } {
  if (target.kind === "mag7") {
    const weights = equalWeightsBps(COINBASE_STOCKS.length);
    return { legs: STOCK_POOLS.map((entry, index) => ({ symbol: entry.symbol, token: entry.token, pool: entry.pool, weightBps: weights[index] })) };
  }
  if (!target.holdings.length) return { problem: "This index has no constituents." };
  const missing = target.holdings.filter(holding => !holding.symbol || !STOCK_POOLS.some(entry => entry.symbol === holding.symbol)).map(holding => holding.symbol ?? "a stock without a listed token");
  if (missing.length) return { problem: `${missing.join(", ")} ${missing.length === 1 ? "has" : "have"} no pinned Base pool, so this index cannot be bought in one click.` };
  const raw = target.holdings.map(holding => Math.max(0, Math.floor(holding.weightBps)));
  const sum = raw.reduce((total, weight) => total + weight, 0);
  if (sum <= 0) return { problem: "This index has no weights." };
  const weights = raw.map(weight => Math.floor(weight * 10_000 / sum));
  // The rounding remainder goes to the largest weight.
  weights[weights.indexOf(Math.max(...weights))] += 10_000 - weights.reduce((total, weight) => total + weight, 0);
  const legs = target.holdings.map((holding, index) => {
    const entry = STOCK_POOLS.find(pool => pool.symbol === holding.symbol)!;
    return { symbol: entry.symbol, token: entry.token, pool: entry.pool, weightBps: weights[index] };
  }).filter(leg => leg.weightBps > 0);
  return { legs };
}

/** The order split across the legs in USDC base units (6 decimals, so micros): floor of each weight, the remainder on the largest leg, summing to the total exactly. */
export function splitOrder(totalMicros: bigint, legs: readonly Leg[]): bigint[] {
  const parts = legs.map(leg => totalMicros * BigInt(leg.weightBps) / 10_000n);
  const remainder = totalMicros - parts.reduce((sum, part) => sum + part, 0n);
  const largest = legs.reduce((top, leg, index) => leg.weightBps > legs[top].weightBps ? index : top, 0);
  parts[largest] += remainder;
  return parts;
}

/** The least a leg accepts: the fresh quote less the slippage, rounded down. */
export function minimumOut(quoted: bigint, slippageBps: number): bigint {
  if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > ONE_CLICK_SLIPPAGE_CEILING_BPS) throw new Error("The slippage must be between 0% and 1%.");
  return quoted * BigInt(10_000 - slippageBps) / 10_000n;
}

/** Dollars (micros) paid per whole token (8 decimals) for a leg. */
export const paidPerToken = (amountInMicros: bigint, amountOut: bigint) => amountOut > 0n ? amountInMicros * 100_000_000n / amountOut : 0n;
/** How much worse than the pool's mid price a leg fills, fee included, in hundredths of a percent. */
export function priceImpactBps(amountInMicros: bigint, amountOut: bigint, spotMicros: bigint): number {
  if (spotMicros <= 0n || amountOut <= 0n) return Infinity;
  return Number((paidPerToken(amountInMicros, amountOut) - spotMicros) * 1_000_000n / spotMicros) / 100;
}

/** Why this order is over a cap, or null. `spentTodayMicros` is what the wallet already bought here today (UTC). */
export function capProblem(totalMicros: bigint, spentTodayMicros: bigint, config: Pick<OneClickConfig, "maxOrderUsd" | "dailyUsd">): string | null {
  if (totalMicros < ONE_CLICK_MIN_ORDER_MICROS) return "The minimum order is $1.";
  if (totalMicros > usdMicros(config.maxOrderUsd)) return `The most one order can be is $${config.maxOrderUsd}.`;
  if (spentTodayMicros + totalMicros > usdMicros(config.dailyUsd)) {
    const left = usdMicros(config.dailyUsd) - spentTodayMicros;
    return left > 0n ? `This wallet can buy $${(Number(left) / 1e6).toFixed(2)} more here today (the limit is $${config.dailyUsd} a day).` : `This wallet has reached today's limit of $${config.dailyUsd}. It resets at 00:00 UTC.`;
  }
  return null;
}

export type QuotedLeg = Leg & {
  amountIn: bigint;
  amountOut: bigint;
  minOut: bigint;
  /** The pool's mid price and the feed's NAV, micros per whole token. */
  spotMicros: bigint;
  navMicros: bigint;
  feedUpdatedAt: string;
  /** Pool against NAV, basis points to two decimals. */
  gapBps: number;
  impactBps: number;
  feePips: number;
};

export type GateInput = {
  now: number;
  session: MarketSession;
  /** The Base block the feeds, pools and quotes were read at. */
  blockTime: string;
  legs: readonly Pick<QuotedLeg, "symbol" | "gapBps" | "feedUpdatedAt" | "amountOut" | "minOut">[];
  /** Blockers from the Coinbase Tokenized Stocks API (lib/stocks/coinbase-api.ts coinbaseListingGate), or null when it was not read here. */
  listingBlockers: readonly string[] | null;
  /**
   * Blockers from Coinbase's OracleRegistry on Base (lib/stocks/oracle-registry.ts oracleRegistryGate),
   * read at the quote's block: a paused leg, or a registry that could not be read. Omitted or null when
   * it was not read here.
   */
  registryBlockers?: readonly string[] | null;
  /** The router's factory() is the pinned pools' factory. */
  routerChecked: boolean;
};

/**
 * Every reason not to buy now, as the publisher's gates (lib/stocks/cycle.ts) and the DEX-vs-NAV
 * gauge apply them: the US session closed; a feed older than 24 h 15 min or a Base read older than two
 * minutes; a token paused or changed in the Coinbase API; a pool more than 1% from its NAV feed; a
 * leg the quoter prices at nothing; a router we could not check.
 */
export function oneClickGates(input: GateInput): string[] {
  const blockers: string[] = [];
  if (!input.session.open) blockers.push("The US stock market session is closed; the NAV feeds are frozen until it reopens.");
  const blockAge = input.now - Date.parse(input.blockTime);
  if (!(blockAge <= ONE_CLICK_QUOTE_MAX_AGE_MS)) blockers.push("The Base read is more than two minutes old. Read the quote again.");
  for (const leg of input.legs) {
    if (input.now - Date.parse(leg.feedUpdatedAt) > FEED_MAX_AGE_MS) blockers.push(`The ${leg.symbol} NAV feed has not updated for over 24 hours.`);
    if (Math.abs(leg.gapBps) > POOL_TOLERANCE.navBps) blockers.push(`The ${leg.symbol} pool is ${Math.abs(leg.gapBps / 100).toFixed(2)}% from its NAV feed (more than 1%).`);
    if (leg.amountOut <= 0n || leg.minOut <= 0n) blockers.push(`The ${leg.symbol} pool would give nothing for this amount.`);
  }
  if (input.listingBlockers) blockers.push(...input.listingBlockers);
  if (input.registryBlockers) blockers.push(...input.registryBlockers);
  if (!input.routerChecked) blockers.push("The swap router could not be checked against the pools' factory.");
  return blockers;
}

export type TransactionCall = { to: string; data: string };

/**
 * The calls one order sends, in order: approve the router for exactly the order's total of USDC, then
 * one exactInputSingle per leg, paying that leg's USDC for its stock with its minimum, to `recipient`
 * (the buyer), before `deadline`.
 */
export function buyCalls(recipient: string, legs: readonly Pick<QuotedLeg, "token" | "amountIn" | "minOut">[], deadline: bigint): TransactionCall[] {
  if (!/^0x[0-9a-f]{40}$/i.test(recipient)) throw new Error("Invalid wallet address.");
  if (!legs.length) throw new Error("Nothing to buy.");
  const total = legs.reduce((sum, leg) => sum + leg.amountIn, 0n);
  return [
    { to: USDC.address, data: approveUsdcData(total) },
    ...legs.map(leg => {
      if (leg.amountIn <= 0n || leg.minOut <= 0n) throw new Error("Every leg needs an amount and a minimum.");
      return { to: AERO_SWAP_ROUTER, data: exactInputSingleData({ token: leg.token, tickSpacing: POOL_TICK_SPACING, recipient, deadline, amountIn: leg.amountIn, amountOutMinimum: leg.minOut }) };
    }),
  ];
}

/** The deadline: the quote's Base block time plus ten minutes. */
export const orderDeadline = (blockTime: string) => BigInt(Math.floor(Date.parse(blockTime) / 1000) + ONE_CLICK_DEADLINE_SECONDS);

/** Bigints as strings, for JSON. */
export const legJson = (leg: QuotedLeg) => ({ ...leg, amountIn: leg.amountIn.toString(), amountOut: leg.amountOut.toString(), minOut: leg.minOut.toString(), spotMicros: leg.spotMicros.toString(), navMicros: leg.navMicros.toString() });
export type LegJson = ReturnType<typeof legJson>;
export const legFromJson = (leg: LegJson): QuotedLeg => ({ ...leg, amountIn: BigInt(leg.amountIn), amountOut: BigInt(leg.amountOut), minOut: BigInt(leg.minOut), spotMicros: BigInt(leg.spotMicros), navMicros: BigInt(leg.navMicros) });
