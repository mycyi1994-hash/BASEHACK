/**
 * GrabitIndicativeNav against the real Aerodrome Slipstream pools and Coinbase NAV feeds on Base
 * mainnet, without touching the chain. It forks Base mainnet (8453) into Hardhat's in-process network
 * at two pinned blocks and, at each:
 *
 *   1. pre-flights the seven pinned pools' observation rings (scripts/_indicative.ts): cardinality,
 *      the oldest observation, whether `observe([1800, 0])` answers;
 *   2. fixes the MAG7 basket with the app's own evaluateBasket from the feeds at that block and
 *      deploys GrabitFeedNav (those units), GrabitSessionGuard around it and GrabitIndicativeNav with
 *      the pinned pools, the Slipstream factory, a 30-minute window, 100 ticks and a 15% band;
 *   3. reads `indicativeStatus()`, each `poolStatus(i)`, `latestRoundData()` and
 *      `sessionAwareValue()`, before any stand-in is installed: no B20 token code runs;
 *   4. computes the same in the app: `readPoolTwaps` and the DEX-vs-NAV gauge (`dexNavGauge`, the
 *      existing pool-price comparison) over the same block, and compares to the last unit;
 *   5. writes fixtures/base-tokenized-stocks/indicative-fork-run.json.
 *
 * The blocks (FORK_BLOCKS overrides, comma-separated):
 *   63438124  Sat 28 Nov 2026 15:00:00 UTC, 10:00 New York: the weekend, the feeds frozen since Friday
 *   63015124  Fri 27 Nov 2026 15:30:00 UTC, 10:30 New York: in session, where the official NAV applies
 *
 * For step 4 only, the app's pool reader asks each c-token for `decimals()`, which Hardhat cannot run
 * (B20 tokens are precompiles); a stand-in answering 8 is installed after the contract has been read.
 * No key is used and nothing is broadcast.
 *
 * Run: npm run fork:indicative
 */
import hre from "hardhat";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { concatHex, formatUnits, getAddress, numberToHex, zeroAddress, type Address, type PublicClient } from "viem";
import { BASE_MAINNET } from "./_deployment";
import { providerFetch } from "./_mainnet";
import { indicativeArguments, indicativePreflight } from "./_indicative";
import { constituentsWithAddresses, evaluateBasket } from "../../lib/stocks/basket";
import { FEED_MAX_AGE_MS, readChainlinkPrices } from "../../lib/stocks/chainlink-prices";
import { COINBASE_STOCKS, CTOKEN_DECIMALS } from "../../lib/stocks/constituents";
import { dexNavGauge } from "../../lib/stocks/dex-nav-gauge";
import { INDICATIVE, INDICATIVE_STATUS, readPoolTwaps } from "../../lib/stocks/indicative";
import { readPoolPrices } from "../../lib/stocks/pool-prices";
import { feedQuotes } from "../../lib/stocks/prices";

const FORK_RPC = process.env.FORK_RPC_URL || BASE_MAINNET.rpcUrl;
const FORK_BLOCKS = (process.env.FORK_BLOCKS || "63438124,63015124").split(",").map(value => BigInt(value.trim()));
const DESCRIPTION = "Grabit MAG7 / USD";
const MAX_FEED_AGE = BigInt(FEED_MAX_AGE_MS / 1000);
const SOURCES = ["OfficialNav", "IndicativeTwap"];
const iso = (seconds: bigint | number) => new Date(Number(seconds) * 1000).toISOString();
const usd8 = (value: bigint) => `$${formatUnits(value, 8)}`;

/** Runtime code that answers every call with one word, `value`: a stand-in for a B20 token's decimals(). */
const constantCode = (value: number) => concatHex(["0x7f", numberToHex(value, { size: 32 }), "0x60005260206000f3"]);

async function runAt(forkBlock: bigint) {
  await hre.network.provider.request({ method: "hardhat_reset", params: [{ forking: { jsonRpcUrl: FORK_RPC, blockNumber: Number(forkBlock) } }] });
  const publicClient = await hre.viem.getPublicClient();
  const forked = await publicClient.getBlock({ blockNumber: forkBlock });
  // Calls run on a local block two seconds after the fork block: the node knows no hardfork history
  // for the forked chain's own blocks.
  await hre.network.provider.request({ method: "evm_setNextBlockTimestamp", params: [Number(forked.timestamp + 2n)] });
  await hre.network.provider.request({ method: "evm_mine", params: [] });
  const fetcher = providerFetch(hre.network.provider);
  console.log(`\nblock ${forkBlock} (${iso(forked.timestamp)})`);

  // 1. The pools' observation rings.
  const preflight = await indicativePreflight(publicClient as unknown as PublicClient);
  for (const line of preflight.lines) console.log(`  pre-flight  ${line}`);
  if (!preflight.ok) throw new Error("A pool does not cover the window at this block.");

  // 2. The basket, the official NAV, the guard and the indicative contract.
  const feeds = await readChainlinkPrices(fetcher);
  const constituents = constituentsWithAddresses();
  const evaluation = await evaluateBasket({ constituents, quotes: feedQuotes(feeds, constituents), previous: null, now: feeds.blockTime, maxQuoteAgeMinutes: 10, maxFeedAgeMs: FEED_MAX_AGE_MS });
  if (!evaluation.publishable || !evaluation.basket) throw new Error(`The app would not fix the basket at this block: ${evaluation.blockers.join("; ")}`);
  const basket = evaluation.basket;
  const stocks = basket.holdings.map(holding => COINBASE_STOCKS.find(stock => stock.symbol === holding.symbol)!);
  // No registry: Coinbase's OracleRegistry calls each B20 token, which a Hardhat fork cannot run (npm run fork:oracle-registry).
  // Hardhat stamps each new block from the wall clock; the pools' TWAP runs to "now", so every block
  // here gets a fixed time (3, 4 and 5 seconds after the fork block) and a rerun reads the same numbers.
  const nextBlockAt = (secondsAfterFork: bigint) => hre.network.provider.request({ method: "evm_setNextBlockTimestamp", params: [Number(forked.timestamp + secondsAfterFork)] });
  await nextBlockAt(3n);
  const nav = await hre.viem.deployContract("GrabitFeedNav", [stocks.map(stock => stock.feed as Address), basket.holdings.map(holding => holding.unitsWad), stocks.map(stock => stock.description), DESCRIPTION, MAX_FEED_AGE, zeroAddress, []]);
  await nextBlockAt(4n);
  const guard = await hre.viem.deployContract("GrabitSessionGuard", [nav.address, 0]);
  const args = indicativeArguments(nav.address, guard.address, basket.holdings.map(holding => holding.symbol));
  await nextBlockAt(5n);
  const indicative = await hre.viem.deployContract("GrabitIndicativeNav", args as never);
  const deployGas = (await publicClient.getTransactionReceipt({ hash: (await publicClient.getBlock({ includeTransactions: true })).transactions[0].hash })).gasUsed;

  // 3. The contract's own reads, with the B20 tokens untouched.
  const head = await publicClient.getBlock();
  const [value, frozenNav, deviationBps, status, failing] = await indicative.read.indicativeStatus();
  const poolRows = [];
  for (const [index, holding] of basket.holdings.entries()) {
    const [poolStatus, twapTick, spotTick, price] = await indicative.read.poolStatus([BigInt(index)]);
    const [pool, stableIsToken0] = await indicative.read.constituent([BigInt(index)]);
    const feed = feeds.prices.find(entry => entry.symbol === holding.symbol)!;
    poolRows.push({ symbol: holding.symbol, pool: getAddress(pool), stableIsToken0, status: INDICATIVE_STATUS[poolStatus], twapTick, spotTick, twapPrice8: price.toString(), unitsWad: holding.unitsWad.toString(), feedAnswer8: feed.answer, feedUpdatedAt: feed.updatedAt });
  }
  const [state, nextOpen] = await guard.read.sessionStatus();
  const [awareValue, source, awareUpdatedAt, officialStatus, awareIndicative] = await indicative.read.sessionAwareStatus();
  const round = status === 0 ? await indicative.read.latestRoundData() : null;
  const description = await indicative.read.description();
  const gas = status === 0 ? {
    indicativeStatus: Number(await publicClient.estimateContractGas({ address: indicative.address, abi: indicative.abi, functionName: "indicativeStatus" })),
    sessionAwareValue: Number(await publicClient.estimateContractGas({ address: indicative.address, abi: indicative.abi, functionName: "sessionAwareValue" })),
  } : null;
  const [officialNav, , officialNavStatus] = await nav.read.navStatus();

  // 4. The app, over the same block. Its pool reader asks the c-tokens for decimals(): a stand-in answers 8.
  for (const stock of COINBASE_STOCKS) await hre.network.provider.request({ method: "hardhat_setCode", params: [stock.token, constantCode(CTOKEN_DECIMALS)] });
  const twaps = await readPoolTwaps(fetcher);
  const pools = await readPoolPrices(fetcher);
  const units = { fixedAt: feeds.blockTime, holdings: basket.holdings.map(holding => ({ symbol: holding.symbol, address: holding.address, unitsWad: holding.unitsWad })) };
  // The app shows the indicative value only while closed; computed here at both blocks for the comparison.
  const closedGauge = dexNavGauge(feeds, pools, units, "2026-11-28T15:00:00Z", { twaps });
  const gauge = dexNavGauge(feeds, pools, units, Number(head.timestamp) * 1000, { twaps });
  const mirror = closedGauge.indicative;
  if (!mirror || mirror.state !== "indicative") throw new Error(`The app gives no indicative value: ${mirror?.state === "unavailable" ? mirror.reason : "none"}`);
  const spotBasket = closedGauge.basket.state === "unavailable" ? null : closedGauge.basket;
  if (!spotBasket) throw new Error("The app's gauge has no basket.");
  const identical = status === 0 && mirror.value8 === value.toString() && mirror.frozenNav8 === frozenNav.toString()
    && poolRows.every((row, index) => mirror.rows[index].symbol === row.symbol && mirror.rows[index].twapTick === row.twapTick && mirror.rows[index].spotTick === row.spotTick && mirror.rows[index].twapPrice8 === row.twapPrice8);
  const open = state === 0;
  const sourceRight = open ? source === 0 && awareValue === officialNav && officialStatus === 0 && gauge.indicative === null : source === 1 && awareValue === value && awareIndicative === 0 && gauge.indicative !== null;

  console.log(`  feeds read at block ${feeds.blockNumber}; MAG7 fixed at $100, equal weight; GrabitIndicativeNav deployed (${deployGas} gas): "${description}"`);
  for (const row of poolRows) {
    const feed = feeds.prices.find(price => price.symbol === row.symbol)!;
    const spot = pools.prices.find(price => price.symbol === row.symbol)!;
    console.log(`    ${row.symbol.padEnd(7)} TWAP tick ${String(row.twapTick).padStart(7)} spot ${String(row.spotTick).padStart(7)}  TWAP ${usd8(BigInt(row.twapPrice8)).padStart(15)}  spot $${formatUnits(BigInt(spot.priceMicros), 6).padStart(11)}  frozen feed ${usd8(BigInt(feed.answer)).padStart(15)} (${feed.updatedAt})`);
  }
  console.log(`  indicativeStatus(): ${INDICATIVE_STATUS[status]}${status === 0 ? "" : ` at ${failing}`}; indicative ${value} (${usd8(value)}), frozen NAV ${frozenNav} (${usd8(frozenNav)}), ${deviationBps} bps`);
  console.log(`  the app: indicative ${mirror.value8}, frozen NAV ${mirror.frozenNav8}, ${mirror.gapBps} bps -> ${identical ? "identical" : "DIFFERENT"}`);
  console.log(`  the app's existing gauge, the same units at the pools' spot prices: $${formatUnits(BigInt(spotBasket.dexMicros), 6)} (${spotBasket.gapBps} bps from the feeds); the TWAP value is $${formatUnits(BigInt(mirror.valueMicros), 6)}`);
  console.log(`  guard: ${["Open", "Weekend", "Holiday", "BeforeOpen", "AfterClose", "CalendarExpired", "EarlyClose"][state]}${nextOpen ? `, next open ${iso(nextOpen)}` : ""}; sessionAwareValue() -> ${awareValue} from ${SOURCES[source]}, updatedAt ${iso(awareUpdatedAt)} -> ${sourceRight ? "as expected" : "WRONG"}`);
  if (gas) console.log(`  gas (estimateGas, with the 21,000 base): indicativeStatus ${gas.indicativeStatus}, sessionAwareValue ${gas.sessionAwareValue}`);
  if (!identical || !sourceRight) throw new Error(`The contract and the app disagree at block ${forkBlock}.`);

  return {
    forkBlock: Number(forkBlock), forkBlockTime: iso(forked.timestamp), readAtLocalBlock: Number(head.number), readAtTime: iso(head.timestamp),
    preflight: preflight.pools.map(check => ({ symbol: check.symbol, pool: check.pool, observationCardinality: check.observationCardinality, observationCardinalityNext: check.observationCardinalityNext, oldestObservationAt: check.oldestObservationAt, coversWindow: check.coversWindow, note: check.plan.note })),
    contract: {
      description, deployGas: Number(deployGas), constructorArgs: args.map(value => (Array.isArray(value) ? value.map(String) : String(value))),
      indicativeStatus: { status: INDICATIVE_STATUS[status], value: value.toString(), frozenNav: frozenNav.toString(), deviationBps: Number(deviationBps) },
      latestRoundData: round ? { roundId: round[0].toString(), answer: round[1].toString(), startedAt: iso(round[2]), updatedAt: iso(round[3]) } : null,
      pools: poolRows,
      guard: { state, nextOpen: nextOpen ? iso(nextOpen) : null },
      sessionAwareValue: { value: awareValue.toString(), source: SOURCES[source], updatedAt: iso(awareUpdatedAt) },
      officialNav: { status: officialNavStatus, nav: officialNav.toString() },
      gasEstimate: gas,
    },
    app: {
      indicative: { value8: mirror.value8, frozenNav8: mirror.frozenNav8, gapBps: mirror.gapBps, windowSeconds: mirror.windowSeconds, twapsReadAtBlock: twaps.blockNumber },
      spotGauge: { state: gauge.state, basketAtSpotMicros: spotBasket.dexMicros, basketAtFeedsMicros: spotBasket.navMicros, gapBps: spotBasket.gapBps, rows: closedGauge.rows.map(row => ({ symbol: row.symbol, feedMicros: row.navMicros, spotMicros: row.poolMicros, gapBps: row.gapBps, feedUpdatedAt: row.feedUpdatedAt })) },
      shownByTheGaugeAtThisTime: gauge.indicative !== null,
    },
    identical, sessionSourceAsExpected: sourceRight,
  };
}

async function main() {
  if (hre.network.name !== "hardhat") throw new Error("This runs on a local fork only: npm run fork:indicative");
  if (hre.network.config.chainId !== BASE_MAINNET.chainId) throw new Error("Run it with HARDHAT_CHAIN_ID=8453 (npm run fork:indicative sets it).");
  console.log("GrabitIndicativeNav over the pinned Aerodrome Slipstream pools on forks of Base mainnet, in memory only");
  const runs = [];
  for (const block of FORK_BLOCKS) runs.push(await runAt(block));
  const record = {
    ranAt: new Date().toISOString(), rpc: FORK_RPC, chainId: BASE_MAINNET.chainId,
    windowSeconds: INDICATIVE.windowSeconds, maxTickDeviation: INDICATIVE.maxTickDeviation, maxNavDeviationBps: INDICATIVE.maxNavDeviationBps,
    note: "Indicative only: the basket's units at each pool's 30-minute average price, USDC counted as $1. Not a NAV; nothing settles on it. The contract was read before any stand-in was installed; the stand-ins (decimals() = 8 at each c-token address) serve only the app's pool reader.",
    runs,
  };
  const out = join(__dirname, "../../fixtures/base-tokenized-stocks/indicative-fork-run.json");
  writeFileSync(out, `${JSON.stringify(record, null, 2)}\n`);
  console.log(`\nwrote ${out}`);
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
