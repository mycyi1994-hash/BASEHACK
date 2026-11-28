/**
 * GrabitFeedNav against Coinbase's real OracleRegistry on Base mainnet, without touching the chain.
 * It forks Base mainnet (8453) at a pinned block into Hardhat's in-process network and:
 *
 *   1. installs a stand-in for each MAG7 token that answers multiplier() with the live token's value
 *      at the fork block (B20 tokens do not run on a Hardhat fork; scripts/_b20-stub.ts), and checks
 *      that the registry's real code at 0x3f3E…5CaD, unchanged, then answers getOracleParams exactly
 *      as the live chain does at that block (multiplier and pause flag of every token);
 *   2. runs the app's publisher gate (oracleRegistryGate in lib/stocks/oracle-registry.ts) against
 *      the fork;
 *   3. deploys GrabitFeedNav with the app's $100 fixing at that block, the registry and the seven
 *      tokens, and compares latestRoundData() with the app's arithmetic;
 *   4. sets NVDAc's pause flag in the registry's own storage (`_paused`, slot 1 in the verified
 *      storage layout, fixtures/base-tokenized-stocks/oracle-registry-source.json), as its PAUSER_ROLE
 *      would with setOraclePaused, and checks that the registry, navStatus() (ConstituentPaused), the
 *      strict read (reverts) and the app's gate (blocker) all see it; then lifts it;
 *   5. writes the result to fixtures/base-tokenized-stocks/oracle-registry-fork-run.json.
 *
 * The block is the one the other fork runs use (FORK_BLOCK, default 63287574: 28 Nov 2026 06:38:10
 * UTC, every feed under 16 hours old). Reads of the live chain are eth_call only; no key is used and
 * nothing is broadcast.
 *
 * Run: npm run fork:oracle-registry
 */
import hre from "hardhat";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createPublicClient, encodeAbiParameters, getAddress, http, keccak256, numberToHex, parseAbi, type Address } from "viem";
import { base } from "viem/chains";
import { BASE_MAINNET } from "./_deployment";
import { providerFetch } from "./_mainnet";
import { liveMultipliers, stubB20Multipliers } from "./_b20-stub";
import { STOCKS_PRODUCT, basketNavMicros, constituentsWithAddresses, evaluateBasket } from "../../lib/stocks/basket";
import { FEED_MAX_AGE_MS, readChainlinkPrices } from "../../lib/stocks/chainlink-prices";
import { COINBASE_STOCKS } from "../../lib/stocks/constituents";
import { ORACLE_REGISTRY, oracleRegistryGate } from "../../lib/stocks/oracle-registry";
import { feedQuotes } from "../../lib/stocks/prices";

const FORK_RPC = process.env.FORK_RPC_URL || BASE_MAINNET.rpcUrl;
const FORK_BLOCK = BigInt(process.env.FORK_BLOCK || "63287574");
const MAX_FEED_AGE = BigInt(FEED_MAX_AGE_MS / 1000);
/** `_paused` (mapping(address => bool)) is slot 1 of OracleRegistry: AccessControl's `_roles` is slot 0. */
const PAUSED_SLOT = 1n;
const STATUS = ["Ok", "FeedCallFailed", "WrongDecimals", "NonPositiveAnswer", "NoUpdateTime", "UpdateInFuture", "StaleFeed", "IncompleteRound", "AnswerTooLarge", "RoundIdOverflow", "ConstituentPaused", "RegistryCallFailed"];
const registryAbi = parseAbi(["function getOracleParams(address token) view returns (uint256 multiplier, bool paused)", "function PAUSER_ROLE() view returns (bytes32)"]);
const iso = (seconds: bigint) => new Date(Number(seconds) * 1000).toISOString();
const pausedSlot = (token: Address) => keccak256(encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [token, PAUSED_SLOT]));

async function main() {
  if (hre.network.name !== "hardhat") throw new Error("This runs on a local fork only: npm run fork:oracle-registry");
  if (hre.network.config.chainId !== BASE_MAINNET.chainId) throw new Error("Run it with HARDHAT_CHAIN_ID=8453 (npm run fork:oracle-registry sets it).");
  const registry = getAddress(ORACLE_REGISTRY);
  const tokens = COINBASE_STOCKS.map(stock => getAddress(stock.token));

  // The live chain at the fork block: the registry's answers (it runs the B20 tokens) and its code.
  const live = createPublicClient({ chain: base, transport: http(FORK_RPC) });
  const liveParams = [];
  for (const [index, token] of tokens.entries()) {
    const [multiplier, paused] = await live.readContract({ address: registry, abi: registryAbi, functionName: "getOracleParams", args: [token], blockNumber: FORK_BLOCK });
    liveParams.push({ symbol: COINBASE_STOCKS[index].symbol, token, multiplierWad: multiplier.toString(), paused });
  }
  const liveCode = await live.getCode({ address: registry, blockNumber: FORK_BLOCK });

  await hre.network.provider.request({ method: "hardhat_reset", params: [{ forking: { jsonRpcUrl: FORK_RPC, blockNumber: Number(FORK_BLOCK) } }] });
  const publicClient = await hre.viem.getPublicClient();
  const forked = await publicClient.getBlock({ blockNumber: FORK_BLOCK });
  console.log(`forked Base mainnet at block ${FORK_BLOCK} (${iso(forked.timestamp)}), in memory only`);
  await hre.network.provider.request({ method: "evm_setNextBlockTimestamp", params: [Number(forked.timestamp + 2n)] });
  await hre.network.provider.request({ method: "evm_mine", params: [] });

  // 1. Stand-ins for the tokens; the registry itself is Base's.
  const multipliers = await liveMultipliers(FORK_RPC, FORK_BLOCK, tokens);
  await stubB20Multipliers(hre.network.provider, multipliers);
  const forkCode = await publicClient.getCode({ address: registry });
  if (!forkCode || forkCode !== liveCode) throw new Error("The registry's code on the fork differs from Base's.");
  const forkParams = [];
  for (const [index, token] of tokens.entries()) {
    const [multiplier, paused] = await publicClient.readContract({ address: registry, abi: registryAbi, functionName: "getOracleParams", args: [token] });
    const expected = liveParams[index];
    if (multiplier.toString() !== expected.multiplierWad || paused !== expected.paused) throw new Error(`${expected.symbol}: the fork's registry answers (${multiplier}, ${paused}); Base answered (${expected.multiplierWad}, ${expected.paused})`);
    if (multipliers.get(token) !== multiplier) throw new Error(`${expected.symbol}: the registry's multiplier is not the token's multiplier()`);
    forkParams.push({ symbol: expected.symbol, multiplierWad: multiplier.toString(), paused });
  }
  console.log(`1. the registry's real code answers getOracleParams on the fork as Base does at block ${FORK_BLOCK}: ${forkParams.map(entry => `${entry.symbol} ${Number(entry.multiplierWad) / 1e18}${entry.paused ? " PAUSED" : ""}`).join(", ")}`);

  // 2. The app's publisher gate against the fork.
  const fetcher = providerFetch(hre.network.provider);
  const head = await publicClient.getBlockNumber();
  const gateOpen = await oracleRegistryGate(Number(head), fetcher);
  if (gateOpen.blockers.length) throw new Error(`The app's gate blocks: ${gateOpen.blockers.join("; ")}`);
  console.log(`2. the app's oracle registry gate at block ${head}: no blocker`);

  // 3. GrabitFeedNav with the registry.
  const read = await readChainlinkPrices(fetcher);
  const constituents = constituentsWithAddresses();
  const evaluation = await evaluateBasket({ constituents, quotes: feedQuotes(read, constituents), previous: null, now: read.blockTime, maxQuoteAgeMinutes: 10, maxFeedAgeMs: FEED_MAX_AGE_MS });
  if (!evaluation.publishable || !evaluation.basket) throw new Error(`The app would not price the basket at this block: ${evaluation.blockers.join("; ")}`);
  const basket = evaluation.basket;
  const stocks = basket.holdings.map(holding => COINBASE_STOCKS.find(stock => stock.symbol === holding.symbol)!);
  const nav = await hre.viem.deployContract("GrabitFeedNav", [
    stocks.map(stock => stock.feed as Address), basket.holdings.map(holding => holding.unitsWad), stocks.map(stock => stock.description), "Grabit MAG7 / USD", MAX_FEED_AGE,
    registry, stocks.map(stock => getAddress(stock.token)),
  ]);
  const [, answer] = await nav.read.latestRoundData();
  const answers = new Map(read.prices.map(price => [price.symbol, BigInt(price.answer)]));
  const app = basketNavMicros(basket, answers);
  if (answer !== app) throw new Error(`GrabitFeedNav answers ${answer}; the app's arithmetic gives ${app}`);
  const feedAbi = parseAbi(["function latestRoundData() view returns (uint80, int256, uint256, uint256, uint80)"]);
  const gas = await publicClient.estimateContractGas({ address: nav.address, abi: feedAbi, functionName: "latestRoundData" });
  console.log(`3. GrabitFeedNav with the registry at ${nav.address}: latestRoundData() ${answer}, identical to the app's basketNavMicros; gas ${gas} (estimateGas, with the 21,000 base)`);

  // 4. Pause NVDAc in the registry's own storage, as setOraclePaused would.
  const nvda = stocks.findIndex(stock => stock.symbol === "NVDAc");
  const slot = pausedSlot(getAddress(stocks[nvda].token));
  const before = await publicClient.getStorageAt({ address: registry, slot });
  await hre.network.provider.request({ method: "hardhat_setStorageAt", params: [registry, slot, numberToHex(1n, { size: 32 })] });
  await hre.network.provider.request({ method: "evm_mine", params: [] });
  const [, pausedFlag] = await publicClient.readContract({ address: registry, abi: registryAbi, functionName: "getOracleParams", args: [getAddress(stocks[nvda].token)] });
  const status = await nav.read.navStatus();
  let strict = "did not revert";
  try { await nav.read.latestRoundData(); } catch (error) { strict = (error as Error).message.match(/ConstituentPaused\([^)]*\)|ConstituentPaused/)?.[0] ?? (error as Error).message.split("\n")[0]; }
  const gatePaused = await oracleRegistryGate(Number(await publicClient.getBlockNumber()), fetcher);
  if (!pausedFlag || STATUS[status[2]] !== "ConstituentPaused" || status[3] !== BigInt(nvda) || !strict.startsWith("ConstituentPaused") || !/NVDAc is paused/.test(gatePaused.blockers.join(" "))) {
    throw new Error(`The pause was not seen: registry ${pausedFlag}, navStatus ${STATUS[status[2]]} index ${status[3]}, strict ${strict}, gate ${gatePaused.blockers.join("; ")}`);
  }
  console.log(`4. NVDAc paused in the registry (slot ${slot}, was ${before}): getOracleParams paused=${pausedFlag}; navStatus ${STATUS[status[2]]} at index ${status[3]}; latestRoundData() reverts ${strict}; the app's gate: ${gatePaused.blockers[0]}`);
  await hre.network.provider.request({ method: "hardhat_setStorageAt", params: [registry, slot, numberToHex(0n, { size: 32 })] });
  await hre.network.provider.request({ method: "evm_mine", params: [] });
  const after = await nav.read.navStatus();
  if (STATUS[after[2]] !== "Ok") throw new Error(`After lifting the pause navStatus is ${STATUS[after[2]]}`);
  console.log("   lifted: navStatus Ok again");

  const pauserRole = await publicClient.readContract({ address: registry, abi: registryAbi, functionName: "PAUSER_ROLE" });
  const out = {
    ranAt: new Date().toISOString(),
    command: "npm run fork:oracle-registry (onchain/)",
    rpc: FORK_RPC,
    forkBlock: Number(FORK_BLOCK),
    forkBlockTime: iso(forked.timestamp),
    registry,
    registryCodeMatchesBase: true,
    pauserRole,
    pausedStorageSlotIndex: Number(PAUSED_SLOT),
    tokenStandIns: "Each MAG7 token's code replaced on the fork by a stand-in answering multiplier() with the live token's value at the fork block (onchain/scripts/_b20-stub.ts); B20 precompiles do not run on a Hardhat fork.",
    liveGetOracleParams: liveParams.map(entry => ({ ...entry, paused: entry.paused })),
    forkGetOracleParams: forkParams,
    appGateUnpaused: gateOpen.blockers,
    feedNav: { address: nav.address, answer: answer.toString(), appBasketNavAt8Decimals: app.toString(), identical: true, latestRoundDataGas: gas.toString(), units: basket.holdings.map(holding => ({ symbol: holding.symbol, unitsWad: holding.unitsWad.toString() })) },
    pausedNvda: {
      slot, before, registryPaused: pausedFlag,
      navStatus: { status: STATUS[status[2]], index: Number(status[3]) },
      latestRoundData: `reverts ${strict}`,
      appGate: gatePaused.blockers,
    },
    afterLift: STATUS[after[2]],
    note: "Only eth_call reads of the public RPC and an in-memory fork; nothing was sent.",
  };
  const path = join(__dirname, "../../fixtures/base-tokenized-stocks/oracle-registry-fork-run.json");
  writeFileSync(path, `${JSON.stringify(out, null, 2)}\n`);
  console.log(`5. wrote ${path}`);
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
