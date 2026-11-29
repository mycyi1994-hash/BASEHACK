/**
 * The whole Base Sepolia stack in one command, resumable (scripts/_stack.ts has the order and the
 * step rules). Rehearse it first: `npm run rehearse`.
 *
 * Keys come from onchain/.env only and are never printed:
 *   ADMIN_PRIVATE_KEY     the deployer and every contract's administrator (cold; this run only)
 *   RELAYER_ADDRESS       the registry's publisher (or RELAYER_PRIVATE_KEY, whose address is used)
 *   KEEPER_ADDRESS        recorded for the app's pins; no role on any contract (optional)
 *   FAUCET_ADDRESS        recorded for the app's pins; no role on any contract (optional)
 *   ETHERSCAN_API_KEY     optional: verify every contract on Basescan at the end
 *
 * Pre-flight, before anything is sent: chain id 84532; the keys distinct; an existing record from
 * the same administrator and relayer; Uniswap's v4 PoolManager on Base Sepolia has code that matches
 * v4-core 1.0.2 (refused otherwise); Multicall3, the CREATE2 proxy and the L1 gas oracle are there;
 * the deployer holds enough test ETH for what is left (L2 gas from the last rehearsal's
 * measurements at today's fee, plus the L1 data fee upper bound, plus 50%); then a typed
 * confirmation (or --yes).
 *
 * The pools are seeded at the NAV, so their steps need a MAG7 NAV record under 30 minutes old. The
 * relayer Worker publishes one every five minutes in the US session once the app and the relayer run
 * against the new registry; until then the run stops there (exit code 2) and a rerun resumes. Flags:
 *   --wait-for-record[=minutes]   poll for the relayer's record instead (default 30 minutes)
 *   --publish-first-record        publish one record now from RELAYER_PRIVATE_KEY, priced by the app's
 *                                 own code from the live Base feeds (in session only)
 *   --no-verify                   skip Basescan verification even with ETHERSCAN_API_KEY
 *   --fresh                       start a new stack: the existing record is moved to
 *                                 deployments/archive/base-sepolia-<timestamp>.json (kept, never
 *                                 deleted) and every contract is deployed again from this commit
 *   --resume-mixed                resume a record although contracts/ has changed since the commit
 *                                 it was started on (refused otherwise: the stack would be built
 *                                 from two versions of the sources; --fresh is the usual answer)
 *
 * It writes deployments/base-sepolia.json after every transaction, regenerates
 * lib/deployment-generated.ts (the app's pins), sets the keeper's addresses in
 * relayer/wrangler.keeper.jsonc, writes the Basescan upload files (verify:export), and prints the
 * Worker settings left to make. Deploying needs the user's approval (AGENTS.md).
 *
 * Run: npm run deploy:sepolia [-- --yes] [-- --publish-first-record]
 */
import hre from "hardhat";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { formatEther, type Address, type PublicClient, type WalletClient } from "viem";
import { RAILS, type Deployment } from "./_deployment";
import {
  BASE_SEPOLIA_POOL_MANAGER, MULTICALL3, NAV_MAX_AGE_SECONDS, POOL_MANAGER_SOURCE, PausedError, PRODUCT_ID, Runner, navAge, newRecord, plannedTransactions, remaining, runSepoliaStack, type StackOptions,
} from "./_stack";
import { CREATE2_PROXY, isPoolManagerCode } from "./_v4";
import { GAS_PRICE_ORACLE, estimateCost, eth } from "./_gas";
import { measuredSteps } from "./_rehearsal";
import { GENERATED_PINS_PATH, SEPOLIA_RECORD_PATH, pinsFromSepolia, writeGeneratedPins } from "./_pins";
import { exportVerification, verifyOnExplorer } from "./_verify";
import { KEEPER_CONFIG_PATH, addressFromEnv, addressOfKey, archiveRecord, confirmTyped, contractsChangedSince, flag, writeKeeperVars } from "./_operator";
import { publishNavAsRelayer } from "./_nav";
import { STOCKS_PRODUCT, constituentsWithAddresses, evaluateBasket } from "../../lib/stocks/basket";
import { FEED_MAX_AGE_MS, readChainlinkPrices } from "../../lib/stocks/chainlink-prices";
import { feedQuotes } from "../../lib/stocks/prices";
import { marketSession } from "../../lib/stocks/market-session";

const rail = RAILS.baseSepolia;
/**
 * --output=<dir>: write the record, the pins, the keeper config and the upload files into <dir>
 * instead of their places in the repository. For a dress rehearsal against a local fork of Base
 * Sepolia (onchain/README.md, "Dress rehearsal on a fork"), so nothing in the tree changes.
 */
const OUTPUT = process.env.GRABIT_OUTPUT ? resolve(process.env.GRABIT_OUTPUT) : null;
const RECORD_PATH = OUTPUT ? join(OUTPUT, "base-sepolia.json") : SEPOLIA_RECORD_PATH;
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

async function main() {
  if (hre.network.name !== "baseSepolia") throw new Error("Run with --network baseSepolia (npm run deploy:sepolia does).");
  const publicClient = (await hre.viem.getPublicClient()) as unknown as PublicClient;
  if (OUTPUT) mkdirSync(OUTPUT, { recursive: true });
  console.log(`pre-flight${OUTPUT ? ` (writing everything into ${OUTPUT})` : ""}`);
  const chainId = await publicClient.getChainId();
  if (chainId !== rail.chainId) throw new Error(`The RPC reports chain ${chainId}, not ${rail.name} (${rail.chainId}). Check BASE_SEPOLIA_RPC_URL.`);
  console.log(`  ok    chain ${chainId} (${rail.name})`);

  const adminAddress = addressOfKey("ADMIN_PRIVATE_KEY");
  if (!adminAddress) throw new Error("Set ADMIN_PRIVATE_KEY in onchain/.env (a fresh key used only for this deployment's administrator).");
  const relayerKeyAddress = addressOfKey("RELAYER_PRIVATE_KEY");
  const relayerAddress = addressFromEnv("RELAYER_ADDRESS") ?? relayerKeyAddress;
  if (!relayerAddress) throw new Error("Set RELAYER_ADDRESS (or RELAYER_PRIVATE_KEY) in onchain/.env: the relayer Worker's publisher key.");
  if (relayerKeyAddress && !same(relayerKeyAddress, relayerAddress)) throw new Error("RELAYER_ADDRESS is not the address of RELAYER_PRIVATE_KEY.");
  const keeper = addressFromEnv("KEEPER_ADDRESS");
  const faucet = addressFromEnv("FAUCET_ADDRESS");
  const roles = { administrator: adminAddress, relayer: relayerAddress, ...(keeper ? { keeper } : {}), ...(faucet ? { faucet } : {}) };
  const seen = new Map<string, string>();
  for (const [role, address] of Object.entries(roles)) {
    const other = seen.get(address.toLowerCase());
    if (other) throw new Error(`The ${role} and the ${other} are the same address; every role needs its own key (contracts/README.md).`);
    seen.set(address.toLowerCase(), role);
  }
  console.log(`  ok    administrator ${adminAddress}, relayer ${relayerAddress}, keeper ${keeper ?? "(not set: KEEPER_ADDRESS)"}, faucet ${faucet ?? "(not set: FAUCET_ADDRESS)"}`);

  const admin = (await hre.viem.getWalletClient(adminAddress)) as unknown as WalletClient;
  let record: Deployment;
  if (existsSync(RECORD_PATH) && flag("FRESH")) {
    // A fresh stack: the old record is kept in the archive, and the pins stay null until the new one is complete.
    const previous = JSON.parse(readFileSync(RECORD_PATH, "utf8")) as Deployment;
    const archived = archiveRecord(RECORD_PATH);
    console.log(`  ok    --fresh: the existing record (${Object.keys(previous.contracts ?? {}).length} contracts, started ${previous.deployedAt ?? "?"}) is archived at ${archived}; its contracts stay on chain, unused`);
  }
  if (existsSync(RECORD_PATH)) {
    record = JSON.parse(readFileSync(RECORD_PATH, "utf8")) as Deployment;
    if (record.chainId !== rail.chainId) throw new Error(`${RECORD_PATH} is for chain ${record.chainId}.`);
    if (!record.completedAt && contractsChangedSince(record.source) && !flag("RESUME_MIXED")) {
      throw new Error(
        `${RECORD_PATH} was started on commit ${record.source?.commit ?? "unknown"}${record.source?.dirty ? " (with uncommitted changes)" : ""}, and contracts/ has changed since. ` +
          "Resuming would finish the stack with contracts from two versions of the sources. Rerun with -- --fresh to archive this record and deploy everything from this commit " +
          "(or -- --resume-mixed to resume it anyway).",
      );
    }
    if (!same(record.admin, adminAddress)) throw new Error(`The record's administrator is ${record.admin}, but ADMIN_PRIVATE_KEY is ${adminAddress}. Use the same key, or move the record aside to deploy a new stack.`);
    if (!same(record.relayer, relayerAddress)) throw new Error(`The record's relayer is ${record.relayer}, but RELAYER_ADDRESS is ${relayerAddress}.`);
    record.keeper ??= keeper;
    record.faucet ??= faucet;
    console.log(`  ok    resuming ${RECORD_PATH}: ${Object.values(record.steps ?? {}).filter(step => step.status === "done").length} steps done${record.completedAt ? " (complete)" : ""}`);
  } else {
    record = newRecord({ chainId: rail.chainId, network: rail.key, explorer: rail.explorer, admin: adminAddress, relayer: relayerAddress, keeper, faucet });
    console.log(`  ok    new record ${RECORD_PATH}`);
  }
  if (record.source?.dirty) console.log("  warn  the contracts or onchain/ have uncommitted changes; the record names the commit they were built on");

  const code = (address: Address) => publicClient.getCode({ address }).then(value => (value && value !== "0x" ? value : null));
  const manager = await code(BASE_SEPOLIA_POOL_MANAGER);
  if (!manager) throw new Error(`No code at the Uniswap v4 PoolManager ${BASE_SEPOLIA_POOL_MANAGER} (${POOL_MANAGER_SOURCE}). Refusing to deploy.`);
  if (!isPoolManagerCode(manager)) throw new Error(`The code at ${BASE_SEPOLIA_POOL_MANAGER} is not v4-core 1.0.2's PoolManager. Refusing to deploy.`);
  console.log(`  ok    Uniswap v4 PoolManager ${BASE_SEPOLIA_POOL_MANAGER}: v4-core 1.0.2 runtime code (${POOL_MANAGER_SOURCE})`);
  for (const [name, address] of [["Multicall3", MULTICALL3], ["CREATE2 proxy", CREATE2_PROXY], ["GasPriceOracle", GAS_PRICE_ORACLE]] as const) {
    if (!(await code(address))) throw new Error(`No ${name} at ${address} on ${rail.name}.`);
    console.log(`  ok    ${name} ${address}`);
  }

  await hre.run("compile", { quiet: true });
  const planned = await plannedTransactions(hre, measuredSteps());
  const left = remaining(planned, record);
  const estimate = await estimateCost(publicClient, left);
  const balance = await publicClient.getBalance({ address: adminAddress });
  console.log(`  ok    ${left.length} transactions left, ${estimate.gas} gas at ${Number(estimate.maxFeePerGas) / 1e9} gwei: ${eth(estimate.l2Wei)} + L1 data ${estimate.l1Wei === null ? "unknown" : eth(estimate.l1Wei)} = ${eth(estimate.totalWei)}`);
  if (balance < estimate.requiredWei) throw new Error(`The administrator holds ${formatEther(balance)} ETH; the rest of the deploy needs ${formatEther(estimate.requiredWei)} ETH with a 50% margin. Fund ${adminAddress} from a Base Sepolia faucet.`);
  console.log(`  ok    administrator balance ${formatEther(balance)} ETH (needs ${formatEther(estimate.requiredWei)} with the margin)`);
  const publishFirst = flag("PUBLISH_FIRST_RECORD");
  if (publishFirst) {
    if (!relayerKeyAddress) throw new Error("--publish-first-record needs RELAYER_PRIVATE_KEY in onchain/.env.");
    const relayerBalance = await publicClient.getBalance({ address: relayerKeyAddress });
    if (relayerBalance === 0n) throw new Error(`The relayer ${relayerKeyAddress} holds no test ETH to publish with.`);
  }

  if (left.length) await confirmTyped("deploy base-sepolia", `send ${left.length} transactions to ${rail.name} from ${adminAddress}`);

  const waitMinutes = process.env.GRABIT_WAIT_FOR_RECORD ? Number(process.env.GRABIT_WAIT_FOR_RECORD === "1" ? 30 : process.env.GRABIT_WAIT_FOR_RECORD) : 0;
  const freshNav: StackOptions["freshNav"] = async ({ registry, ageSeconds, step }) => {
    if (publishFirst) {
      await publishFromLiveFeeds(publicClient, registry);
      return;
    }
    if (waitMinutes > 0) {
      console.log(`  wait  for the relayer's next MAG7 record (latest ${ageSeconds === null ? "none" : `${ageSeconds} s old`}), up to ${waitMinutes} minutes...`);
      const until = Date.now() + waitMinutes * 60_000;
      while (Date.now() < until) {
        await new Promise(resolve => setTimeout(resolve, 30_000));
        const age = await navAge(new Runner(options), registry);
        if (age !== null && age <= NAV_MAX_AGE_SECONDS) return;
      }
    }
    throw new PausedError(
      `Step ${step} prices at the NAV and the latest MAG7 record is ${ageSeconds === null ? "missing" : `${ageSeconds} s old`}. ` +
        `Point the relayer and the app at the registry ${registry} (NAV_REGISTRY_ADDRESS), wait for a record in the US session (Mon–Fri 04:00–20:00 New York), ` +
        "then rerun `npm run deploy:sepolia` (it resumes here), or pass --wait-for-record or --publish-first-record.",
      step,
    );
  };
  const options: StackOptions = {
    hre, publicClient, admin, record, live: true, freshNav,
    // The deployments folder does not exist before the first deploy: create it, or the first save fails
    // after its transaction is already sent.
    save: value => { mkdirSync(dirname(RECORD_PATH), { recursive: true }); writeFileSync(RECORD_PATH, `${JSON.stringify(value, null, 2)}\n`); },
    poolManager: { mode: "official", address: BASE_SEPOLIA_POOL_MANAGER, source: POOL_MANAGER_SOURCE },
    log: line => console.log(line),
  };
  console.log(`\ndeploying to ${rail.name}; the record is written after every transaction: ${RECORD_PATH}\n`);
  try {
    await runSepoliaStack(options);
  } catch (error) {
    if (error instanceof PausedError) {
      console.log(`\npaused at ${error.step}: ${error.message}`);
      process.exitCode = 2;
      return;
    }
    console.error(`\nstopped: ${(error as Error).message.split("\n")[0]}\nThe record keeps every step done so far; rerun \`npm run deploy:sepolia\` to resume.`);
    throw error;
  }

  const pinsPath = writeGeneratedPins({ sepolia: record }, OUTPUT ? join(OUTPUT, "deployment-generated.ts") : GENERATED_PINS_PATH);
  const keeperConfig = OUTPUT ? join(OUTPUT, "wrangler.keeper.jsonc") : KEEPER_CONFIG_PATH;
  if (OUTPUT) copyFileSync(KEEPER_CONFIG_PATH, keeperConfig);
  const pins = pinsFromSepolia(record);
  const keeperPath = writeKeeperVars({ ARBITRAGE_ADDRESS: pins.arbitrage!, DOLLAR_ADDRESS: pins.dollar!, V4_HOOK_ADDRESS: pins.v4Pool!.hook, RANGE_ARBITRAGE_ADDRESS: pins.rangePool!.arbitrage }, keeperConfig);
  const verification = await exportVerification(hre, record.contracts as never, { key: rail.key, name: rail.name, chainId: rail.chainId, explorer: rail.explorer }, () => undefined, OUTPUT ? join(OUTPUT, "verification") : undefined);
  console.log(`\nwrote ${pinsPath} (the app's pins), ${keeperPath} (the keeper's addresses) and ${verification} (Basescan upload files)`);
  if (process.env.ETHERSCAN_API_KEY && !flag("NO_VERIFY") && !OUTPUT) {
    console.log("\nverifying on Basescan");
    await verifyOnExplorer(hre, record.contracts as never);
  } else {
    console.log("No ETHERSCAN_API_KEY: verify with `npm run verify:sepolia` once it is set, or upload the files above by hand.");
  }
  printNextSteps(record, pins.registry!);
}

/**
 * The first MAG7 record, priced by the app's own code: the seven Coinbase feeds read live from Base
 * mainnet, the inception fixing at $100 (evaluateBasket with no earlier basket), only while the US
 * session is open; sent from the relayer key through the relayer's planCall.
 */
async function publishFromLiveFeeds(publicClient: PublicClient, registry: Address) {
  const read = await readChainlinkPrices();
  if (!marketSession(read.blockTime).open) throw new PausedError(`The US session is closed at ${read.blockTime}; the first record waits for Mon–Fri 04:00–20:00 New York.`, "nav");
  const constituents = constituentsWithAddresses();
  const evaluation = await evaluateBasket({ constituents, quotes: feedQuotes(read, constituents), previous: null, now: new Date().toISOString(), maxQuoteAgeMinutes: 10, maxFeedAgeMs: FEED_MAX_AGE_MS });
  if (!evaluation.publishable || !evaluation.composition || !evaluation.holdingsHash) throw new PausedError(`The app would not publish now: ${evaluation.blockers.join("; ")}`, "nav");
  const relayerAddress = addressOfKey("RELAYER_PRIVATE_KEY")!;
  const relayer = (await hre.viem.getWalletClient(relayerAddress)) as unknown as WalletClient;
  const effectiveAt = BigInt(Math.floor(Date.parse(evaluation.composition.asOf) / 1000));
  const sent = await publishNavAsRelayer({ relayer, publicClient, registry, record: { navPerShareMicros: BigInt(evaluation.composition.navPerShareMicros), holdingsHash: evaluation.holdingsHash, effectiveAt }, gas: 150_000n });
  console.log(`  sent  first ${PRODUCT_ID} record $${(Number(evaluation.composition.navPerShareMicros) / 1e6).toFixed(6)} at ${evaluation.composition.asOf} (inception $${Number(STOCKS_PRODUCT.inceptionNavMicros) / 1e6}, Base block ${read.blockNumber})  ${sent.hash}`);
}

function printNextSteps(record: Deployment, registry: string) {
  console.log(`
── done: the ${rail.name} stack is deployed and recorded ─────────────────────────────
Commit onchain/deployments/base-sepolia.json, lib/deployment-generated.ts, relayer/wrangler.keeper.jsonc
and onchain/deployments/verification/, then rebuild and deploy the app (AGENTS.md, "Deploying").

Worker settings (names only; values from your password manager, never from this repository):
  app Worker (grabit-base; \`npx wrangler secret put <NAME> --name grabit-base\`, so --keep-vars deploys keep them)
    secret  NAV_REGISTRY_ADDRESS=${registry}
    secret  SETTLEMENT_RELAYER_URL=https://<relayer>.workers.dev, SETTLEMENT_RELAYER_TOKEN (= the relayer's RELAYER_API_TOKEN)
    secret  OPERATOR_TOKEN, FAUCET_PRIVATE_KEY${record.faucet ? ` (the key of ${record.faucet})` : ""}, OPENAI_API_KEY (optional)
    build   BASE_BUILDER_CODE=<bc_… from the Base Dashboard>, CLOUDFLARE_WORKER_NAME, CLOUDFLARE_D1_DATABASE_NAME, CLOUDFLARE_D1_DATABASE_ID
  relayer Worker (grabit-base-relayer, relayer/wrangler.jsonc)
    secret  NAV_REGISTRY_ADDRESS=${registry}, RELAYER_PRIVATE_KEY (the key of ${record.relayer}), RELAYER_API_TOKEN
    d1      database_id from \`npm run db:create\` in relayer/
  keeper Worker (grabit-base-keeper, relayer/wrangler.keeper.jsonc: addresses written by this run)
    secret  KEEPER_PRIVATE_KEY${record.keeper ? ` (the key of ${record.keeper})` : ""}
Then: \`npm run deploy:check\` at the root lists anything still missing.`);
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
