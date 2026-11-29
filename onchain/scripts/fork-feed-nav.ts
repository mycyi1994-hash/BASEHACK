/**
 * GrabitFeedNav against the real Coinbase NAV feeds on Base mainnet, without touching the chain.
 * It forks Base mainnet (8453) at a pinned block into Hardhat's in-process network and:
 *
 *   1. reads the seven feeds with the app's own reader (`readChainlinkPrices` in
 *      lib/stocks/chainlink-prices.ts, through a fetch that answers from the fork), and prices the
 *      basket with the app's own evaluation (`evaluateBasket` in lib/stocks/basket.ts): a first
 *      fixing at the inception NAV of $100, equal weight, from those feed prices;
 *   2. deploys GrabitFeedNav on the fork with the seven pinned feeds, those units, each feed's
 *      pinned description and the app's maximum feed age (24 h 15 min);
 *   3. compares its `latestRoundData()` with the app's arithmetic over the same feed reads at the
 *      same block, to the last unit, and measures its gas;
 *   4. moves the fork's clock past the oldest feed's maximum age and reads the status view;
 *   5. writes the result to fixtures/base-tokenized-stocks/feed-nav-fork-run.json.
 *
 * The block is pinned (FORK_BLOCK, default below: 28 Nov 2026 06:38:10 UTC, outside the US session,
 * when every feed holds its last answer of 27 Nov and the oldest is under 16 hours old) so Hardhat caches what it fetches and a rerun sends almost nothing to
 * the public RPC, which allows 25 calls a second. The chain id is 8453 (set by the npm script), so the
 * app's reader accepts the fork as Base mainnet. No key is used and nothing is broadcast.
 *
 * Run: npm run fork:feed-nav
 */
import hre from "hardhat";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { formatUnits, parseAbi, zeroAddress, type Address } from "viem";
import { BASE_MAINNET } from "./_deployment";
import { STOCKS_PRODUCT, WAD, basketNavMicros, constituentsWithAddresses, evaluateBasket } from "../../lib/stocks/basket";
import { FEED_MAX_AGE_MS, readChainlinkPrices } from "../../lib/stocks/chainlink-prices";
import { COINBASE_STOCKS } from "../../lib/stocks/constituents";
import { feedQuotes } from "../../lib/stocks/prices";

const FORK_RPC = process.env.FORK_RPC_URL || BASE_MAINNET.rpcUrl;
const FORK_BLOCK = BigInt(process.env.FORK_BLOCK || "63287574");
const DESCRIPTION = "Grabit MAG7 / USD";
const MAX_FEED_AGE = BigInt(FEED_MAX_AGE_MS / 1000);
const STATUS = ["Ok", "FeedCallFailed", "WrongDecimals", "NonPositiveAnswer", "NoUpdateTime", "UpdateInFuture", "StaleFeed", "IncompleteRound", "AnswerTooLarge", "RoundIdOverflow", "ConstituentPaused", "RegistryCallFailed"];
const feedAbi = parseAbi(["function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)"]);
const usd8 = (value: bigint) => `$${formatUnits(value, 8)}`;
const iso = (seconds: bigint) => new Date(Number(seconds) * 1000).toISOString();

/** The app's JSON-RPC batches, answered by the forked Hardhat network instead of the public RPC. */
const forkFetch = (async (_url: unknown, init?: { body?: unknown }) => {
  const requests = JSON.parse(String(init?.body)) as { id: number; method: string; params: unknown[] }[];
  const answers = [];
  for (const request of requests) {
    try {
      answers.push({ jsonrpc: "2.0", id: request.id, result: await hre.network.provider.request({ method: request.method, params: request.params }) });
    } catch (error) {
      answers.push({ jsonrpc: "2.0", id: request.id, error: { code: -32000, message: error instanceof Error ? error.message : String(error) } });
    }
  }
  return new Response(JSON.stringify(answers), { status: 200, headers: { "Content-Type": "application/json" } });
}) as typeof fetch;

async function main() {
  if (hre.network.name !== "hardhat") throw new Error("This runs on a local fork only: npm run fork:feed-nav");
  if (hre.network.config.chainId !== BASE_MAINNET.chainId) throw new Error("Run it with HARDHAT_CHAIN_ID=8453 (npm run fork:feed-nav sets it).");
  await hre.network.provider.request({ method: "hardhat_reset", params: [{ forking: { jsonRpcUrl: FORK_RPC, blockNumber: Number(FORK_BLOCK) } }] });
  const publicClient = await hre.viem.getPublicClient();
  const forked = await publicClient.getBlock({ blockNumber: FORK_BLOCK });
  console.log(`forked Base mainnet at block ${FORK_BLOCK} (${iso(forked.timestamp)}), in memory only`);
  // Calls run on a local block two seconds after the fork block: the node knows no hardfork history
  // for the forked chain's own blocks.
  await hre.network.provider.request({ method: "evm_setNextBlockTimestamp", params: [Number(forked.timestamp + 2n)] });
  await hre.network.provider.request({ method: "evm_mine", params: [] });

  // 1. The app reads the feeds and prices the basket.
  const read = await readChainlinkPrices(forkFetch);
  const constituents = constituentsWithAddresses();
  const evaluation = await evaluateBasket({ constituents, quotes: feedQuotes(read, constituents), previous: null, now: read.blockTime, maxQuoteAgeMinutes: 10, maxFeedAgeMs: FEED_MAX_AGE_MS });
  if (!evaluation.publishable || !evaluation.basket || !evaluation.composition) throw new Error(`The app would not price the basket at this block: ${evaluation.blockers.join("; ")}`);
  const basket = evaluation.basket;
  const appMicros = BigInt(evaluation.composition.navPerShareMicros);
  console.log(`1. the app read the feeds at block ${read.blockNumber} (${read.blockTime}) and fixed $${formatUnits(STOCKS_PRODUCT.inceptionNavMicros, 6)} a share, equal weight: NAV $${formatUnits(appMicros, 6)}`);

  // 2. Deploy on the fork, in the basket's order.
  const stocks = basket.holdings.map(holding => COINBASE_STOCKS.find(stock => stock.symbol === holding.symbol)!);
  const nav = await hre.viem.deployContract("GrabitFeedNav", [
    stocks.map(stock => stock.feed as Address), basket.holdings.map(holding => holding.unitsWad), stocks.map(stock => stock.description), DESCRIPTION, MAX_FEED_AGE,
    // No registry here: B20 tokens do not run on a Hardhat fork; npm run fork:oracle-registry checks the registry.
    zeroAddress, [],
  ]);
  console.log(`2. deployed GrabitFeedNav on the fork at ${nav.address} ("${await nav.read.description()}", ${await nav.read.constituentCount()} feeds, max age ${await nav.read.maxFeedAge()} s)`);

  // 3. Compare.
  const head = await publicClient.getBlock();
  const [roundId, answer, startedAt, updatedAt, answeredInRound] = await nav.read.latestRoundData();
  const gas = await publicClient.estimateContractGas({ address: nav.address, abi: feedAbi, functionName: "latestRoundData" });
  const rows: Record<string, string>[] = [];
  let byFeeds = 0n;
  let roundSum = 0n;
  let oldest = 2n ** 256n - 1n;
  for (const [index, holding] of basket.holdings.entries()) {
    const stock = stocks[index];
    const [feedRound, feedAnswer, , feedUpdatedAt, feedAnsweredIn] = await publicClient.readContract({ address: stock.feed as Address, abi: feedAbi, functionName: "latestRoundData" });
    const appRead = read.prices.find(price => price.symbol === holding.symbol)!;
    if (BigInt(appRead.answer) !== feedAnswer || BigInt(appRead.roundId) !== feedRound) throw new Error(`${holding.symbol}: the app and the contract read different rounds`);
    const contractValue = (holding.unitsWad * feedAnswer) / WAD;
    const appValueMicros = (holding.unitsWad * BigInt(appRead.priceMicros)) / WAD;
    byFeeds += contractValue;
    roundSum += feedRound;
    if (feedUpdatedAt < oldest) oldest = feedUpdatedAt;
    rows.push({
      symbol: holding.symbol, feed: stock.feed, description: stock.description,
      roundId: feedRound.toString(), answeredInRound: feedAnsweredIn.toString(), answer: feedAnswer.toString(), priceMicros: appRead.priceMicros,
      updatedAt: iso(feedUpdatedAt), unitsWad: holding.unitsWad.toString(),
      contractValue8: contractValue.toString(), appValueMicros: appValueMicros.toString(), gap8: (contractValue - appValueMicros * 100n).toString(),
    });
  }
  const answerMap = new Map(basket.holdings.map((holding, index) => [holding.symbol, BigInt(rows[index].answer)]));
  const appAt8 = basketNavMicros(basket, answerMap);
  const gap = answer - appMicros * 100n;
  const exact = answer === appAt8 && answer === byFeeds && roundId === roundSum && updatedAt === oldest && startedAt === oldest && answeredInRound === roundId;
  console.log(`3. latestRoundData() at block ${head.number} (${iso(head.timestamp)}):`);
  console.log(`   answer ${answer} (${usd8(answer)}), roundId ${roundId} (sum of the feeds' round IDs), updatedAt ${iso(updatedAt)} (the oldest feed update), gas ${gas} (estimateGas, with the 21,000 base)`);
  console.log(`   the app's basketNavMicros over the same units and the 8-decimal answers: ${appAt8} -> ${answer === appAt8 ? "identical" : "DIFFERENT"}`);
  console.log(`   the app's published NAV: ${appMicros} micros = ${appMicros * 100n} at 8 decimals; the contract is ${gap} base units (${usd8(gap)}) higher,`);
  console.log("   because the app truncates each answer to micros before pricing and rounds each holding to a micro:");
  for (const row of rows) console.log(`     ${row.symbol.padEnd(7)} answer ${row.answer.padStart(12)}  units ${row.unitsWad.padStart(18)}  contract ${row.contractValue8.padStart(11)}  app ${row.appValueMicros.padStart(9)} micros  gap ${row.gap8}`);
  if (!exact) throw new Error("The contract's round does not match the app's arithmetic over the same reads.");
  if (rows.reduce((sum, row) => sum + BigInt(row.gap8), 0n) !== gap) throw new Error("The per-holding gaps do not add up to the total.");

  // 4. The status view once the oldest feed is past its maximum age.
  const staleAt = oldest + MAX_FEED_AGE + 1n;
  await hre.network.provider.request({ method: "evm_setNextBlockTimestamp", params: [Number(staleAt)] });
  await hre.network.provider.request({ method: "evm_mine", params: [] });
  const [, , staleStatus, staleIndex] = await nav.read.navStatus();
  console.log(`4. at ${iso(staleAt)}, one second past the oldest feed's limit: navStatus() says ${STATUS[staleStatus]} for ${basket.holdings[Number(staleIndex)].symbol}; latestRoundData() reverts`);
  let reverted = false;
  try { await nav.read.latestRoundData(); } catch { reverted = true; }
  if (staleStatus !== 6 || !reverted) throw new Error("The stale feed was not refused.");

  // 5. Record.
  const record = {
    ranAt: new Date().toISOString(),
    rpc: FORK_RPC,
    chainId: BASE_MAINNET.chainId,
    forkBlock: Number(FORK_BLOCK),
    forkBlockTime: iso(forked.timestamp),
    readAtLocalBlock: Number(head.number),
    readAtTime: iso(head.timestamp),
    contract: { description: DESCRIPTION, maxFeedAgeSeconds: Number(MAX_FEED_AGE), roundId: roundId.toString(), answer: answer.toString(), startedAt: iso(startedAt), updatedAt: iso(updatedAt), answeredInRound: answeredInRound.toString(), latestRoundDataGasEstimate: Number(gas) },
    app: { inceptionNavMicros: STOCKS_PRODUCT.inceptionNavMicros.toString(), navPerShareMicros: appMicros.toString(), basketNavAt8DecimalAnswers: appAt8.toString(), holdingsHash: evaluation.holdingsHash },
    exactMatchAt8Decimals: answer === appAt8,
    gapToPublishedNav8: gap.toString(),
    feeds: rows,
    staleCheck: { at: iso(staleAt), status: STATUS[staleStatus], symbol: basket.holdings[Number(staleIndex)].symbol, latestRoundDataReverted: reverted },
  };
  const out = join(__dirname, "../../fixtures/base-tokenized-stocks/feed-nav-fork-run.json");
  writeFileSync(out, `${JSON.stringify(record, null, 2)}\n`);
  console.log(`5. wrote ${out}`);
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
