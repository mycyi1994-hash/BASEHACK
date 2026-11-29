/**
 * Proves the end-to-end harness before anything is deployed, on this machine only:
 *
 *   npm run e2e:local
 *
 *   1. starts a local chain that reports Base Sepolia's id with the whole stack deployed by the live
 *      deploy's own orchestration and a fresh NAV record (onchain/scripts/e2e-local-stack.ts);
 *   2. runs scripts/e2e-sepolia.mjs in its API-only mode against it, with the app's modules pointed at
 *      that deployment's pins and one of Hardhat's public test keys as the test wallet: every step of
 *      the journey sends the app's own calldata and is asserted on chain;
 *   3. opens Chromium (Playwright) with the harness's injected wallet on a blank page and checks, in
 *      a real browser, what the app relies on: the EIP-6963 announcement, the account and chain, the
 *      refusal to leave Base Sepolia, and a transaction signed in Node and mined on the local chain;
 *   4. with E2E_LOCAL_SITE set (a running `npm run dev`), also runs the browser mode against it. That
 *      app pins no contracts, so the run shows the app finding and connecting the wallet and then
 *      reports the journey as blocked: not deployed.
 *
 * Writes onchain/rehearsal/e2e-local.json. Needs `npm ci` in onchain/. Nothing leaves this machine;
 * the keys are Hardhat's public test accounts.
 */
import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import { mnemonicToAccount } from "viem/accounts";
import { toHex } from "viem";

const root = new URL("..", import.meta.url);
const PORT = Number(process.env.E2E_LOCAL_PORT ?? 8547);
const RPC = `http://127.0.0.1:${PORT}`;
const REPORT = new URL("onchain/rehearsal/e2e-local.json", root);
// Hardhat's public test mnemonic: account #4, which the local stack leaves unused.
const KEY = toHex(mnemonicToAccount("test test test test test test test test test test test junk", { addressIndex: 4 }).getHdKey().privateKey);

const node = spawn("npx", ["hardhat", "run", "scripts/e2e-local-stack.ts"], { cwd: new URL("onchain/", root), env: { ...process.env, HARDHAT_CHAIN_ID: "84532", E2E_LOCAL_PORT: String(PORT) }, stdio: ["ignore", "pipe", "pipe"], detached: true });
// The chain runs in a child of `npx`: stop the whole group, or it keeps the port.
let stopped = false;
const stop = () => { if (stopped) return; stopped = true; try { process.kill(-node.pid, "SIGTERM"); } catch { /* already gone */ } };
process.on("exit", stop);
let output = "";
const ready = new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(`the local stack did not start in five minutes: ${output.slice(-400)}`)), 300_000);
  const read = chunk => { output += chunk; const line = output.match(/READY (\S+) pins=(\S+) chainTime=(\S+)/); if (line) { clearTimeout(timer); resolve({ pins: line[2], chainTime: line[3] }); } };
  node.stdout.on("data", read);
  node.stderr.on("data", read);
  node.on("exit", code => { if (!stopped) reject(new Error(`the local stack stopped (exit ${code}): ${output.slice(-600)}`)); });
});

function harness(label, extra) {
  const file = new URL(`onchain/rehearsal/e2e-local/${label}.json`, root);
  const run = spawnSync("node", ["--disable-warning=ExperimentalWarning", "--experimental-loader", "./tests/cloudflare-loader.mjs", "scripts/e2e-sepolia.mjs"], {
    cwd: root, encoding: "utf8", env: { ...process.env, E2E_PRIVATE_KEY: KEY, E2E_RPC: RPC, E2E_REPORT: file.pathname, E2E_TIMEOUT_MS: "60000", ...extra },
  });
  process.stdout.write(run.stdout);
  process.stderr.write(run.stderr);
  let report = null;
  try { report = JSON.parse(readFileSync(file, "utf8")); } catch { /* the run stopped before its report */ }
  return { exitCode: run.status, report };
}

/** Playwright from this project, from a global install (NODE_PATH), or from PLAYWRIGHT_MODULE. */
async function loadPlaywright() {
  if (process.env.PLAYWRIGHT_MODULE) return import(process.env.PLAYWRIGHT_MODULE);
  try { return createRequire(import.meta.url)("playwright"); } catch { throw new Error("Playwright is not installed here: `npm i --no-save playwright && npx playwright install chromium`, or set PLAYWRIGHT_MODULE to its path."); }
}

/** The injected wallet in a real browser, on a blank page: what the app's wallet code relies on. */
async function browserWalletCheck(pins) {
  const { chromium } = await loadPlaywright();
  const { privateKeyToAccount } = await import("viem/accounts");
  const { answer, createTestWallet, injectedWalletSource, E2E_WALLET_INFO, E2E_CHAIN_HEX } = await import("./e2e/wallet.ts");
  let id = 0;
  const rpc = async (method, params) => {
    const body = await (await fetch(RPC, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) })).json();
    if (body.error) throw Object.assign(new Error(body.error.message), { data: body.error.data });
    return body.result;
  };
  const wallet = createTestWallet({ signer: privateKeyToAccount(KEY), rpc });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.exposeFunction("__grabitE2eWallet", (method, params) => answer(wallet, method, params));
    await page.addInitScript(injectedWalletSource(wallet.address));
    await page.goto("about:blank");
    // An approval of zero demo dollars to the fund: a real transaction with no effect.
    const approve = { to: pins.dollar, data: `0x095ea7b3${pins.fund.slice(2).padStart(64, "0")}${"0".repeat(64)}` };
    const seen = await page.evaluate(async ({ approve, address }) => {
      const announced = await new Promise(resolve => {
        window.addEventListener("eip6963:announceProvider", event => resolve(event.detail), { once: true });
        window.dispatchEvent(new Event("eip6963:requestProvider"));
        setTimeout(() => resolve(null), 3_000);
      });
      const provider = announced?.provider;
      const refused = async request => { try { await provider.request(request); return null; } catch (error) { return { code: error.code, message: error.message }; } };
      return {
        announced: announced ? { name: announced.info.name, rdns: announced.info.rdns, uuid: announced.info.uuid, sameAsWindowEthereum: announced.provider === window.ethereum } : null,
        accounts: await provider.request({ method: "eth_requestAccounts" }),
        chainId: await provider.request({ method: "eth_chainId" }),
        stay: await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0x14a34" }] }),
        switchToBase: await refused({ method: "wallet_switchEthereumChain", params: [{ chainId: "0x2105" }] }),
        signMessage: await refused({ method: "personal_sign", params: ["0x00", address] }),
        wrongChainTransaction: await refused({ method: "eth_sendTransaction", params: [{ from: address, ...approve, chainId: "0x2105" }] }),
        hash: await provider.request({ method: "eth_sendTransaction", params: [{ from: address, ...approve }] }),
      };
    }, { approve, address: wallet.address });
    let receipt = null;
    for (let attempt = 0; attempt < 40 && !receipt; attempt += 1) { receipt = await rpc("eth_getTransactionReceipt", [seen.hash]); if (!receipt) await new Promise(resolve => setTimeout(resolve, 250)); }
    const checks = {
      "announced with EIP-6963 as the same provider as window.ethereum": seen.announced?.name === E2E_WALLET_INFO.name && seen.announced.sameAsWindowEthereum === true,
      "gives the test wallet's account": seen.accounts?.[0] === wallet.address,
      "reports Base Sepolia": seen.chainId === E2E_CHAIN_HEX,
      "accepts a switch to Base Sepolia": seen.stay === null,
      "refuses a switch to Base mainnet": seen.switchToBase?.code === 4902,
      "refuses to sign a message": seen.signMessage?.code === 4200,
      "refuses a transaction naming another chain": seen.wrongChainTransaction?.code === 4901,
      "a transaction asked for in the page was signed in Node and mined": receipt?.status === "0x1" && receipt.from?.toLowerCase() === wallet.address,
    };
    for (const [name, ok] of Object.entries(checks)) console.log(`${ok ? "ok     " : "FAIL   "} browser wallet: ${name}`);
    return { passed: Object.values(checks).every(Boolean), checks, transaction: seen.hash, refusals: { switchToBase: seen.switchToBase, signMessage: seen.signMessage, wrongChainTransaction: seen.wrongChainTransaction } };
  } finally {
    await browser.close();
  }
}

let exitCode = 1;
try {
  const { pins: pinsPath, chainTime } = await ready;
  console.log(`local stack ready at ${RPC} (chain time ${chainTime})\n`);
  const api = harness("api-only", { E2E_API_ONLY: "1", E2E_PINS: pinsPath, E2E_START_EPOCH: "1" });
  console.log("");
  const browserWallet = await browserWalletCheck(JSON.parse(readFileSync(pinsPath, "utf8")));
  let app = null;
  if (process.env.E2E_LOCAL_SITE) {
    console.log(`\nthe browser mode against ${process.env.E2E_LOCAL_SITE} (an app that pins no contracts)`);
    app = harness("browser", { E2E_SITE: process.env.E2E_LOCAL_SITE });
  }
  const strip = run => run.report && { exitCode: run.exitCode, mode: run.report.mode, summary: run.report.summary, steps: run.report.steps.map(({ id, title, status, detail, hashes }) => ({ id, title, status, detail, transactions: hashes.length })), walletMethods: run.report.walletMethods };
  const passed = api.exitCode === 0 && browserWallet.passed && (!app || app.report?.steps.some(step => step.id === "connect" && step.status === "passed"));
  writeFileSync(REPORT, `${JSON.stringify({
    about: "npm run e2e:local at the repository root: the end-to-end harness (scripts/e2e-sepolia.mjs) proved on a local chain that reports Base Sepolia's id, with the stack deployed by the live deploy's orchestration and Hardhat's public test keys. Nothing left this machine. It does not prove the pages' transacting flows: those need a deployed app.",
    ranAt: new Date().toISOString(), status: passed ? "passed" : "failed", chainTime,
    apiOnly: strip(api), browserWallet, browserAgainstUndeployedApp: app ? strip(app) : "not run (set E2E_LOCAL_SITE to a running `npm run dev`)",
  }, null, 2)}\n`);
  console.log(`\n${passed ? "passed" : "FAILED"}: ${REPORT.pathname}`);
  exitCode = passed ? 0 : 1;
} catch (error) {
  console.error(`e2e:local failed: ${error.message}`);
} finally {
  stop();
}
process.exit(exitCode);
