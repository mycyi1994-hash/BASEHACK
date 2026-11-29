/**
 * The session guard's lending adapters against a real Coinbase NAV feed on Base mainnet, without
 * touching the chain. It forks Base mainnet (8453) into Hardhat's in-process network at three pinned
 * blocks of the same two days and, at each:
 *
 *   1. deploys GrabitSessionGuard around the Coinbase NVDA feed, GrabitMorphoOracle for NVDAc (8
 *      decimals) against USDC (6 decimals) in three forms (strict; strict with Chainlink's USDC / USD
 *      feed as the loan token's price; last-price mode) and GrabitGuardedAggregator (strict);
 *   2. reads the feed, the guard's session and each adapter;
 *   3. compares with the app: `marketSession` (lib/stocks/market-session.ts) for the session and
 *      `morphoOraclePrice` (lib/stocks/morpho-oracle.ts) for the price, to the last unit;
 *   4. writes fixtures/base-tokenized-stocks/guard-adapters-fork-run.json.
 *
 * The blocks (FORK_BLOCKS overrides, comma-separated):
 *   63015124  Fri 27 Nov 2026 15:30:00 UTC, 10:30 New York: the session is open
 *   63141124  Fri 27 Nov 2026 22:30:00 UTC, 17:30 New York: an NYSE early close, closed since 17:00
 *   63438124  Sat 28 Nov 2026 15:00:00 UTC, 10:00 New York: the weekend
 *
 * No B20 token code runs (the oracle takes the tokens' decimals as numbers), so a Hardhat fork can
 * do this. No key is used and nothing is broadcast. Hardhat caches what it fetches at a pinned block.
 *
 * Run: npm run fork:guard-adapters
 */
import hre from "hardhat";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { decodeErrorResult, decodeFunctionResult, encodeFunctionData, formatUnits, getAddress, parseAbi, zeroAddress, type Abi, type Address, type Hex } from "viem";
import { BASE_MAINNET } from "./_deployment";
import { FEED_MAX_AGE_MS } from "../../lib/stocks/chainlink-prices";
import { COINBASE_STOCKS, CTOKEN_DECIMALS } from "../../lib/stocks/constituents";
import { marketSession } from "../../lib/stocks/market-session";
import { morphoMaxBorrow, morphoOraclePrice } from "../../lib/stocks/morpho-oracle";
import { USDC } from "../../lib/stocks/pool-prices";

const FORK_RPC = process.env.FORK_RPC_URL || BASE_MAINNET.rpcUrl;
const FORK_BLOCKS = (process.env.FORK_BLOCKS || "63015124,63141124,63438124").split(",").map(value => BigInt(value.trim()));
const NVDA = COINBASE_STOCKS.find(stock => stock.symbol === "NVDAc")!;
/**
 * Chainlink USDC / USD on Base: listed in Chainlink's reference data directory for Base mainnet
 * (reference-data-directory.vercel.app/feeds-ethereum-mainnet-base-1.json: 8 decimals, 24-hour
 * heartbeat, 0.3% deviation) and checked here on chain (description and decimals).
 */
const USDC_USD_FEED = getAddress("0x7e860098F58bBFC8648a4311b374B1D669a2bc6B");
const MAX_AGE = BigInt(FEED_MAX_AGE_MS / 1000);
/** 25 hours for the loan token's feed: its 24-hour heartbeat with a margin. */
const MAX_QUOTE_AGE = 90_000n;
const STATES = ["Open", "Weekend", "Holiday", "BeforeOpen", "AfterClose", "CalendarExpired", "EarlyClose"];
const REASONS = ["open", "weekend", "holiday", "before_open", "after_close", "calendar", "early_close"];
const feedAbi = parseAbi([
  "function description() view returns (string)",
  "function decimals() view returns (uint8)",
  "function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
]);
const iso = (seconds: bigint | number) => new Date(Number(seconds) * 1000).toISOString();

type Outcome = { value: string } | { revert: string; args: string[] };

/**
 * A view's single number, or the custom error it reverted with (the guard's MarketClosed among
 * them), decoded from the revert data of a plain eth_call on the fork.
 */
async function outcome(address: Address, functionName: string, errors: Abi): Promise<Outcome> {
  const abi = parseAbi([`function ${functionName}() view returns (uint256)`]);
  try {
    const data = await hre.network.provider.request({ method: "eth_call", params: [{ to: address, data: encodeFunctionData({ abi, functionName }) }, "latest"] }) as Hex;
    return { value: (decodeFunctionResult({ abi, functionName, data }) as bigint).toString() };
  } catch (error) {
    const data = (error as { data?: unknown }).data;
    if (typeof data !== "string" || !data.startsWith("0x")) throw error;
    const decoded = decodeErrorResult({ abi: errors, data: data as Hex });
    return { revert: decoded.errorName, args: (decoded.args ?? []).map(String) };
  }
}

async function runAt(forkBlock: bigint) {
  await hre.network.provider.request({ method: "hardhat_reset", params: [{ forking: { jsonRpcUrl: FORK_RPC, blockNumber: Number(forkBlock) } }] });
  const publicClient = await hre.viem.getPublicClient();
  const forked = await publicClient.getBlock({ blockNumber: forkBlock });
  // Calls run on a local block two seconds after the fork block: the node knows no hardfork history
  // for the forked chain's own blocks.
  await hre.network.provider.request({ method: "evm_setNextBlockTimestamp", params: [Number(forked.timestamp + 2n)] });
  await hre.network.provider.request({ method: "evm_mine", params: [] });

  const feed = getAddress(NVDA.feed);
  const description = await publicClient.readContract({ address: feed, abi: feedAbi, functionName: "description" });
  if (description !== NVDA.description) throw new Error(`${feed} describes itself as "${description}"`);
  const quoteDescription = await publicClient.readContract({ address: USDC_USD_FEED, abi: feedAbi, functionName: "description" });
  const quoteDecimals = await publicClient.readContract({ address: USDC_USD_FEED, abi: feedAbi, functionName: "decimals" });
  if (quoteDescription !== "USDC / USD" || quoteDecimals !== 8) throw new Error(`${USDC_USD_FEED} is "${quoteDescription}" with ${quoteDecimals} decimals, not Chainlink USDC / USD`);

  // Hardhat stamps each new block from the wall clock; each deployment's block gets a fixed time
  // instead (3 to 7 seconds after the fork block), so a rerun reads at the same moment.
  let offset = 2n;
  const nextBlock = () => hre.network.provider.request({ method: "evm_setNextBlockTimestamp", params: [Number(forked.timestamp + ++offset)] });
  await nextBlock();
  const guard = await hre.viem.deployContract("GrabitSessionGuard", [feed, 0]);
  const morpho = async (quoteFeed: Address, lastPrice: boolean) => {
    await nextBlock();
    return hre.viem.deployContract("GrabitMorphoOracle", [guard.address, quoteFeed, CTOKEN_DECIMALS, USDC.decimals, MAX_AGE, MAX_QUOTE_AGE, lastPrice]);
  };
  const strict = await morpho(zeroAddress, false);
  const withQuote = await morpho(USDC_USD_FEED, false);
  const lastPrice = await morpho(zeroAddress, true);
  await nextBlock();
  const aggregator = await hre.viem.deployContract("GrabitGuardedAggregator", [guard.address, MAX_AGE, false]);

  const head = await publicClient.getBlock();
  const [roundId, answer, , updatedAt] = await publicClient.readContract({ address: feed, abi: feedAbi, functionName: "latestRoundData" });
  const [, quoteAnswer, , quoteUpdatedAt] = await publicClient.readContract({ address: USDC_USD_FEED, abi: feedAbi, functionName: "latestRoundData" });
  const [state, nextOpen, closesAt] = await guard.read.sessionStatus();
  // The adapters' own errors and the guard's MarketClosed, which passes through them.
  const errors = [...strict.abi, ...guard.abi, ...aggregator.abi].filter(item => item.type === "error") as Abi;
  const prices = { strict: await outcome(strict.address, "price", errors), strictWithUsdcUsd: await outcome(withQuote.address, "price", errors), lastPriceMode: await outcome(lastPrice.address, "price", errors) };
  const latestAnswer = await outcome(aggregator.address, "latestAnswer", errors);
  const gas = "value" in prices.strict
    ? Number(await publicClient.estimateContractGas({ address: strict.address, abi: strict.abi, functionName: "price" }))
    : null;

  // The app's side: the session from its calendar, the prices from its arithmetic over the same reads.
  const session = marketSession(Number(head.timestamp) * 1000);
  const base = { baseAnswer: answer, baseFeedDecimals: 8, baseTokenDecimals: CTOKEN_DECIMALS, quoteTokenDecimals: USDC.decimals };
  const expected = { plain: morphoOraclePrice(base), withUsdcUsd: morphoOraclePrice({ ...base, quote: { answer: quoteAnswer, feedDecimals: quoteDecimals } }) };
  const closed = { revert: "MarketClosed", args: [String(state), nextOpen.toString()] };
  const sessionAgrees = REASONS[state] === (session.reason ?? "open") && (session.nextOpenAt ? BigInt(Date.parse(session.nextOpenAt) / 1000) : 0n) === nextOpen && (session.closesAt ? BigInt(Date.parse(session.closesAt) / 1000) : 0n) === closesAt;
  const same = (got: Outcome, want: Outcome) => JSON.stringify(got) === JSON.stringify(want);
  const pricesAgree = session.open
    ? same(prices.strict, { value: expected.plain.toString() }) && same(prices.strictWithUsdcUsd, { value: expected.withUsdcUsd.toString() }) && same(latestAnswer, { value: answer.toString() })
    : same(prices.strict, closed) && same(prices.strictWithUsdcUsd, closed) && same(latestAnswer, closed);
  const lastPriceAgrees = same(prices.lastPriceMode, { value: expected.plain.toString() });

  const show = (result: Outcome) => "value" in result ? result.value : `reverts ${result.revert}(${result.args.join(", ")})`;
  console.log(`\nblock ${forkBlock} (${iso(forked.timestamp)}), read at ${iso(head.timestamp)}`);
  console.log(`  Coinbase NVDA feed: ${answer} ($${formatUnits(answer, 8)}), updated ${iso(updatedAt)}, ${Number(head.timestamp - updatedAt)} s before the read`);
  console.log(`  Chainlink USDC / USD: ${quoteAnswer} ($${formatUnits(quoteAnswer, 8)}), updated ${iso(quoteUpdatedAt)}`);
  console.log(`  guard: ${STATES[state]}${nextOpen ? `, next open ${iso(nextOpen)}` : ""}${closesAt ? `, closes ${iso(closesAt)}` : ""}; the app's calendar: ${session.reason ?? "open"} -> ${sessionAgrees ? "identical" : "DIFFERENT"}`);
  console.log(`  GrabitMorphoOracle.price() strict:            ${show(prices.strict)}`);
  console.log(`  GrabitMorphoOracle.price() with USDC / USD:   ${show(prices.strictWithUsdcUsd)}`);
  console.log(`  GrabitMorphoOracle.price() last-price mode:   ${show(prices.lastPriceMode)}`);
  console.log(`  GrabitGuardedAggregator.latestAnswer():       ${show(latestAnswer)}`);
  console.log(`  the app's morphoOraclePrice over the same reads: ${expected.plain} and ${expected.withUsdcUsd} -> ${pricesAgree && lastPriceAgrees ? "as expected" : "DIFFERENT"}`);
  if (gas) console.log(`  price() gas ${gas} (estimateGas, with the 21,000 base)`);
  if (!sessionAgrees || !pricesAgree || !lastPriceAgrees) throw new Error(`The adapters and the app disagree at block ${forkBlock}.`);

  return {
    forkBlock: Number(forkBlock), forkBlockTime: iso(forked.timestamp), readAtLocalBlock: Number(head.number), readAtTime: iso(head.timestamp),
    feed: { symbol: NVDA.symbol, address: feed, description, roundId: roundId.toString(), answer: answer.toString(), updatedAt: iso(updatedAt), ageSeconds: Number(head.timestamp - updatedAt) },
    quoteFeed: { address: USDC_USD_FEED, description: quoteDescription, decimals: quoteDecimals, answer: quoteAnswer.toString(), updatedAt: iso(quoteUpdatedAt) },
    guard: { state: STATES[state], stateCode: state, nextOpen: nextOpen ? iso(nextOpen) : null, closesAt: closesAt ? iso(closesAt) : null },
    app: { session, morphoOraclePrice: expected.plain.toString(), morphoOraclePriceWithUsdcUsd: expected.withUsdcUsd.toString(), maxBorrowOf10NvdacAt625Lltv: morphoMaxBorrow(10n ** 9n, expected.plain, 625n * 10n ** 15n).toString() },
    morphoOracle: { scaleFactor: (await strict.read.SCALE_FACTOR()).toString(), scaleFactorWithUsdcUsd: (await withQuote.read.SCALE_FACTOR()).toString(), ...prices, priceGasEstimate: gas },
    guardedAggregator: { latestAnswer },
    agrees: { session: sessionAgrees, prices: pricesAgree, lastPriceMode: lastPriceAgrees },
  };
}

async function main() {
  if (hre.network.name !== "hardhat") throw new Error("This runs on a local fork only: npm run fork:guard-adapters");
  if (hre.network.config.chainId !== BASE_MAINNET.chainId) throw new Error("Run it with HARDHAT_CHAIN_ID=8453 (npm run fork:guard-adapters sets it).");
  console.log(`GrabitSessionGuard + GrabitMorphoOracle + GrabitGuardedAggregator around ${NVDA.description} (${NVDA.feed}) on forks of Base mainnet, in memory only`);
  const runs = [];
  for (const block of FORK_BLOCKS) runs.push(await runAt(block));
  const record = {
    ranAt: new Date().toISOString(), rpc: FORK_RPC, chainId: BASE_MAINNET.chainId,
    collateral: { symbol: NVDA.symbol, token: NVDA.token, decimals: CTOKEN_DECIMALS }, loanToken: { symbol: USDC.symbol, address: USDC.address, decimals: USDC.decimals },
    maxBaseAgeSeconds: Number(MAX_AGE), maxQuoteAgeSeconds: Number(MAX_QUOTE_AGE),
    note: "price() is Morpho Blue's IOracle.price(): 1 base unit of NVDAc in base units of USDC, scaled by 1e36. Strict mode reverts the guard's MarketClosed(state, nextOpen) while the US session is closed; last-price mode serves the feed's last answer.",
    runs,
  };
  const out = join(__dirname, "../../fixtures/base-tokenized-stocks/guard-adapters-fork-run.json");
  writeFileSync(out, `${JSON.stringify(record, null, 2)}\n`);
  console.log(`\nwrote ${out}`);
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
