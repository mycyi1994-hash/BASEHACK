#!/usr/bin/env node
/**
 * The live `npm run deploy:sepolia` itself, run against a local fork of Base Sepolia instead of the
 * network: Uniswap's real PoolManager, Multicall3, the CREATE2 proxy and the gas oracle are the
 * forked ones, and the keys are Hardhat's public test accounts (they hold nothing on any real
 * network). Nothing is broadcast. Steps:
 *
 *   1. start `hardhat node --fork <Base Sepolia RPC>` on 127.0.0.1:8546 (chain id 84532);
 *   2. run the deploy (--yes --output=rehearsal/sepolia-fork): it stops at the first step that needs
 *      a NAV record (exit 2), as it will on deploy day before the relayer runs;
 *   3. publish a record from the relayer's test account, as the relayer Worker would;
 *   4. run the deploy again: it resumes and finishes (exit 0); then once more: nothing left to send;
 *   5. write the `sepoliaFork` part of rehearsal/last-run.json and stop the node.
 *
 * Run: npm run rehearse:fork (needs the public Base Sepolia RPC, or BASE_SEPOLIA_RPC_URL)
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createPublicClient, createWalletClient, http, keccak256, stringToBytes, toHex } from "viem";
import { mnemonicToAccount } from "viem/accounts";

const here = dirname(fileURLToPath(import.meta.url));
const onchain = join(here, "..");
const PORT = 8546;
const LOCAL = `http://127.0.0.1:${PORT}`;
const UPSTREAM = process.env.BASE_SEPOLIA_RPC_URL || "https://sepolia.base.org";
const OUTPUT = join(onchain, "rehearsal", "sepolia-fork");
// Hardhat's default test accounts #0–#3, from its public mnemonic: funded only on local chains.
const HARDHAT_MNEMONIC = "test test test test test test test test test test test junk";
const testAccount = index => mnemonicToAccount(HARDHAT_MNEMONIC, { addressIndex: index });
const TEST = {
  admin: { key: toHex(testAccount(0).getHdKey().privateKey) },
  relayer: { address: testAccount(1).address },
  keeper: { address: testAccount(2).address },
  faucet: { address: testAccount(3).address },
};

const runs = [];
const startedAt = new Date().toISOString();
mkdirSync(OUTPUT, { recursive: true });
const node = spawn(join(onchain, "node_modules", ".bin", "hardhat"), ["node", "--fork", UPSTREAM, "--port", String(PORT)], { cwd: onchain, env: { ...process.env, HARDHAT_CHAIN_ID: "84532" }, stdio: ["ignore", "ignore", "pipe"] });
let nodeError = "";
node.stderr.on("data", chunk => { nodeError += chunk; });
const stop = () => { if (!node.killed) node.kill("SIGINT"); };
process.on("exit", stop);

const client = createPublicClient({ transport: http(LOCAL) });
async function waitForNode() {
  for (let attempt = 0; attempt < 90; attempt += 1) {
    try {
      if ((await client.getChainId()) === 84532) return;
    } catch {
      // not listening yet
    }
    await new Promise(resolve => setTimeout(resolve, 1_000));
  }
  throw new Error(`the forked node did not start: ${nodeError.slice(0, 300)}`);
}

function deploy(label) {
  const env = {
    ...process.env,
    BASE_SEPOLIA_RPC_URL: LOCAL,
    ADMIN_PRIVATE_KEY: TEST.admin.key,
    RELAYER_ADDRESS: TEST.relayer.address,
    RELAYER_PRIVATE_KEY: "",
    KEEPER_ADDRESS: TEST.keeper.address,
    FAUCET_ADDRESS: TEST.faucet.address,
    ETHERSCAN_API_KEY: "",
  };
  const started = Date.now();
  const result = spawnSync("node", [join(here, "run.mjs"), "deploy-sepolia.ts", "--network", "baseSepolia", "--yes", `--output=${OUTPUT}`], { cwd: onchain, env, encoding: "utf8" });
  const output = `${result.stdout}${result.stderr}`;
  process.stdout.write(output);
  const sent = (output.match(/^ {2}sent /gm) ?? []).length;
  const skipped = (output.match(/^ {2}skip /gm) ?? []).length;
  const left = Number(output.match(/(\d+) transactions left/)?.[1] ?? NaN);
  runs.push({ label, exitCode: result.status, sent, skipped, transactionsLeftAtPreflight: left, seconds: Math.round((Date.now() - started) / 1000), paused: output.match(/paused at (\S+):/)?.[1] ?? null });
  return result.status;
}

async function publishRecord() {
  const record = JSON.parse(readFileSync(join(OUTPUT, "base-sepolia.json"), "utf8"));
  const wallet = createWalletClient({ transport: http(LOCAL) });
  const effectiveAt = (await client.getBlock()).timestamp;
  const abi = [{ type: "function", name: "publishNav", stateMutability: "nonpayable", inputs: [{ type: "bytes32" }, { type: "uint256" }, { type: "uint256" }, { type: "bytes32" }, { type: "uint64" }], outputs: [] }];
  const hash = await wallet.writeContract({
    account: TEST.relayer.address, chain: null, address: record.contracts.GrabitNavRegistry.address, abi, functionName: "publishNav",
    args: [keccak256(stringToBytes("mag7")), 100_000_000n, 0n, `0x${"d7e5".repeat(16)}`, effectiveAt],
  });
  const receipt = await client.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`publishNav reverted: ${hash}`);
  console.log(`\n[dress rehearsal] the relayer's test account published a $100 record at ${new Date(Number(effectiveAt) * 1000).toISOString()} (${hash})\n`);
}

function writeReport(status, error) {
  const path = join(onchain, "rehearsal", "last-run.json");
  const report = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
  const record = existsSync(join(OUTPUT, "base-sepolia.json")) ? JSON.parse(readFileSync(join(OUTPUT, "base-sepolia.json"), "utf8")) : null;
  report.sepoliaFork = {
    status, startedAt, finishedAt: new Date().toISOString(), upstream: UPSTREAM.replace(/\/\/.*@/, "//"), ...(error ? { error } : {}),
    about: "npm run deploy:sepolia itself against a local fork of Base Sepolia (Uniswap's PoolManager 0x05E7…3408), with Hardhat's public test keys; paused for a NAV record, resumed, then rerun with nothing left",
    runs,
    poolManager: record?.contracts?.UniswapV4PoolManager ?? null,
    completedAt: record?.completedAt ?? null,
    record: "onchain/rehearsal/sepolia-fork/base-sepolia.json",
  };
  const required = ["sepolia", "mainnet"].filter(name => report[name]);
  const all = [...required, "sepoliaFork"].map(name => report[name]?.status);
  report.status = required.length === 2 && all.every(value => value === "passed") ? "passed" : all.includes("failed") ? "failed" : "partial";
  report.updatedAt = new Date().toISOString();
  writeFileSync(path, `${JSON.stringify(report, null, 2)}\n`);
}

try {
  if (existsSync(join(OUTPUT, "base-sepolia.json"))) throw new Error(`${OUTPUT}/base-sepolia.json is left from an earlier dress rehearsal on another fork; move it aside first.`);
  await waitForNode();
  await client.request({ method: "evm_mine", params: [] });
  const first = deploy("first run: stops for the first NAV record");
  if (first === 2) await publishRecord();
  else if (first !== 0) throw new Error(`the first run exited ${first}`);
  if (first === 2 && deploy("second run: resumes and finishes") !== 0) throw new Error("the second run did not finish");
  if (deploy("third run: nothing left to send") !== 0 || runs.at(-1).sent !== 0) throw new Error("the last run sent transactions");
  writeReport("passed");
  console.log(`\n[dress rehearsal] passed: ${runs.map(run => `${run.label} (exit ${run.exitCode}, ${run.sent} sent)`).join("; ")}`);
} catch (error) {
  writeReport("failed", String(error.message).split("\n")[0]);
  console.error(`\n[dress rehearsal] FAILED: ${error.message}`);
  process.exitCode = 1;
} finally {
  stop();
}
