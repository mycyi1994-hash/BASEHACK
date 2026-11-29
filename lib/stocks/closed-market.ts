/**
 * The closed-market rule of the two Uniswap v4 pools (contracts/GrabitRwaLiquidityHook.sol and
 * contracts/GrabitRangeLiquidityHook.sol) when they are deployed with a GrabitSessionGuard: the
 * Coinbase NAV feeds, and so MAG7's NAV record, stop outside the US session while the pools trade
 * around the clock, so a pool on a frozen NAV would let traders who know the weekend's news trade
 * against its providers at the old price.
 *
 * While the guard says the session is closed, a swap that moves the pool's price away from the last
 * NAV pays a closed-market fee, 1% at the record rising evenly to 5% after 24 hours; a swap back
 * toward the NAV pays the normal 0.30% and may not go past it; the pool uses a record up to four days
 * old (the calendar's longest closure is 83 hours: an early close on Thursday 24 Dec 2026, Christmas, a weekend). Liquidity can still be added and removed, and the
 * first NAV record after the open re-centres the pool as always. While the session is open, or
 * without a guard, the fee is 0.30% rising to 1.00% over the record's hour, and an older record stops
 * swaps.
 *
 * Every function here is the contracts' integer arithmetic, so the app's figures are the hook's own:
 * onchain/test/ClosedMarketPools.test.ts checks them against both hooks on a Hardhat network.
 */

/** In hundredths of a basis point, as Uniswap v4 fees are: 3,000 is 0.30%. */
export const OPEN_MIN_FEE_PIPS = 3_000;
export const OPEN_MAX_FEE_PIPS = 10_000;
export const OPEN_MAX_NAV_AGE_SECONDS = 3_600;
export const CLOSED_MIN_FEE_PIPS = 10_000;
export const CLOSED_MAX_FEE_PIPS = 50_000;
export const CLOSED_FEE_RAMP_SECONDS = 86_400;
export const CLOSED_MAX_NAV_AGE_SECONDS = 4 * 86_400;
/** A record dated this far past the block still counts as fresh. */
export const CLOCK_TOLERANCE_SECONDS = 60;

/** The rule in two sentences, as the Pools page states it. */
export const CLOSED_MARKET_RULE = [
  "While the US market is closed, a trade that moves the pool’s price away from the last NAV pays a closed-market fee of 1%, rising to 5% over 24 hours, and a trade back toward the NAV pays the normal 0.30% but cannot go past it.",
  "Adding and removing liquidity stay open, and the first NAV record after the market opens moves the pool back to the NAV.",
] as const;

/** A fee rising evenly from `low` at the record to `high` at `period` seconds after it, then flat (the hooks' _ramp). */
function ramp(ageSeconds: number, low: number, high: number, period: number): number {
  const age = Math.max(0, Math.floor(ageSeconds));
  if (age >= period) return high;
  return low + Math.floor((high - low) * age / period);
}

/** The fee while the session is open (or without a guard), for a record `ageSeconds` old. */
export const openMarketFeePips = (ageSeconds: number) => ramp(ageSeconds, OPEN_MIN_FEE_PIPS, OPEN_MAX_FEE_PIPS, OPEN_MAX_NAV_AGE_SECONDS);
/** The closed-market fee of a swap away from the NAV, for a record `ageSeconds` old. */
export const closedMarketFeePips = (ageSeconds: number) => ramp(ageSeconds, CLOSED_MIN_FEE_PIPS, CLOSED_MAX_FEE_PIPS, CLOSED_FEE_RAMP_SECONDS);

export type SwapFeeInput = {
  /** Whether the hook's guard says the session is open; true for a hook without a guard. */
  marketOpen: boolean;
  /** The block's time and the NAV record's updatedAt, in seconds. */
  now: number;
  navUpdatedAt: number;
  /** The pool's price and the NAV's, as √price × 2^96 (currency1 per currency0). */
  poolSqrtPriceX96: bigint;
  navSqrtPriceX96: bigint;
  /** Whether the swap sells currency0, which lowers the price. */
  zeroForOne: boolean;
  /**
   * The pool held at the NAV only: the record its ranges are centred on. A newer record moves the
   * pool to the NAV before the swap, so the swap starts there. Leave it out for the range pool.
   */
  peggedAt?: number;
};

export type SwapFee =
  | { ok: true; feePips: number; closed: boolean; towardNav: boolean }
  | { ok: false; reason: "nav_too_old" | "nav_in_future" };

/**
 * The fee a swap pays now, as the hook's beforeSwap sets it, or why the hook refuses it. A
 * closed-market swap toward the NAV (`towardNav`) is also refused if it would end past the NAV;
 * that depends on its size, so the router's quote says it.
 */
export function poolSwapFee(input: SwapFeeInput): SwapFee {
  const maxAge = input.marketOpen ? OPEN_MAX_NAV_AGE_SECONDS : CLOSED_MAX_NAV_AGE_SECONDS;
  if (input.navUpdatedAt > input.now + CLOCK_TOLERANCE_SECONDS) return { ok: false, reason: "nav_in_future" };
  if (input.now > input.navUpdatedAt + maxAge) return { ok: false, reason: "nav_too_old" };
  const age = input.now - input.navUpdatedAt;
  if (input.marketOpen) return { ok: true, feePips: openMarketFeePips(age), closed: false, towardNav: false };
  const start = input.peggedAt !== undefined && input.peggedAt !== input.navUpdatedAt ? input.navSqrtPriceX96 : input.poolSqrtPriceX96;
  const towardNav = input.zeroForOne ? start > input.navSqrtPriceX96 : start < input.navSqrtPriceX96;
  return { ok: true, feePips: towardNav ? OPEN_MIN_FEE_PIPS : closedMarketFeePips(age), closed: true, towardNav };
}
