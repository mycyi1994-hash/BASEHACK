/**
 * A second price for each constituent, read straight from Base mainnet (8453): the deepest
 * c-token/USDC concentrated-liquidity pool, an Aerodrome Slipstream pool for all seven (DexScreener
 * `aero`, 28 Nov 2026). The recorded prices come from the Coinbase NAV feeds; this comparison needs
 * no API key, no account and nothing from Basegate's server, so the browser and the publisher can
 * each run it on their own.
 *
 * DEX pools trade around the clock while the feeds freeze outside US market hours, so the publisher
 * applies the comparison only when it records, which is only during the US session.
 */
import type { Composition } from "./basket";
import { COINBASE_STOCKS, CTOKEN_DECIMALS } from "./constituents";
import { batch, blockTimeOf, headBlock, hex, quantity, type Call } from "./mainnet";
import { rpcFetch } from "../rpc/transport";

/**
 * The Slipstream pool factory every pinned pool names in `factory()`; `getPool(token0, token1,
 * tickSpacing)` returns each pinned pool (fixtures/base-tokenized-stocks/pools-onchain-read.json).
 */
export const POOL_FACTORY = "0x9cb220581b91b0c83223012fe69688b92ad07a76";
/** Every pinned pool has tick spacing 10. Slipstream pools are keyed by tick spacing, not fee. */
export const POOL_TICK_SPACING = 10;
/** Native USDC on Base, 6 decimals. */
export const USDC = { symbol: "USDC", address: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", decimals: 6 } as const;

export type PoolEntry = { symbol: string; token: string; pool: string; stable: { symbol: string; address: string; decimals: number } };

const POOLS: Record<string, string> = {
  AAPLc: "0xf5fcb9cdafce67d50afef298f88e709d2b946ba6",
  MSFTc: "0x2740c0faab738f6e346e545fde02aef9b1a01ee7",
  NVDAc: "0xf668e21993f0acd7ab00bb1cfbaed0df28a3c8ec",
  AMZNc: "0x532e0f46d1e528507fc9454d5847c231f23bddf6",
  METAc: "0xd072410fa13d242e1d53721bcf7af02e3455dc96",
  TSLAc: "0x7a33000372f3f028f074182ccb9d16cbeefbf920",
  GOOGLc: "0x16c70f04c3080a127486cdf5a4c33c066bbf47c3",
};

/**
 * Pinned in code, not read from any response, and checked on chain at every read: the pool must
 * hold exactly the c-token and USDC, the pinned factory must name the same pool for them at the
 * pinned tick spacing, and both tokens must still have their decimals.
 */
export const STOCK_POOLS: readonly PoolEntry[] = COINBASE_STOCKS.map(stock => ({ symbol: stock.symbol, token: stock.token, pool: POOLS[stock.symbol], stable: USDC }));

/**
 * The pools and the feeds normally agree within a few tenths of a percent during the session. A NAV
 * more than 1% apart means a price is wrong or a pool was moved. With seven equal weights, one
 * c-token about 7% off moves the NAV that far; a single thin pool moved by one trade usually does not.
 */
export const POOL_TOLERANCE = { navBps: 100 } as const;

const TOKEN0 = "0x0dfe1681";
const TOKEN1 = "0xd21220a7";
const SLOT0 = "0x3850c7bd";
const GET_POOL = "0x28af8d0b";
const DECIMALS = "0x313ce567";
const Q192 = 1n << 192n;
const word = (value: string | bigint | number) => (typeof value === "string" ? value.toLowerCase().replace(/^0x/, "") : value.toString(16)).padStart(64, "0");
const addressOf = (value: unknown) => `0x${hex(value).slice(-40)}`.toLowerCase();

/**
 * Dollars (micros) per whole token from a pool's sqrtPriceX96. Uniswap-style pools quote token1 per
 * token0 in base units as (sqrtPriceX96 / 2^96)^2; the stablecoin counts as $1.
 */
export function poolPriceMicros(sqrtPriceX96: bigint, stableIsToken0: boolean, tokenDecimals: number = CTOKEN_DECIMALS, stableDecimals: number = USDC.decimals): bigint {
  if (sqrtPriceX96 <= 0n) throw new Error("The pool returned no price.");
  const square = sqrtPriceX96 * sqrtPriceX96;
  const wholeToken = 10n ** BigInt(tokenDecimals);
  // Stable base units per whole token, then scaled from the stablecoin's decimals to micros.
  const scale = (value: bigint) => stableDecimals >= 6 ? value / 10n ** BigInt(stableDecimals - 6) : value * 10n ** BigInt(6 - stableDecimals);
  return scale(stableIsToken0 ? (wholeToken * Q192) / square : (wholeToken * square) / Q192);
}

export type PoolPrice = { symbol: string; token: string; pool: string; stable: string; priceMicros: string };
export type PoolPrices = { blockNumber: number; blockTime: string; prices: PoolPrice[] };

/** Reads every pool at one block, after confirming each pool, its tokens and their decimals on chain. */
export async function readPoolPrices(fetcher: typeof fetch = rpcFetch, entries: readonly PoolEntry[] = STOCK_POOLS): Promise<PoolPrices> {
  const head = await headBlock(fetcher);
  const call = (to: string, data: string): Call => ({ method: "eth_call", params: [{ to, data }, head.tag] });
  const calls: Call[] = [{ method: "eth_getBlockByNumber", params: [head.tag, false] }, call(USDC.address, DECIMALS)];
  for (const entry of entries) {
    const [first, second] = BigInt(entry.stable.address) < BigInt(entry.token) ? [entry.stable.address, entry.token] : [entry.token, entry.stable.address];
    calls.push(
      call(entry.pool, TOKEN0),
      call(entry.pool, TOKEN1),
      call(POOL_FACTORY, `${GET_POOL}${word(first)}${word(second)}${word(POOL_TICK_SPACING)}`),
      call(entry.token, DECIMALS),
      call(entry.pool, SLOT0),
    );
  }
  const results = await batch(calls, fetcher);
  const blockTime = blockTimeOf(results[0]);
  if (quantity(results[1]) !== BigInt(USDC.decimals)) throw new Error("USDC no longer has 6 decimals.");
  const prices = entries.map((entry, index) => {
    const [token0, token1, named, decimals, slot0] = results.slice(2 + index * 5, 7 + index * 5);
    const pair = [addressOf(token0), addressOf(token1)];
    if (!(pair.includes(entry.token) && pair.includes(entry.stable.address))) throw new Error(`The ${entry.symbol} pool holds other tokens.`);
    // Only the factory's own pools are registered in it, so this also proves the pool is a Slipstream pool.
    if (addressOf(named) !== entry.pool) throw new Error(`The factory names a different ${entry.symbol} pool.`);
    if (quantity(decimals) !== BigInt(CTOKEN_DECIMALS)) throw new Error(`${entry.symbol} no longer has ${CTOKEN_DECIMALS} decimals.`);
    const sqrtPriceX96 = BigInt(`0x${hex(slot0).slice(2, 66) || "0"}`);
    return { symbol: entry.symbol, token: entry.token, pool: entry.pool, stable: entry.stable.symbol, priceMicros: poolPriceMicros(sqrtPriceX96, pair[0] === entry.stable.address).toString() };
  });
  return { blockNumber: Number(head.number), blockTime, prices };
}

export type PriceComparison = {
  rows: { symbol: string; recordedMicros: string; poolMicros: string; differenceBps: number }[];
  recordedNavMicros: string;
  /** The recorded units valued at the pool prices, with the same integer rounding as the NAV. */
  poolNavMicros: string;
  navDifferenceBps: number;
  agrees: boolean;
};

const WAD = 10n ** 18n;
/** Basis points to two decimals (hundredths of a percent), signed: positive when the pool is above the record. */
export const differenceBps = (pool: bigint, recorded: bigint) => Number(((pool - recorded) * 1_000_000n) / recorded) / 100;
const bps = differenceBps;

/**
 * Compares a composition with pool prices. Returns null unless every holding is one of the pinned
 * tokens at its pinned address, so a document for other tokens is never compared with these pools.
 */
export function comparePrices(composition: Pick<Composition, "holdings" | "navPerShareMicros">, pools: Pick<PoolPrices, "prices">): PriceComparison | null {
  if (!composition.holdings.length) return null;
  const rows = [];
  let poolNav = 0n;
  for (const holding of composition.holdings) {
    const pool = pools.prices.find(price => price.symbol === holding.symbol && price.token === holding.address.toLowerCase());
    const recorded = BigInt(holding.priceMicros);
    if (!pool || recorded <= 0n) return null;
    const poolMicros = BigInt(pool.priceMicros);
    poolNav += (BigInt(holding.unitsWad) * poolMicros) / WAD;
    rows.push({ symbol: holding.symbol, recordedMicros: holding.priceMicros, poolMicros: pool.priceMicros, differenceBps: bps(poolMicros, recorded) });
  }
  const recordedNav = BigInt(composition.navPerShareMicros);
  if (recordedNav <= 0n) return null;
  const navDifferenceBps = bps(poolNav, recordedNav);
  const agrees = Math.abs(navDifferenceBps) <= POOL_TOLERANCE.navBps;
  return { rows, recordedNavMicros: recordedNav.toString(), poolNavMicros: poolNav.toString(), navDifferenceBps, agrees };
}

/** "+0.12%" / "−0.40%" from hundredths of a percent. */
export function formatDifference(bpsValue: number): string {
  const percent = Math.abs(bpsValue) / 100;
  const text = `${percent.toFixed(2)}%`;
  return text === "0.00%" ? text : `${bpsValue < 0 ? "−" : "+"}${text}`;
}
