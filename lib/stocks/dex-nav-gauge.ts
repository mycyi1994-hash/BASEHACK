/**
 * The DEX-vs-NAV gauge (docs/BASE_PLAN.md §3 item 3): for each constituent, the live gap between its
 * deepest Base pool (the pinned Aerodrome Slipstream pool the publication gate reads) and its Coinbase
 * NAV feed answer, and for the basket the DEX-implied MAG7 value, Σ units × pool price, against the
 * NAV at the feeds, Σ units × feed answer.
 *
 * It reads nothing of its own: the feeds through `readChainlinkPrices` and the pools through
 * `readPoolPrices`, and it values the basket with `comparePrices`, the same comparison the publisher
 * applies before each record. The server (`GET /api/v1/mag7/dex-gauge`) and the browser (MAG7 and
 * Transparency pages) both run it.
 *
 * The feeds freeze outside the US session while the pools trade around the clock, so then the gap is
 * still shown but marked frozen, with the time each feed last updated.
 */
import { WAD, type CompositionHolding } from "./basket";
import { readChainlinkPrices, type ChainlinkPrices } from "./chainlink-prices";
import { COINBASE_STOCKS } from "./constituents";
import { marketSession, type MarketSession } from "./market-session";
import { comparePrices, differenceBps, readPoolPrices, STOCK_POOLS, type PoolPrices } from "./pool-prices";
import { rpcFetch } from "../rpc/transport";

/** Units per MAG7 share, from a basket fixing or a record's composition. */
export type GaugeUnits = { fixedAt: string; holdings: readonly { symbol: string; address: string; unitsWad: string | bigint }[] };

export type GaugeRow = {
  symbol: string;
  token: string;
  pool: string;
  feed: string;
  /** The feed's answer now, in micros per whole token. */
  navMicros: string;
  /** The pool's mid price now, in micros per whole token (USDC counted as $1). */
  poolMicros: string;
  /** Pool against feed, in basis points to two decimals; positive when the pool is above. */
  gapBps: number;
  feedUpdatedAt: string;
};

export type GaugeBasket =
  | { state: "live" | "frozen"; unitsFixedAt: string; navMicros: string; dexMicros: string; gapBps: number }
  | { state: "unavailable"; reason: string };

export type DexNavGauge = {
  /** live: the US session is open; frozen: it is closed, the feeds hold their last answer and the pools keep trading. */
  state: "live" | "frozen";
  session: MarketSession;
  /** While frozen, the latest of the feeds' last updates; null while live. */
  frozenSince: string | null;
  feeds: { blockNumber: number; blockTime: string };
  pools: { blockNumber: number; blockTime: string };
  rows: GaugeRow[];
  basket: GaugeBasket;
};

export type GaugeRead = DexNavGauge | { state: "unavailable"; reason: string };

/** "NAV feed frozen since <time> (US market closed)", with the time formatted by the caller. */
export const frozenLabel = (since: string, format: (iso: string) => string = iso => iso) => `NAV feed frozen since ${format(since)} (US market closed)`;

/** The gauge from one read of the feeds and one of the pools. `units` null leaves the basket unavailable. */
export function dexNavGauge(feeds: Pick<ChainlinkPrices, "blockNumber" | "blockTime" | "prices">, pools: PoolPrices, units: GaugeUnits | null, at: Date | string | number = Date.now()): DexNavGauge {
  const session = marketSession(at);
  const state = session.open ? "live" : "frozen";
  const rows = COINBASE_STOCKS.map(stock => {
    const feed = feeds.prices.find(price => price.symbol === stock.symbol && price.token === stock.token);
    const pool = pools.prices.find(price => price.symbol === stock.symbol && price.token === stock.token);
    if (!feed || !pool) throw new Error(`The ${stock.symbol} ${feed ? "pool" : "feed"} returned no price.`);
    return { symbol: stock.symbol, token: stock.token, pool: pool.pool, feed: feed.feed, navMicros: feed.priceMicros, poolMicros: pool.priceMicros, gapBps: differenceBps(BigInt(pool.priceMicros), BigInt(feed.priceMicros)), feedUpdatedAt: feed.updatedAt };
  });
  const frozenSince = state === "frozen" ? rows.map(row => row.feedUpdatedAt).reduce((a, b) => (Date.parse(a) >= Date.parse(b) ? a : b)) : null;
  return { state, session, frozenSince, feeds: { blockNumber: feeds.blockNumber, blockTime: feeds.blockTime }, pools: { blockNumber: pools.blockNumber, blockTime: pools.blockTime }, rows, basket: basketGauge(rows, pools, units, state) };
}

function basketGauge(rows: GaugeRow[], pools: PoolPrices, units: GaugeUnits | null, state: "live" | "frozen"): GaugeBasket {
  if (!units?.holdings.length) return { state: "unavailable", reason: "No MAG7 basket has been fixed yet, so there are no units per share to value." };
  // The units valued at the feeds now: a composition comparePrices can set against the pools.
  let nav = 0n;
  const holdings: CompositionHolding[] = [];
  for (const holding of units.holdings) {
    const row = rows.find(entry => entry.symbol === holding.symbol && entry.token === holding.address.toLowerCase());
    if (!row) return { state: "unavailable", reason: `The basket holds ${holding.symbol}, which has no pinned Base pool and NAV feed.` };
    nav += (BigInt(holding.unitsWad) * BigInt(row.navMicros)) / WAD;
    holdings.push({ symbol: holding.symbol, address: holding.address, weightBps: 0, unitsWad: holding.unitsWad.toString(), priceMicros: row.navMicros, valueMicros: "0", priceTime: "", priceSource: "" });
  }
  const comparison = comparePrices({ holdings, navPerShareMicros: nav.toString() }, pools);
  if (!comparison) return { state: "unavailable", reason: "The pools returned no price for a holding." };
  return { state, unitsFixedAt: units.fixedAt, navMicros: comparison.recordedNavMicros, dexMicros: comparison.poolNavMicros, gapBps: comparison.navDifferenceBps };
}

const message = (error: unknown, what: string) => `${what}: ${error instanceof Error ? error.message : "unknown error"}`;

/**
 * Reads the feeds, then the pools (one after the other: the public RPC counts every call against 25 a
 * second), and returns the gauge or why it is unavailable. `pools` reuses a pool read already made.
 */
export async function readDexNavGauge(units: GaugeUnits | null, options: { fetcher?: typeof fetch; pools?: PoolPrices; now?: () => number } = {}): Promise<GaugeRead> {
  const fetcher = options.fetcher ?? rpcFetch;
  let feeds: ChainlinkPrices;
  try { feeds = await readChainlinkPrices(fetcher); } catch (error) { return { state: "unavailable", reason: message(error, "The NAV feeds on Base could not be read") }; }
  let pools: PoolPrices;
  try { pools = options.pools ?? await readPoolPrices(fetcher, STOCK_POOLS); } catch (error) { return { state: "unavailable", reason: message(error, "The Base pools could not be read") }; }
  try { return dexNavGauge(feeds, pools, units, (options.now ?? Date.now)()); } catch (error) { return { state: "unavailable", reason: message(error, "The gauge could not be computed") }; }
}

/** Units from a composition document (a record) or a basket fixing, or null when there is none. */
export function gaugeUnitsOf(source: { asOf?: string; basketFixedAt?: string; fixedAt?: string; holdings: readonly { symbol: string; address: string; unitsWad: string | bigint }[] } | null | undefined): GaugeUnits | null {
  if (!source?.holdings?.length) return null;
  const fixedAt = source.basketFixedAt ?? source.fixedAt ?? source.asOf;
  return fixedAt ? { fixedAt, holdings: source.holdings } : null;
}
