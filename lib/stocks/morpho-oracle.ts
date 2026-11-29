/**
 * The arithmetic of contracts/adapters/GrabitMorphoOracle.sol, for the app, the fork run and
 * integrators' own checks: Morpho Blue's `IOracle.price()` is the price of 1 base unit of the
 * collateral in base units of the loan token, scaled by 1e36 (morpho-org/morpho-blue,
 * src/interfaces/IOracle.sol), and Morpho's own Chainlink oracle scales its feeds by
 * 10^(36 + loan-token decimals + quote-feed decimals − collateral decimals − base-feed decimals)
 * (morpho-org/morpho-blue-oracles, MorphoChainlinkOracleV2.sol). Integer arithmetic, rounded down
 * exactly as the contract rounds; onchain/test/GuardAdapters.test.ts checks one against the other.
 */
export const MORPHO_ORACLE_PRICE_SCALE = 10n ** 36n;

export type MorphoOracleInput = {
  /** The collateral feed's answer (a Coinbase NAV feed or a GrabitFeedNav: 8 decimals). */
  baseAnswer: bigint;
  baseFeedDecimals: number;
  /** The collateral token's decimals: 8 for a Coinbase tokenized stock. */
  baseTokenDecimals: number;
  /** The loan token's decimals: 6 for USDC. */
  quoteTokenDecimals: number;
  /** The loan token's own feed, when the oracle has one; without it the loan token counts as one unit. */
  quote?: { answer: bigint; feedDecimals: number };
};

/** 10^(36 + dQ + fpQ − dB − fpB); throws where the contract's constructor reverts InvalidDecimals. */
export function morphoScaleFactor(input: Omit<MorphoOracleInput, "baseAnswer" | "quote"> & { quoteFeedDecimals?: number }): bigint {
  const exponent = 36 + input.quoteTokenDecimals + (input.quoteFeedDecimals ?? 0) - input.baseTokenDecimals - input.baseFeedDecimals;
  if (exponent < 0 || exponent > 77) throw new Error("These decimals do not fit Morpho's 1e36 scale.");
  return 10n ** BigInt(exponent);
}

/** `price()` as GrabitMorphoOracle computes it. */
export function morphoOraclePrice(input: MorphoOracleInput): bigint {
  if (input.baseAnswer <= 0n || (input.quote && input.quote.answer <= 0n)) throw new Error("A feed answer is not positive.");
  const scaled = morphoScaleFactor({ ...input, quoteFeedDecimals: input.quote?.feedDecimals }) * input.baseAnswer;
  return input.quote ? scaled / input.quote.answer : scaled;
}

/** Morpho's health rule (Morpho.sol `_isHealthy`): the most that `collateral` base units can back at `lltvWad`. */
export function morphoMaxBorrow(collateral: bigint, price: bigint, lltvWad: bigint): bigint {
  return (((collateral * price) / MORPHO_ORACLE_PRICE_SCALE) * lltvWad) / 10n ** 18n;
}
