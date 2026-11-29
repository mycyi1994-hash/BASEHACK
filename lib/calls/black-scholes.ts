/**
 * Black–Scholes for the MAG7 options desk: the covered call desk (contracts/GrabitCallDesk.sol) and
 * the cash-secured put desk (contracts/GrabitPutDesk.sol). The contracts price every option on chain
 * with contracts/GrabitBlackScholes.sol; this is the same formula in double precision, so a browser
 * recomputes a premium from its inputs. onchain/test/GrabitCallDesk.test.ts and
 * GrabitPutDesk.test.ts measure the two against each other over a grid of inputs.
 */

/** Seconds in the contract's year (365 days). */
export const YEAR_SECONDS = 365 * 86_400;

/** The standard normal cumulative distribution, to about 7.5e-8 (Abramowitz and Stegun 26.2.17), as on chain. */
export function normalCdf(x: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const density = Math.exp(-x * x / 2) / Math.sqrt(2 * Math.PI);
  const tail = density * t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return x >= 0 ? 1 - tail : tail;
}

/**
 * A European call on one unit: spot, strike, years to expiry, and the volatility and rate a year.
 * At or after expiry, or with no volatility, it is worth what it pays.
 */
export function callPrice(spot: number, strike: number, years: number, volatility: number, rate: number): number {
  if (years <= 0 || volatility <= 0) return Math.max(spot - strike, 0);
  const root = volatility * Math.sqrt(years);
  const d1 = (Math.log(spot / strike) + (rate + volatility * volatility / 2) * years) / root;
  const d2 = d1 - root;
  return Math.max(0, spot * normalCdf(d1) - strike * Math.exp(-rate * years) * normalCdf(d2));
}

/** callPrice in the contract's units: spot and strike in micros, time in seconds; the price in micros (not rounded). */
export function callPriceMicros(spotMicros: bigint, strikeMicros: bigint, secondsToExpiry: number, volatility: number, rate: number): number {
  return callPrice(Number(spotMicros) / 1e6, Number(strikeMicros) / 1e6, secondsToExpiry / YEAR_SECONDS, volatility, rate) * 1e6;
}

/**
 * A European put on one unit, P = K·e^(−rT)·N(−d2) − S·N(−d1), computed directly as on chain. At or
 * after expiry, or with no volatility, it is worth what it pays.
 */
export function putPrice(spot: number, strike: number, years: number, volatility: number, rate: number): number {
  if (years <= 0 || volatility <= 0) return Math.max(strike - spot, 0);
  const root = volatility * Math.sqrt(years);
  const d1 = (Math.log(spot / strike) + (rate + volatility * volatility / 2) * years) / root;
  const d2 = d1 - root;
  return Math.max(0, strike * Math.exp(-rate * years) * normalCdf(-d2) - spot * normalCdf(-d1));
}

/** putPrice in the contract's units: spot and strike in micros, time in seconds; the price in micros (not rounded). */
export function putPriceMicros(spotMicros: bigint, strikeMicros: bigint, secondsToExpiry: number, volatility: number, rate: number): number {
  return putPrice(Number(spotMicros) / 1e6, Number(strikeMicros) / 1e6, secondsToExpiry / YEAR_SECONDS, volatility, rate) * 1e6;
}
