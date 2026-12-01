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
 *
 * While frozen it also gives the weekend indicative value (lib/stocks/indicative.ts): the basket's
 * units at each pool's 30-minute average price. It is a DEX TWAP labelled indicative, never a NAV,
 * and it is refused (unavailable, with the reason) rather than shown when a pool's history does not
 * cover the window, a pool's average is far from its last trade, or the value is more than 15% from
 * the frozen NAV. Once GrabitIndicativeNav is pinned on Base its own answer at the same block is
 * read beside it.
 */
import { WAD, type CompositionHolding } from "./basket";
import { readChainlinkPrices, type ChainlinkPrices } from "./chainlink-prices";
import { COINBASE_STOCKS } from "./constituents";
import { INDICATIVE, indicativeReason, indicativeValue, readIndicativeContract, readPoolTwaps, type IndicativeContractRead, type PoolTwaps } from "./indicative";
import { marketSession, type MarketSession } from "./market-session";
import { comparePrices, differenceBps, readPoolPrices, STOCK_POOLS, type PoolPrices } from "./pool-prices";
import { rpcFetch } from "../rpc/transport";
import { mainnetDeployment } from "../deployment";

const mainnetDeploymentAddress = () => mainnetDeployment().indicativeNav;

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

/** The contract's own answer beside the app's, once GrabitIndicativeNav is pinned on Base. */
export type GaugeIndicativeContract =
  | { state: "matches" | "differs"; address: string; value8: string; status: IndicativeContractRead["status"] }
  | { state: "unreadable"; address: string; reason: string };

/**
 * The basket's units at the pools' TWAP while the US market is closed. Indicative only: a DEX
 * price, not a NAV, and nothing settles on it.
 */
export type GaugeIndicative =
  | {
    state: "indicative";
    /** "Weekend indicative value" on a weekend, "Closed-market indicative value" at other closed hours. */
    label: string;
    /** Σ units × TWAP price, with 8 decimals as the contract gives it and in micros for display. */
    value8: string;
    valueMicros: string;
    /** The same units at the feeds' last answers: the frozen NAV. */
    frozenNav8: string;
    frozenNavMicros: string;
    /** Indicative value against the frozen NAV, basis points to two decimals; positive when above. */
    gapBps: number;
    windowSeconds: number;
    maxTickDeviation: number;
    maxNavDeviationBps: number;
    blockNumber: number;
    blockTime: string;
    rows: { symbol: string; pool: string; twapTick: number; spotTick: number; twapPrice8: string }[];
    contract: GaugeIndicativeContract | null;
  }
  | { state: "unavailable"; reason: string };

/** What `dexNavGauge` takes for the indicative value: the pools' TWAPs (and the contract's read), or why there are none. */
export type IndicativeInput = { twaps: PoolTwaps; contract?: GaugeIndicativeContract | null } | { error: string };

export type DexNavGauge = {
  /** live: the US session is open; frozen: it is closed, the feeds hold their last answer and the pools keep trading. */
  state: "live" | "frozen";
  session: MarketSession;
  /** While frozen, the latest of the feeds' last updates; null while live. */
  frozenSince: string | null;
  /**
   * Whether the feeds' own hours are open (Sunday 20:00 to Friday 20:00 New York, holidays and early
   * closes apart; `marketSession(at, "feed_hours")`). On a weeknight the US session is closed, so
   * `state` is "frozen" and no NAV is recorded, yet the feeds still update: this says so.
   */
  feedsLive: boolean;
  feeds: { blockNumber: number; blockTime: string };
  pools: { blockNumber: number; blockTime: string };
  rows: GaugeRow[];
  basket: GaugeBasket;
  /** Null while the US session is open. While it is closed: the indicative value, or `unavailable` with the reason (no basket fixing, the pools' averages not read, a pool refused). */
  indicative: GaugeIndicative | null;
};

export type GaugeRead = DexNavGauge | { state: "unavailable"; reason: string };

/**
 * "NAV feed frozen since <time> (US market closed)", with the time formatted by the caller. On a
 * weeknight the feeds are not frozen (`feedsLive`): "US session closed; feeds live (24/5), last update <time>".
 */
export const frozenLabel = (since: string, format: (iso: string) => string = iso => iso, feedsLive = false) => feedsLive
  ? `US session closed; feeds live (24/5), last update ${format(since)}`
  : `NAV feed frozen since ${format(since)} (US market closed)`;

/**
 * The gauge from one read of the feeds and one of the pools. `units` null leaves the basket
 * unavailable. `indicative` is the pools' TWAP read made while the session is closed, if any.
 */
export function dexNavGauge(feeds: Pick<ChainlinkPrices, "blockNumber" | "blockTime" | "prices">, pools: PoolPrices, units: GaugeUnits | null, at: Date | string | number = Date.now(), indicative: IndicativeInput | null = null): DexNavGauge {
  const session = marketSession(at);
  const state = session.open ? "live" : "frozen";
  const rows = COINBASE_STOCKS.map(stock => {
    const feed = feeds.prices.find(price => price.symbol === stock.symbol && price.token === stock.token);
    const pool = pools.prices.find(price => price.symbol === stock.symbol && price.token === stock.token);
    if (!feed || !pool) throw new Error(`The ${stock.symbol} ${feed ? "pool" : "feed"} returned no price.`);
    return { symbol: stock.symbol, token: stock.token, pool: pool.pool, feed: feed.feed, navMicros: feed.priceMicros, poolMicros: pool.priceMicros, gapBps: differenceBps(BigInt(pool.priceMicros), BigInt(feed.priceMicros)), feedUpdatedAt: feed.updatedAt };
  });
  const frozenSince = state === "frozen" ? rows.map(row => row.feedUpdatedAt).reduce((a, b) => (Date.parse(a) >= Date.parse(b) ? a : b)) : null;
  const basket = basketGauge(rows, pools, units, state);
  // While the session is closed the indicative value is always an answer: the figure, or why there is none.
  const closedIndicative = (): GaugeIndicative => {
    if (basket.state === "unavailable" || !units) return { state: "unavailable", reason: basket.state === "unavailable" ? basket.reason : "No MAG7 basket has been fixed yet, so there are no units per share to value." };
    if (!indicative) return { state: "unavailable", reason: "The pools’ average prices were not read for this answer." };
    return indicativeGauge(feeds, units, session, indicative);
  };
  return {
    state, session, frozenSince, feedsLive: marketSession(at, "feed_hours").open,
    feeds: { blockNumber: feeds.blockNumber, blockTime: feeds.blockTime }, pools: { blockNumber: pools.blockNumber, blockTime: pools.blockTime }, rows, basket,
    indicative: state === "frozen" ? closedIndicative() : null,
  };
}

/** Whether the app should read the pools' TWAPs for this moment: only while the US session is closed. */
export const wantsIndicative = (at: Date | string | number, units: GaugeUnits | null): boolean => Boolean(units?.holdings.length) && !marketSession(at).open;

function indicativeGauge(feeds: Pick<ChainlinkPrices, "prices">, units: GaugeUnits, session: MarketSession, input: IndicativeInput): GaugeIndicative {
  if ("error" in input) return { state: "unavailable", reason: input.error };
  const { twaps } = input;
  const legs = [];
  const rows = [];
  for (const holding of units.holdings) {
    const twap = twaps.twaps.find(entry => entry.symbol === holding.symbol && entry.token === holding.address.toLowerCase());
    const feed = feeds.prices.find(price => price.symbol === holding.symbol && price.token === holding.address.toLowerCase());
    if (!twap || !feed) return { state: "unavailable", reason: `The basket holds ${holding.symbol}, which has no pinned Base pool and NAV feed.` };
    legs.push({ unitsWad: BigInt(holding.unitsWad), twapTick: twap.twapTick, spotTick: twap.spotTick, stableIsToken0: twap.stableIsToken0, answer: BigInt(feed.answer) });
    rows.push({ symbol: twap.symbol, pool: twap.pool, twapTick: twap.twapTick, spotTick: twap.spotTick, twapPrice8: twap.price8 });
  }
  const result = indicativeValue(legs);
  if (result.status !== "ok") return { state: "unavailable", reason: indicativeReason(result.status, result.status === "outside_nav_band" ? null : units.holdings[result.index]?.symbol ?? null, { ...INDICATIVE, windowSeconds: twaps.windowSeconds }) };
  // The contract, read at the same block, must give the very same number.
  const contract = input.contract && input.contract.state !== "unreadable"
    ? { ...input.contract, state: input.contract.status === "ok" && input.contract.value8 === result.value8.toString() ? "matches" as const : "differs" as const }
    : input.contract ?? null;
  return {
    state: "indicative",
    label: session.reason === "weekend" ? "Weekend indicative value" : "Closed-market indicative value",
    value8: result.value8.toString(), valueMicros: (result.value8 / 100n).toString(),
    frozenNav8: result.frozenNav8.toString(), frozenNavMicros: (result.frozenNav8 / 100n).toString(),
    gapBps: differenceBps(result.value8, result.frozenNav8),
    windowSeconds: twaps.windowSeconds, maxTickDeviation: INDICATIVE.maxTickDeviation, maxNavDeviationBps: INDICATIVE.maxNavDeviationBps,
    blockNumber: twaps.blockNumber, blockTime: twaps.blockTime, rows, contract,
  };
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
  const at = (options.now ?? Date.now)();
  // Only while the session is closed: the pools' 30-minute averages for the indicative value.
  const indicative = wantsIndicative(at, units) ? await readIndicativeInput(fetcher) : null;
  try { return dexNavGauge(feeds, pools, units, at, indicative); } catch (error) { return { state: "unavailable", reason: message(error, "The gauge could not be computed") }; }
}

/** The pools' TWAPs and, once GrabitIndicativeNav is pinned, its answer at the same block; a failure is a reason, never a number. */
async function readIndicativeInput(fetcher: typeof fetch): Promise<IndicativeInput> {
  let twaps: PoolTwaps;
  try { twaps = await readPoolTwaps(fetcher); } catch (error) {
    return { error: `${message(error, "The pools’ price history on Base could not be read")}. A pool whose history does not reach back ${INDICATIVE.windowSeconds / 60} minutes answers the same way.` };
  }
  try {
    const read = await readIndicativeContract(fetcher, twaps.blockNumber);
    return { twaps, contract: read ? { state: "matches", address: read.address, value8: read.value8, status: read.status } : null };
  } catch (error) {
    const address = mainnetDeploymentAddress();
    return { twaps, contract: address ? { state: "unreadable", address, reason: message(error, "The indicative contract on Base could not be read") } : null };
  }
}

/** Units from a composition document (a record) or a basket fixing, or null when there is none. */
export function gaugeUnitsOf(source: { asOf?: string; basketFixedAt?: string; fixedAt?: string; holdings: readonly { symbol: string; address: string; unitsWad: string | bigint }[] } | null | undefined): GaugeUnits | null {
  if (!source?.holdings?.length) return null;
  const fixedAt = source.basketFixedAt ?? source.fixedAt ?? source.asOf;
  return fixedAt ? { fixedAt, holdings: source.holdings } : null;
}
