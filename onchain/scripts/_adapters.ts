/**
 * The optional reference integrations of the Base mainnet read-only set (`--with-adapters`): the
 * session guard in the shapes lending protocols already read, deployed once by Grabit around a real
 * Coinbase feed so anyone can call them, and the example consumer around the MAG7 guard.
 *
 *   1. GrabitSessionGuard (Extended) around the Coinbase NVDA feed;
 *   2. GrabitMorphoOracle for NVDAc (8 decimals) against USDC (6 decimals), quoted through
 *      Chainlink USDC / USD, strict (reverts MarketClosed while the US session is closed);
 *   3. GrabitGuardedAggregator around the same guard, strict, for Aave-style oracles;
 *   4. SessionAwareConsumer around the MAG7 GrabitSessionGuard (Extended) of the set.
 *
 * The arguments are the ones `npm run fork:guard-adapters` runs on Base mainnet forks
 * (fixtures/base-tokenized-stocks/guard-adapters-fork-run.json). They hold nothing and have no owner.
 */
import { getAddress, parseAbi, type Address } from "viem";
import { FEED_MAX_AGE_MS } from "../../lib/stocks/chainlink-prices";
import { COINBASE_STOCKS, CTOKEN_DECIMALS } from "../../lib/stocks/constituents";
import { USDC } from "../../lib/stocks/pool-prices";
import { SESSION_MODE } from "./_stack";

export const ADAPTER_STOCK = COINBASE_STOCKS.find(stock => stock.symbol === "NVDAc")!;
/**
 * Chainlink USDC / USD on Base: listed in Chainlink's reference data directory for Base mainnet
 * (8 decimals, 24-hour heartbeat), checked on chain before anything is sent.
 */
export const USDC_USD_FEED = getAddress("0x7e860098F58bBFC8648a4311b374B1D669a2bc6B");
/** 24 h 15 min, the app's FEED_MAX_AGE_MS: the stock feeds' heartbeat with a margin. */
export const ADAPTER_MAX_AGE = BigInt(FEED_MAX_AGE_MS / 1000);
/** 25 hours for the loan token's feed: its 24-hour heartbeat with a margin. */
export const ADAPTER_MAX_QUOTE_AGE = 90_000n;
/** Gas limits used for the cost line before the guard exists (the adapters check its code). */
export const ADAPTER_GAS_FALLBACK = { guard: 1_400_000n, morpho: 1_200_000n, aggregator: 1_000_000n, consumer: 500_000n } as const;

export const ADAPTER_FEED_ABI = parseAbi([
  "function description() view returns (string)",
  "function decimals() view returns (uint8)",
  "function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
]);

export const adapterGuardArguments = () => [getAddress(ADAPTER_STOCK.feed), SESSION_MODE.Extended] as const;
export const morphoOracleArguments = (guard: Address) => [guard, USDC_USD_FEED, CTOKEN_DECIMALS, USDC.decimals, ADAPTER_MAX_AGE, ADAPTER_MAX_QUOTE_AGE, false] as const;
export const guardedAggregatorArguments = (guard: Address) => [guard, ADAPTER_MAX_AGE, false] as const;
export const consumerArguments = (mag7Guard: Address) => [mag7Guard, ADAPTER_MAX_AGE] as const;
