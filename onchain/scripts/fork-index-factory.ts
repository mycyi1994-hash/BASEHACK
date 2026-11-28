/**
 * GrabitIndexFactory against the real Coinbase NAV feeds on Base mainnet, without touching the chain.
 * It forks Base mainnet (8453) at a pinned block into Hardhat's in-process network and:
 *
 *   1. deploys the factory with the app's 13-feed universe (lib/stocks/index-universe.ts) as its
 *      allowlist, each feed checked for 8 decimals and its pinned description;
 *   2. reads the universe's feeds with the app's own reader (readUniversePrices, through a fetch that
 *      answers from the fork) and previews two indexes with the app's builder (previewIndex);
 *   3. creates the two indexes on the fork, from a local test account, and compares the units and
 *      launch NAV the factory fixed with the app's preview, to the last unit;
 *   4. reads each index's latestRoundData() and navStatus() back, and measures createIndex's gas;
 *   5. writes the run to fixtures/base-tokenized-stocks/index-factory-fork-run.json.
 *
 * The block is pinned (FORK_BLOCK, default 63287574: 28 Nov 2026 06:38:10 UTC, as fork:feed-nav) so
 * Hardhat caches what it fetches and a rerun sends almost nothing to the public RPC, which allows 25
 * calls a second. At that block every feed holds its last answer of 27 Nov, under 16 hours old. No key
 * is used and nothing is broadcast.
 *
 * Run: npm run fork:index-factory
 */
import hre from "hardhat";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { formatUnits, parseEventLogs, type Address } from "viem";
import { BASE_MAINNET } from "./_deployment";
import { INDEX_UNIVERSE, universeBySymbol } from "../../lib/stocks/index-universe";
import { FACTORY_ABI, INDEX_LAUNCH_NAV, NAV_STATUS_TEXT, previewIndex, readUniversePrices, type IndexSelection } from "../../lib/stocks/index-builder";

const FORK_RPC = process.env.FORK_RPC_URL || BASE_MAINNET.rpcUrl;
const FORK_BLOCK = BigInt(process.env.FORK_BLOCK || "63287574");
const iso = (seconds: bigint) => new Date(Number(seconds) * 1000).toISOString();
const usd8 = (value: bigint) => `$${formatUnits(value, 8)}`;

const INDEXES: { name: string; symbol: string; selection: IndexSelection }[] = [
  { name: "AI chips and cloud", symbol: "AICLOUD", selection: [{ symbol: "NVDAc", weightBps: 5_000 }, { symbol: "MSFTc", weightBps: 2_000 }, { symbol: "GOOGLc", weightBps: 1_500 }, { symbol: "METAc", weightBps: 1_500 }] },
  // COINc is not in the universe (its token is not in the Coinbase API's list), so crypto equities are MSTRc and CRCLc.
  { name: "Crypto equities", symbol: "CRYPTOEQ", selection: [{ symbol: "MSTRc", weightBps: 5_000 }, { symbol: "CRCLc", weightBps: 5_000 }] },
];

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
  if (hre.network.name !== "hardhat") throw new Error("This runs on a local fork only: npm run fork:index-factory");
  if (hre.network.config.chainId !== BASE_MAINNET.chainId) throw new Error("Run it with HARDHAT_CHAIN_ID=8453 (npm run fork:index-factory sets it).");
  await hre.network.provider.request({ method: "hardhat_reset", params: [{ forking: { jsonRpcUrl: FORK_RPC, blockNumber: Number(FORK_BLOCK) } }] });
  const publicClient = await hre.viem.getPublicClient();
  const [creator] = await hre.viem.getWalletClients();
  const forked = await publicClient.getBlock({ blockNumber: FORK_BLOCK });
  console.log(`forked Base mainnet at block ${FORK_BLOCK} (${iso(forked.timestamp)}), in memory only`);
  await hre.network.provider.request({ method: "evm_setNextBlockTimestamp", params: [Number(forked.timestamp + 2n)] });
  await hre.network.provider.request({ method: "evm_mine", params: [] });

  // 1. The factory, with the real allowlist.
  const { contract: factory, deploymentTransaction } = await hre.viem.sendDeploymentTransaction("GrabitIndexFactory", [INDEX_UNIVERSE.map(stock => stock.feed as Address), INDEX_UNIVERSE.map(stock => stock.description)]);
  const deployReceipt = await publicClient.waitForTransactionReceipt({ hash: deploymentTransaction.hash });
  console.log(`1. deployed GrabitIndexFactory on the fork at ${factory.address}, ${(await factory.read.allowedFeeds()).length} feeds allowed, deployment gas ${deployReceipt.gasUsed}`);

  const runs = [];
  for (const spec of INDEXES) {
    // 2. The app's preview, from the feeds at the block the creation runs in.
    const read = await readUniversePrices(forkFetch);
    const preview = previewIndex(spec.selection, read);
    if (preview.stale.length) throw new Error(`${spec.name}: feeds past 24 h 15 min at this block: ${preview.stale.join(", ")}`);
    const feeds = spec.selection.map(entry => universeBySymbol(entry.symbol)!.feed as Address);
    const weights = spec.selection.map(entry => entry.weightBps);
    const gasEstimate = await factory.estimateGas.createIndex([spec.name, spec.symbol, feeds, weights], { account: creator.account });
    // 3. Create it. The next block is one second later, within the same feed rounds.
    const hash = await factory.write.createIndex([spec.name, spec.symbol, feeds, weights], { account: creator.account });
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    const [event] = parseEventLogs({ abi: FACTORY_ABI, logs: receipt.logs, eventName: "IndexCreated" });
    const units = event.args.unitsWad as readonly bigint[];
    const unitsMatch = units.every((unitsWad, index) => unitsWad === preview.holdings[index].unitsWad);
    const launchMatch = event.args.launchNav === preview.nav;
    console.log(`2-3. "${spec.name}": the app previewed ${usd8(preview.nav)} at block ${read.blockNumber}; the factory created ${event.args.index} at block ${receipt.blockNumber} with launch NAV ${usd8(event.args.launchNav as bigint)} (${(event.args.launchNav as bigint) - INDEX_LAUNCH_NAV} base units from $100), units ${unitsMatch ? "identical to" : "DIFFERENT from"} the app's, gas ${receipt.gasUsed}`);
    if (!unitsMatch || !launchMatch) throw new Error(`${spec.name}: the factory's fixing differs from the app's preview.`);

    // 4. Read it back.
    const index = await hre.viem.getContractAt("GrabitFeedNav", event.args.index as Address);
    const [roundId, answer, startedAt, updatedAt, answeredInRound] = await index.read.latestRoundData();
    const [nav, oldest, status] = await index.read.navStatus();
    const readGas = await publicClient.estimateContractGas({ address: index.address, abi: index.abi, functionName: "latestRoundData" });
    console.log(`4. latestRoundData(): answer ${answer} (${usd8(answer)}), roundId ${roundId}, updatedAt ${iso(updatedAt)}; navStatus() ${NAV_STATUS_TEXT[status]}; read gas ${readGas}`);
    if (answer !== event.args.launchNav || nav !== answer) throw new Error(`${spec.name}: the NAV read back differs from the launch NAV.`);
    runs.push({
      name: spec.name, symbol: spec.symbol, description: await index.read.description(), index: event.args.index, creator: creator.account.address,
      block: Number(receipt.blockNumber), blockTime: iso((await publicClient.getBlock({ blockNumber: receipt.blockNumber })).timestamp),
      createIndexGasUsed: Number(receipt.gasUsed), createIndexGasEstimate: Number(gasEstimate),
      launchNav: (event.args.launchNav as bigint).toString(), launchNavMinus100: ((event.args.launchNav as bigint) - INDEX_LAUNCH_NAV).toString(),
      appPreviewNav: preview.nav.toString(), unitsMatchApp: unitsMatch,
      latestRoundData: { roundId: roundId.toString(), answer: answer.toString(), startedAt: iso(startedAt), updatedAt: iso(updatedAt), answeredInRound: answeredInRound.toString(), gasEstimate: Number(readGas) },
      navStatus: { nav: nav.toString(), oldestUpdatedAt: iso(oldest), status: NAV_STATUS_TEXT[status] },
      constituents: preview.holdings.map((holding, position) => ({
        symbol: holding.symbol, feed: holding.feed, weightBps: holding.weightBps, answer: holding.answer.toString(), priceMicros: holding.priceMicros.toString(),
        updatedAt: holding.updatedAt, unitsWad: units[position].toString(), value8: holding.value.toString(),
      })),
    });
  }

  // 5. Record.
  const record = {
    ranAt: new Date().toISOString(),
    rpc: FORK_RPC,
    chainId: BASE_MAINNET.chainId,
    forkBlock: Number(FORK_BLOCK),
    forkBlockTime: iso(forked.timestamp),
    factory: { address: factory.address, allowedFeeds: INDEX_UNIVERSE.map(stock => ({ symbol: stock.symbol, feed: stock.feed, description: stock.description })), deploymentGasUsed: Number(deployReceipt.gasUsed), indexCount: Number(await factory.read.indexCount()) },
    indexes: runs,
  };
  const out = join(__dirname, "../../fixtures/base-tokenized-stocks/index-factory-fork-run.json");
  writeFileSync(out, `${JSON.stringify(record, null, 2)}\n`);
  console.log(`5. wrote ${out}`);
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
