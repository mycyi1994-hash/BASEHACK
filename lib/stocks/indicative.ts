/**
 * The weekend indicative value: MAG7's units valued at each constituent's Aerodrome Slipstream pool
 * as a time-weighted average price, while the US market is closed and the Coinbase NAV feeds hold
 * their last answer. It is INDICATIVE, a DEX TWAP, not a NAV: for display and quoting bands only.
 * Nothing in the fund, the lending market, the desks or the pools settles on it.
 *
 * This is the arithmetic of contracts/GrabitIndicativeNav.sol in integers, step for step, so the
 * browser, the server and the contract give the same number from the same reads
 * (onchain/test/GrabitIndicativeNav.test.ts checks the functions against the contract, and
 * `npm run fork:indicative` in onchain/ against the real pools on a Base mainnet fork):
 *
 *   average tick = (tickCumulative(now) − tickCumulative(now − window)) / window, toward −∞
 *   price        = 1.0001^tick, base units of token1 per base unit of token0, as dollars with 8
 *                  decimals per whole token (the stablecoin counted as exactly $1)
 *   value        = Σ floor(unitsWad × price / 1e18)
 *
 * A value is refused, never shown, when a pool's observations do not cover the window, when a pool's
 * average tick is more than `maxTickDeviation` from its spot tick, or when the value is more than
 * `maxNavDeviationBps` from the frozen NAV (the same units at the feeds' last answers).
 */
import { mainnetDeployment } from "../deployment";
import { CTOKEN_DECIMALS } from "./constituents";
import { batch, blockTimeOf, chainCheck, headBlock, hex, type Call } from "./mainnet";
import { STOCK_POOLS, USDC, type PoolEntry } from "./pool-prices";
import { rpcFetch } from "../rpc/transport";

/** The window and bounds the app uses, and the read-only deploy script passes to the contract. */
export const INDICATIVE = {
  /** The TWAP window: 30 minutes. */
  windowSeconds: 1_800,
  /** The most a pool's average tick may differ from its spot tick: 100 ticks, about 1%. */
  maxTickDeviation: 100,
  /** The band around the frozen NAV: 15%. */
  maxNavDeviationBps: 1_500,
} as const;

/** GrabitIndicativeNav.Status, in declaration order. */
export const INDICATIVE_STATUS = ["ok", "pool_call_failed", "window_not_covered", "twap_spot_deviation", "feed_call_failed", "non_positive_answer", "outside_nav_band"] as const;
export type IndicativeStatus = (typeof INDICATIVE_STATUS)[number];

const WAD = 10n ** 18n;
const MAX_TICK = 887_272;
const Q128 = 1n << 128n;
const MAX_UINT256 = (1n << 256n) - 1n;
/** Uniswap's TickMath constants: 1/sqrt(1.0001^(2^i)) in Q128.128, for i = 1 … 19. */
const TICK_FACTORS = [
  0xfff97272373d413259a46990580e213an, 0xfff2e50f5f656932ef12357cf3c7fdccn, 0xffe5caca7e10e4e61c3624eaa0941cd0n, 0xffcb9843d60f6159c9db58835c926644n,
  0xff973b41fa98c081472e6896dfb254c0n, 0xff2ea16466c96a3843ec78b326b52861n, 0xfe5dee046a99a2a811c461f1969c3053n, 0xfcbe86c7900a88aedcffc83b479aa3a4n,
  0xf987a7253ac413176f2b074cf7815e54n, 0xf3392b0822b70005940c7a398e4b70f3n, 0xe7159475a2c29b7443b29c7fa6e889d9n, 0xd097f3bdfd2022b8845ad8f792aa5825n,
  0xa9f746462d870fdf8a65dc1f90e061e5n, 0x70d869a156d2a1b890bb3df62baf32f7n, 0x31be135f97d08fd981231505542fcfa6n, 0x9aa508b5b7a84e1c677de54f3e99bc9n,
  0x5d6af8dedb81196699c329225ee604n, 0x2216e584f5fa1ea926041bedfe98n, 0x48a170391f7dc42444e8fa2n,
] as const;

/** sqrt(1.0001^tick) × 2^96: Uniswap's TickMath.getSqrtPriceAtTick, bit for bit. */
export function sqrtPriceAtTick(tick: number): bigint {
  if (!Number.isInteger(tick) || Math.abs(tick) > MAX_TICK) throw new Error("The tick is out of range.");
  const absTick = Math.abs(tick);
  let price = absTick & 1 ? 0xfffcb933bd6fad37aa2d162d1a594001n : Q128;
  TICK_FACTORS.forEach((factor, index) => { if (absTick & (2 << index)) price = (price * factor) >> 128n; });
  if (tick > 0) price = MAX_UINT256 / price;
  // From Q128.128 to Q128.96, rounded up.
  return (price + 0xffffffffn) >> 32n;
}

/** The average tick over a window from two tick cumulatives, rounded toward negative infinity. */
export function averageTick(older: bigint, newer: bigint, windowSeconds: number): number {
  const delta = newer - older;
  const window = BigInt(windowSeconds);
  let average = delta / window;
  if (delta < 0n && delta % window !== 0n) average -= 1n;
  return Number(average);
}

/**
 * Dollars with 8 decimals per whole token at a tick, the stablecoin counted as $1: the contract's
 * `_priceAtTick` (Uniswap's OracleLibrary.getQuoteAtTick), rounded down.
 */
export function tickPrice8(tick: number, stableIsToken0: boolean, tokenDecimals: number = CTOKEN_DECIMALS, stableDecimals: number = USDC.decimals): bigint {
  const sqrtPrice = sqrtPriceAtTick(tick);
  const baseAmount = stableDecimals <= 8 ? 10n ** BigInt(tokenDecimals + 8 - stableDecimals) : 10n ** BigInt(tokenDecimals);
  const divisor = stableDecimals <= 8 ? 1n : 10n ** BigInt(stableDecimals - 8);
  let quote: bigint;
  if (sqrtPrice <= (1n << 128n) - 1n) {
    const ratioX192 = sqrtPrice * sqrtPrice;
    quote = stableIsToken0 ? ((1n << 192n) * baseAmount) / ratioX192 : (ratioX192 * baseAmount) / (1n << 192n);
  } else {
    const ratioX128 = (sqrtPrice * sqrtPrice) / (1n << 64n);
    quote = stableIsToken0 ? ((1n << 128n) * baseAmount) / ratioX128 : (ratioX128 * baseAmount) / (1n << 128n);
  }
  return quote / divisor;
}

export type IndicativeLeg = {
  unitsWad: bigint;
  /** The pool's average tick over the window and its spot tick. */
  twapTick: number;
  spotTick: number;
  stableIsToken0: boolean;
  /** The NAV feed's last answer, 8 decimals, whatever its age. */
  answer: bigint;
};

export type IndicativeResult = {
  status: IndicativeStatus;
  /** The first leg that failed; 0 for outside_nav_band. */
  index: number;
  /** Σ units × TWAP price, 8 decimals; 0 unless every leg could be valued. */
  value8: bigint;
  /** Σ units × feed answer, 8 decimals. */
  frozenNav8: bigint;
  /** (value − frozen NAV) / frozen NAV in basis points, rounded toward zero as the contract rounds. */
  deviationBps: bigint;
  prices8: bigint[];
};

/** `indicativeStatus()` of the contract, from the same reads. */
export function indicativeValue(legs: readonly IndicativeLeg[], bounds: { maxTickDeviation: number; maxNavDeviationBps: number } = INDICATIVE, decimals: { token: number; stable: number } = { token: CTOKEN_DECIMALS, stable: USDC.decimals }): IndicativeResult {
  const none = (status: IndicativeStatus, index: number): IndicativeResult => ({ status, index, value8: 0n, frozenNav8: 0n, deviationBps: 0n, prices8: [] });
  let value = 0n;
  let frozen = 0n;
  const prices8: bigint[] = [];
  for (const [index, leg] of legs.entries()) {
    const price = tickPrice8(leg.twapTick, leg.stableIsToken0, decimals.token, decimals.stable);
    if (price === 0n || price > (1n << 128n) - 1n) return none("pool_call_failed", index);
    if (Math.abs(leg.twapTick - leg.spotTick) > bounds.maxTickDeviation) return none("twap_spot_deviation", index);
    if (leg.answer <= 0n) return none("non_positive_answer", index);
    value += (leg.unitsWad * price) / WAD;
    frozen += (leg.unitsWad * leg.answer) / WAD;
    prices8.push(price);
  }
  if (frozen === 0n) return { status: "outside_nav_band", index: 0, value8: value, frozenNav8: frozen, deviationBps: 0n, prices8 };
  const deviationBps = ((value - frozen) * 10_000n) / frozen;
  const gap = value > frozen ? value - frozen : frozen - value;
  const status: IndicativeStatus = gap * 10_000n > frozen * BigInt(bounds.maxNavDeviationBps) ? "outside_nav_band" : "ok";
  return { status, index: 0, value8: value, frozenNav8: frozen, deviationBps, prices8 };
}

// ---------------------------------------------------------------------------------------------
// Reading the pools' TWAPs from Base

const SLOT0 = "0x3850c7bd";
/** observe(uint32[]) — Uniswap v3's oracle read, which Slipstream pools keep (checked on Base, 29 Nov 2026). */
const OBSERVE = "0x883bdbfd";
const word = (value: bigint | number) => BigInt(value).toString(16).padStart(64, "0");
const wordAt = (data: string, index: number) => BigInt(`0x${data.slice(2 + index * 64, 66 + index * 64)}`);
const signed = (value: bigint, bits: number) => BigInt.asIntN(bits, value);

/** The calldata of `observe([windowSeconds, 0])`. */
export const observeData = (windowSeconds: number) => `${OBSERVE}${word(32)}${word(2)}${word(windowSeconds)}${word(0)}`;

/** The two tick cumulatives `observe([window, 0])` returned: (int56[] tickCumulatives, uint160[] …). */
export function decodeObserve(value: unknown): { older: bigint; newer: bigint } {
  const data = hex(value);
  if (data.length < 2 + 8 * 64) throw new Error("The pool returned no observations.");
  const offset = Number(wordAt(data, 0)) / 32;
  if (wordAt(data, offset) !== 2n) throw new Error("The pool returned an unexpected number of observations.");
  return { older: signed(wordAt(data, offset + 1), 56), newer: signed(wordAt(data, offset + 2), 56) };
}

/** A pool's spot tick and observation ring from `slot0()` (Slipstream's six fields). */
export function decodeSlot0(value: unknown): { spotTick: number; observationIndex: number; observationCardinality: number; observationCardinalityNext: number } {
  const data = hex(value);
  if (data.length < 2 + 6 * 64) throw new Error("The pool returned no slot0.");
  return { spotTick: Number(signed(wordAt(data, 1), 24)), observationIndex: Number(wordAt(data, 2)), observationCardinality: Number(wordAt(data, 3)), observationCardinalityNext: Number(wordAt(data, 4)) };
}

export type PoolTwap = { symbol: string; token: string; pool: string; stableIsToken0: boolean; spotTick: number; twapTick: number; /** Dollars with 8 decimals per whole token at the average tick. */ price8: string };
export type PoolTwaps = { blockNumber: number; blockTime: string; windowSeconds: number; twaps: PoolTwap[] };

/**
 * Each pinned pool's spot tick and average tick over the window, at one block. The pools are the
 * ones `readPoolPrices` checks against the factory on every read; tokens sort by address in a
 * Uniswap-style pool, so the stablecoin is token0 when its address is the lower one. Throws when a
 * pool does not answer, which is also what a window its observations do not cover looks like.
 */
export async function readPoolTwaps(fetcher: typeof fetch = rpcFetch, entries: readonly PoolEntry[] = STOCK_POOLS, windowSeconds: number = INDICATIVE.windowSeconds): Promise<PoolTwaps> {
  const head = await headBlock(fetcher);
  const calls: Call[] = [{ method: "eth_getBlockByNumber", params: [head.tag, false] }];
  for (const entry of entries) {
    calls.push({ method: "eth_call", params: [{ to: entry.pool, data: SLOT0 }, head.tag] }, { method: "eth_call", params: [{ to: entry.pool, data: observeData(windowSeconds) }, head.tag] });
  }
  const results = await batch(calls, fetcher);
  const twaps = entries.map((entry, index) => {
    const { spotTick } = decodeSlot0(results[1 + index * 2]);
    const { older, newer } = decodeObserve(results[2 + index * 2]);
    const twapTick = averageTick(older, newer, windowSeconds);
    const stableIsToken0 = BigInt(entry.stable.address) < BigInt(entry.token);
    return { symbol: entry.symbol, token: entry.token, pool: entry.pool, stableIsToken0, spotTick, twapTick, price8: tickPrice8(twapTick, stableIsToken0, CTOKEN_DECIMALS, entry.stable.decimals).toString() };
  });
  return { blockNumber: Number(head.number), blockTime: blockTimeOf(results[0]), windowSeconds, twaps };
}

// ---------------------------------------------------------------------------------------------
// The contract, once pinned

/** indicativeStatus() — checked against the compiled contract in onchain/test/GrabitIndicativeNav.test.ts. */
export const INDICATIVE_STATUS_SELECTOR = "0xba20bd32";

export type IndicativeContractRead = { address: string; status: IndicativeStatus; index: number; value8: string; frozenNav8: string; deviationBps: number; blockNumber: number };

/** Decodes the five words of indicativeStatus(): value, frozenNav, deviationBps, status, index. */
export function decodeIndicativeStatus(value: unknown): Omit<IndicativeContractRead, "address" | "blockNumber"> {
  const data = hex(value);
  if (data.length !== 2 + 5 * 64) throw new Error("The indicative contract returned an unexpected answer.");
  const status = INDICATIVE_STATUS[Number(wordAt(data, 3))];
  if (!status) throw new Error("The indicative contract returned an unknown status.");
  return { status, index: Number(wordAt(data, 4)), value8: signed(wordAt(data, 0), 256).toString(), frozenNav8: signed(wordAt(data, 1), 256).toString(), deviationBps: Number(signed(wordAt(data, 2), 256)) };
}

/**
 * GrabitIndicativeNav's own answer at `blockTag`, or null while no contract is pinned
 * (BASE_MAINNET_DEPLOYMENT.indicativeNav). Throws when the read fails.
 */
export async function readIndicativeContract(fetcher: typeof fetch = rpcFetch, blockNumber?: number): Promise<IndicativeContractRead | null> {
  const address = mainnetDeployment().indicativeNav;
  if (!address) return null;
  const tag = blockNumber === undefined ? "latest" : `0x${blockNumber.toString(16)}`;
  const results = await batch([{ method: "eth_chainId", params: [] }, { method: "eth_blockNumber", params: [] }, { method: "eth_call", params: [{ to: address, data: INDICATIVE_STATUS_SELECTOR }, tag] }], fetcher);
  chainCheck(results);
  return { ...decodeIndicativeStatus(results[2]), address, blockNumber: blockNumber ?? Number(BigInt(hex(results[1]))) };
}

/** One plain sentence for a status that gives no value. */
export function indicativeReason(status: IndicativeStatus, symbol: string | null, bounds: { windowSeconds: number; maxTickDeviation: number; maxNavDeviationBps: number } = INDICATIVE): string {
  const pool = symbol ? `The ${symbol} pool` : "A pool";
  const minutes = Math.round(bounds.windowSeconds / 60);
  switch (status) {
    case "window_not_covered": return `${pool}’s price history on Base does not reach back ${minutes} minutes.`;
    case "twap_spot_deviation": return `${pool}’s ${minutes}-minute average is more than ${(bounds.maxTickDeviation / 100).toFixed(0)}% from its last trade, so no average is shown.`;
    case "outside_nav_band": return `The pools’ value is more than ${(bounds.maxNavDeviationBps / 100).toFixed(0)}% from the last NAV, so it is not shown.`;
    case "non_positive_answer": case "feed_call_failed": return `${symbol ? `The ${symbol}` : "A"} NAV feed returned no usable last answer.`;
    case "pool_call_failed": return `${pool} could not be read.`;
    default: return "";
  }
}
