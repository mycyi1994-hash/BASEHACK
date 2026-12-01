import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import http from "node:http";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { parseTransaction, recoverTransactionAddress, keccak256 } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { TEST_DEPLOYMENT } from "./fixtures/deployment.mjs";
import { UNDEPLOYED_DEPLOYMENT, setTestDeployment } from "../lib/deployment.ts";
import { encodeBuilderCodes } from "../lib/builder-code.ts";
import { fundCalls } from "../lib/stocks/fund.ts";
import { Blocked, DEFAULT_AMOUNTS, apiSteps, checkRegion, preflightSteps, runSteps, sendCall, summarize } from "../scripts/e2e/journey.ts";
import { E2E_CHAIN_HEX, E2E_CHAIN_ID, E2E_WALLET_INFO, WalletError, answer, createTestWallet, injectedWalletSource } from "../scripts/e2e/wallet.ts";

// A key made of a repeated digit: it exists only in this test and holds nothing anywhere.
const KEY = `0x${"5a".repeat(32)}`;
const signer = privateKeyToAccount(KEY);
const ADDRESS = signer.address.toLowerCase();
const OTHER = `0x${"9".repeat(40)}`;
const TOKEN = `0x${"7".repeat(40)}`;

/** A chain that answers what the wallet asks before signing, and records every call. */
function chain(overrides = {}) {
  const calls = [];
  const rpc = async (method, params) => {
    calls.push({ method, params });
    if (method in overrides) return typeof overrides[method] === "function" ? overrides[method](params) : overrides[method];
    switch (method) {
      case "eth_chainId": return E2E_CHAIN_HEX;
      case "eth_getTransactionCount": return "0x7";
      case "eth_estimateGas": return "0x186a0";
      case "eth_gasPrice": return "0x3b9aca00";
      case "eth_sendRawTransaction": return `0x${"ab".repeat(32)}`;
      case "eth_blockNumber": return "0x10";
      case "eth_call": return `0x${"0".repeat(64)}`;
      default: throw new Error(`unexpected ${method}`);
    }
  };
  return { rpc, calls, methods: () => calls.map((call) => call.method) };
}
const refused = async (promise, code, pattern) => {
  await assert.rejects(promise, (error) => { assert.ok(error instanceof WalletError, `a WalletError, not ${error}`); assert.equal(error.code, code); if (pattern) assert.match(error.message, pattern); return true; });
};

test("the test wallet is on Base Sepolia and nowhere else", async () => {
  const { rpc, calls } = chain();
  const wallet = createTestWallet({ signer, rpc });
  assert.equal(wallet.address, ADDRESS);
  assert.deepEqual(await wallet.request({ method: "eth_requestAccounts" }), [ADDRESS]);
  assert.deepEqual(await wallet.request({ method: "eth_accounts" }), [ADDRESS]);
  assert.equal(await wallet.request({ method: "eth_chainId" }), "0x14a34");
  assert.equal(E2E_CHAIN_ID, 84532);
  assert.equal(await wallet.request({ method: "net_version" }), "84532");
  // It stays: a switch to its own chain is fine, one to Base mainnet or anywhere else is refused, and so is adding one.
  assert.equal(await wallet.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0x14a34" }] }), null);
  await refused(wallet.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0x2105" }] }), 4902, /stays on Base Sepolia \(84532\); it will not use chain 8453/);
  await refused(wallet.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0x1" }] }), 4902);
  await refused(wallet.request({ method: "wallet_switchEthereumChain", params: [] }), 4902);
  await refused(wallet.request({ method: "wallet_addEthereumChain", params: [{ chainId: "0x2105", chainName: "Base" }] }), 4001);
  assert.equal(await wallet.request({ method: "wallet_addEthereumChain", params: [{ chainId: "0x14a34" }] }), null);
  // No batching, no message signatures, nothing it was not built for.
  assert.deepEqual(await wallet.request({ method: "wallet_getCapabilities", params: [ADDRESS] }), {});
  for (const method of ["wallet_sendCalls", "personal_sign", "eth_sign", "eth_signTypedData_v4", "eth_subscribe", "debug_traceCall"]) await refused(wallet.request({ method, params: [] }), 4200, new RegExp(method));
  // Reads go to the chain unchanged.
  assert.equal(await wallet.request({ method: "eth_blockNumber" }), "0x10");
  assert.deepEqual(calls.at(-1), { method: "eth_blockNumber", params: [] });
  assert.equal(calls.filter((call) => call.method !== "eth_blockNumber").length, 0, "nothing above reached the chain");
  assert.deepEqual([...new Set(wallet.asked)].slice(0, 3), ["eth_requestAccounts", "eth_accounts", "eth_chainId"]);
});

test("it signs what the app asks, for chain 84532, after asking the RPC which chain it is", async () => {
  const { rpc, methods } = chain();
  const wallet = createTestWallet({ signer, rpc });
  // As the app's sign-then-broadcast path asks: its own fee, gas and nonce.
  const raw = await wallet.request({ method: "eth_signTransaction", params: [{ from: ADDRESS, to: TOKEN, data: "0xa9059cbb", gas: "0x30d40", gasPrice: "0x5f5e100", nonce: "0x3" }] });
  const tx = parseTransaction(raw);
  assert.deepEqual([tx.chainId, tx.to, tx.data, tx.gas, tx.gasPrice, tx.nonce, tx.value ?? 0n, tx.type], [84532, TOKEN, "0xa9059cbb", 200_000n, 100_000_000n, 3, 0n, "legacy"]);
  assert.equal((await recoverTransactionAddress({ serializedTransaction: raw })).toLowerCase(), ADDRESS);
  assert.deepEqual(methods(), ["eth_chainId"], "the chain was asked for its id and nothing else");
  assert.deepEqual(wallet.sent, [], "signing sends nothing");
  // The app broadcasts the signed bytes itself: the wallet keeps their hash, so the harness can read the receipt.
  assert.deepEqual(wallet.signed, [keccak256(raw)]);

  // Sending: nonce, gas (with 30% headroom) and price (doubled) come from the chain when the caller names none.
  const sender = chain();
  const sending = createTestWallet({ signer, rpc: sender.rpc });
  const hash = await sending.request({ method: "eth_sendTransaction", params: [{ from: signer.address, to: TOKEN, data: "0x1234" }] });
  assert.equal(hash, `0x${"ab".repeat(32)}`);
  assert.deepEqual(sending.sent, [hash]);
  assert.deepEqual(sender.methods(), ["eth_chainId", "eth_getTransactionCount", "eth_estimateGas", "eth_gasPrice", "eth_sendRawTransaction"]);
  const sentTx = parseTransaction(sender.calls.at(-1).params[0]);
  assert.deepEqual([sentTx.chainId, sentTx.nonce, sentTx.gas, sentTx.gasPrice], [84532, 7, 130_000n, 2_000_000_000n]);
  assert.equal((await recoverTransactionAddress({ serializedTransaction: sender.calls.at(-1).params[0] })).toLowerCase(), ADDRESS);
  // An EIP-1559 request keeps its fees.
  const typed = parseTransaction(await sending.request({ method: "eth_signTransaction", params: [{ to: TOKEN, data: "0x", value: "0x0", gas: "0x5208", nonce: "0x0", maxFeePerGas: "0x77359400", maxPriorityFeePerGas: "0x3b9aca00", chainId: "0x14a34" }] }));
  assert.deepEqual([typed.type, typed.chainId, typed.maxFeePerGas, typed.maxPriorityFeePerGas], ["eip1559", 84532, 2_000_000_000n, 1_000_000_000n]);
});

test("it refuses to sign for any other chain, account or malformed request, and then sends nothing", async () => {
  const request = { from: ADDRESS, to: TOKEN, data: "0xa9059cbb", gas: "0x30d40", gasPrice: "0x5f5e100", nonce: "0x3" };
  // The RPC turns out to be Base mainnet (or anything but 84532): no signature.
  for (const reported of ["0x2105", "0x1", "0x7a69", null]) {
    const wrong = chain({ eth_chainId: reported });
    const wallet = createTestWallet({ signer, rpc: wrong.rpc });
    for (const method of ["eth_signTransaction", "eth_sendTransaction"]) await refused(wallet.request({ method, params: [request] }), 4901, /not Base Sepolia \(84532\): the test wallet refuses to sign/);
    assert.ok(!wrong.methods().includes("eth_sendRawTransaction"));
    assert.deepEqual(wallet.sent, []);
  }
  const { rpc, methods } = chain();
  const wallet = createTestWallet({ signer, rpc });
  // A transaction that names another chain, even on the right RPC.
  await refused(wallet.request({ method: "eth_sendTransaction", params: [{ ...request, chainId: "0x2105" }] }), 4901, /names chain 8453/);
  await refused(wallet.request({ method: "eth_signTransaction", params: [{ ...request, chainId: 1 }] }), 4901);
  await refused(wallet.request({ method: "eth_signTransaction", params: [{ ...request, chainId: "base" }] }), 4901);
  // Another account's transaction, a bad recipient, bad data, a bad quantity.
  await refused(wallet.request({ method: "eth_sendTransaction", params: [{ ...request, from: OTHER }] }), 4100);
  await refused(wallet.request({ method: "eth_sendTransaction", params: [{ ...request, to: "0x1234" }] }), -32602);
  await refused(wallet.request({ method: "eth_sendTransaction", params: [{ ...request, data: "transfer" }] }), -32602);
  await refused(wallet.request({ method: "eth_sendTransaction", params: [{ ...request, gas: "200000" }] }), -32602);
  assert.deepEqual(methods().filter((method) => method !== "eth_chainId"), [], "none of them reached the chain beyond its id");

  // A raw transaction the page hands back for broadcast is read again: only one for 84532 goes through.
  const forBase = await signer.signTransaction({ chainId: 8453, to: TOKEN, data: "0x", gas: 21_000n, gasPrice: 1n, nonce: 0, type: "legacy" });
  await refused(wallet.request({ method: "eth_sendRawTransaction", params: [forBase] }), 4901, /for chain 8453, not Base Sepolia/);
  await refused(wallet.request({ method: "eth_sendRawTransaction", params: ["0xzz"] }), -32602);
  const forSepolia = await signer.signTransaction({ chainId: 84532, to: TOKEN, data: "0x", gas: 21_000n, gasPrice: 1n, nonce: 0, type: "legacy" });
  assert.equal(await wallet.request({ method: "eth_sendRawTransaction", params: [forSepolia] }), `0x${"ab".repeat(32)}`);
  // An RPC that answers no hash is an error, not a success.
  await refused(createTestWallet({ signer, rpc: chain({ eth_sendRawTransaction: null }).rpc }).request({ method: "eth_sendTransaction", params: [request] }), -32603);
});

test("what crosses to the page is a result or a code and a message: never the key, never a URL", async () => {
  const { rpc } = chain({ eth_blockNumber: () => { throw new Error("fetch https://rpc.example/v3/SECRETKEY failed\n  at stack"); } });
  const wallet = createTestWallet({ signer, rpc });
  assert.deepEqual(await answer(wallet, "eth_chainId", []), { result: "0x14a34" });
  assert.deepEqual(await answer(wallet, "wallet_switchEthereumChain", [{ chainId: "0x2105" }]), { error: { code: 4902, message: "The test wallet stays on Base Sepolia (84532); it will not use chain 8453." } });
  assert.deepEqual(await answer(wallet, "eth_blockNumber", []), { error: { code: -32603, message: "fetch [url] failed" } });
  assert.deepEqual(await answer({ request: async () => { throw Object.assign(new Error("execution reverted"), { code: 3 }); } }, "eth_call", []), { error: { code: 3, message: "execution reverted" } });
  // Nothing the wallet exposes carries the key.
  const exposed = JSON.stringify([wallet, await answer(wallet, "eth_accounts", []), await answer(wallet, "personal_sign", ["0x00", ADDRESS])]);
  assert.ok(!exposed.includes(KEY.slice(2)));
  assert.ok(!injectedWalletSource(ADDRESS).includes(KEY.slice(2)));
});

test("in the page: an EIP-1193 provider at window.ethereum, announced with EIP-6963, that forwards every request", async () => {
  const wallet = createTestWallet({ signer, rpc: chain().rpc });
  const window = new EventTarget();
  window.__grabitE2eWallet = (method, params) => answer(wallet, method, params);
  window.window = window;
  class CustomEventShim extends Event { constructor(type, init) { super(type); this.detail = init?.detail; } }
  const announced = [];
  window.addEventListener("eip6963:announceProvider", (event) => announced.push(event.detail));
  vm.runInNewContext(injectedWalletSource(ADDRESS), { window, CustomEvent: CustomEventShim, Object, Error, JSON });
  // It announces itself at once, and again whenever a page asks (the app asks when it starts).
  assert.equal(announced.length, 1);
  window.dispatchEvent(new Event("eip6963:requestProvider"));
  assert.equal(announced.length, 2);
  const { info, provider } = announced[1];
  assert.equal(info.name, E2E_WALLET_INFO.name);
  assert.equal(info.name, "Grabit E2E test wallet");
  assert.match(info.uuid, /^[0-9a-f-]{36}$/);
  assert.match(info.icon, /^data:image\/svg\+xml,/);
  assert.equal(info.rdns, "app.grabit.e2e");
  assert.equal(provider, window.ethereum);
  assert.deepEqual(await provider.request({ method: "eth_requestAccounts" }), [ADDRESS]);
  assert.equal(await provider.request({ method: "eth_chainId" }), "0x14a34");
  // A refusal arrives as a thrown error with the wallet's code, as wallets do.
  await assert.rejects(provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0x2105" }] }), (error) => error.code === 4902 && /stays on Base Sepolia/.test(error.message));
  await assert.rejects(provider.request({ method: "personal_sign", params: ["0x00", ADDRESS] }), (error) => error.code === 4200);
  // Listeners can be added and removed without effect on requests.
  const listener = () => {};
  assert.equal(provider.on("accountsChanged", listener), provider);
  assert.equal(provider.removeListener("accountsChanged", listener), provider);
});

test("the step runner: passed, failed, blocked and skipped, and the exit code each run ends with", async () => {
  const context = { hashes: [] };
  const lines = [];
  let clock = 0;
  const steps = [
    { id: "a", title: "first", run: async (ctx) => { ctx.hashes.push("0x1", "0x2"); return "did it"; } },
    { id: "b", title: "needs a", needs: ["a"], run: async () => "also fine" },
    { id: "c", title: "blocked", needs: ["a"], run: async () => { throw new Blocked("the US market is closed"); } },
    { id: "d", title: "fails", run: async () => { throw new Error("balance did not rise\n  at https://rpc.example/key"); } },
    { id: "e", title: "needs the blocked one", needs: ["a", "c"], run: async () => { throw new Error("must not run"); } },
    { id: "f", title: "needs the failed one", needs: ["d"], run: async () => { throw new Error("must not run"); } },
    { id: "g", title: "still runs", run: async (ctx) => { ctx.hashes.push("0x3"); return "after a failure"; } },
  ];
  const results = await runSteps(steps, context, (line) => lines.push(line), () => (clock += 5));
  assert.deepEqual(results.map((result) => [result.id, result.status, result.detail]), [
    ["a", "passed", "did it"], ["b", "passed", "also fine"], ["c", "blocked", "the US market is closed"], ["d", "failed", "balance did not rise"],
    ["e", "skipped", 'needs "c", which did not pass'], ["f", "skipped", 'needs "d", which did not pass'], ["g", "passed", "after a failure"],
  ]);
  assert.deepEqual(results.map((result) => result.hashes), [["0x1", "0x2"], [], [], [], [], [], ["0x3"]]);
  assert.ok(results.every((result) => result.ms === 5));
  assert.equal(lines.length, 7);
  assert.match(lines[2], /^BLOCKED blocked: the US market is closed$/);
  assert.match(lines[3], /^FAIL    fails: balance did not rise$/);
  assert.deepEqual(summarize(results), { passed: 3, failed: 1, blocked: 1, skipped: 2, exitCode: 1 });
  assert.equal(summarize(results.filter((result) => result.status !== "failed")).exitCode, 2, "blocked without a failure");
  assert.equal(summarize(results.filter((result) => result.status === "passed")).exitCode, 0);
  assert.equal(summarize([]).exitCode, 0);
});

test("the region check reads the app's own answer and says so plainly from a blocked country", async () => {
  const urls = [];
  const app = (body, status = 200) => async (url) => { urls.push(String(url)); return Response.json(body, { status }); };
  const suffix = encodeBuilderCodes(["bc_test1234"]);
  const allowed = await checkRegion("https://grabit.example/", app({ status: "allowed", country: "KR", canTransact: true, builderDataSuffix: suffix }));
  assert.deepEqual(allowed, { canTransact: true, country: "KR", builderDataSuffix: suffix, text: "the app allows transacting from KR" });
  assert.deepEqual(urls, ["https://grabit.example/api/eligibility"]);
  const unknown = await checkRegion("https://grabit.example", app({ status: "unknown", country: null, canTransact: true, builderDataSuffix: null }));
  assert.deepEqual([unknown.canTransact, unknown.builderDataSuffix], [true, null]);
  assert.match(unknown.text, /does not know this machine's country and asks for the attestation/);
  // From the United States: blocked, expected, with what to do instead.
  const blocked = await checkRegion("https://grabit.example", app({ status: "blocked", country: "US", canTransact: false, message: "This is not available in the United States or its territories." }));
  assert.equal(blocked.canTransact, false);
  assert.match(blocked.text, /^blocked by region \(expected from a US host\): Cloudflare places this machine in US, where the app offers no transactions\. Run the browser mode from a machine outside the United States, or use E2E_API_ONLY=1\.$/);
  const refusedOutright = await checkRegion("https://grabit.example", app({ error: "geoblocked" }, 451));
  assert.equal(refusedOutright.canTransact, false);
  assert.match(refusedOutright.text, /^blocked by region \(expected from a US host\): the app answered HTTP 451/);
  // A suffix that is not hex is not used; an app that is down is an error, not a region.
  assert.equal((await checkRegion("https://grabit.example", app({ canTransact: true, builderDataSuffix: "bc_test" }))).builderDataSuffix, null);
  await assert.rejects(checkRegion("https://grabit.example", app({}, 500)), /eligibility check answered HTTP 500/);
});

test("a call is dry-run, sent with the deployment's Builder Code suffix from the test wallet, and its receipt awaited", async () => {
  setTestDeployment(TEST_DEPLOYMENT);
  const hash = `0x${"ab".repeat(32)}`;
  const receipt = { transactionHash: hash, blockNumber: "0x20", status: "0x1", logs: [] };
  const local = chain({ eth_call: "0x", eth_getTransactionReceipt: receipt, eth_getTransactionByHash: { hash } });
  const wallet = createTestWallet({ signer, rpc: local.rpc });
  const suffix = encodeBuilderCodes(["bc_test1234"]);
  const context = { rpc: local.rpc, wallet, suffix, amounts: DEFAULT_AMOUNTS, hashes: [], minGasWei: 1n, startEpoch: false, receiptTimeoutMs: 5_000 };
  const done = await sendCall(context, "claim", fundCalls.claim());
  assert.deepEqual([done.hash, done.status, done.block], [hash, "success", 32]);
  assert.deepEqual(context.hashes, [hash]);
  // The dry run and the transaction carry the app's calldata with the suffix, to the pinned demo dollar.
  const simulated = local.calls.find((call) => call.method === "eth_call").params[0];
  assert.deepEqual([simulated.from, simulated.to, simulated.data], [ADDRESS, TEST_DEPLOYMENT.dollar, `${fundCalls.claim().data}${suffix.slice(2)}`]);
  const sent = parseTransaction(local.calls.find((call) => call.method === "eth_sendRawTransaction").params[0]);
  assert.deepEqual([sent.chainId, sent.to, sent.data], [84532, TEST_DEPLOYMENT.dollar, `${fundCalls.claim().data}${suffix.slice(2)}`]);
  assert.ok(local.methods().indexOf("eth_call") < local.methods().indexOf("eth_sendRawTransaction"), "simulated before it is sent");

  // A call that would revert is not sent; one that reverts on chain is a failure.
  const reverting = chain({ eth_call: () => { throw Object.assign(new Error("execution reverted"), { data: "0x" }); } });
  const refusing = { ...context, rpc: reverting.rpc, wallet: createTestWallet({ signer, rpc: reverting.rpc }), hashes: [] };
  await assert.rejects(sendCall(refusing, "invest", fundCalls.invest(1_000_000n, 1n)), /^Error: invest would revert: /);
  assert.ok(!reverting.methods().includes("eth_sendRawTransaction"));
  const failing = chain({ eth_call: "0x", eth_getTransactionReceipt: { ...receipt, status: "0x0" }, eth_getTransactionByHash: { hash } });
  await assert.rejects(sendCall({ ...context, rpc: failing.rpc, wallet: createTestWallet({ signer, rpc: failing.rpc }), hashes: [] }, "redeem", fundCalls.redeem(1n, 1n)), /redeem reverted on chain/);
});

test("before the journey: another chain fails, an empty wallet and an undeployed app are blocked, and everything after is skipped", async () => {
  const context = (rpc) => ({ rpc, wallet: createTestWallet({ signer, rpc }), suffix: null, amounts: DEFAULT_AMOUNTS, hashes: [], minGasWei: 200_000_000_000_000n, startEpoch: false, receiptTimeoutMs: 1_000 });
  assert.deepEqual(apiSteps.map((step) => step.id), ["chain", "deployed", "claim", "invest", "portfolio", "redeem", "borrow", "liquidity", "put-write", "put-buy"]);
  assert.deepEqual(apiSteps.slice(0, 2), preflightSteps);

  // Nothing deployed (the repository's own pins today): blocked, with the app's own words, and the journey skipped.
  setTestDeployment(UNDEPLOYED_DEPLOYMENT);
  const funded = chain({ eth_getBalance: "0xde0b6b3a7640000" });
  const undeployed = await runSteps(apiSteps, context(funded.rpc));
  assert.deepEqual(undeployed.slice(0, 2).map((result) => result.status), ["passed", "blocked"]);
  assert.match(undeployed[1].detail, /^Not deployed on Base Sepolia yet: the app this harness is checked out with pins no contracts/);
  assert.ok(undeployed.slice(2).every((result) => result.status === "skipped"));
  assert.deepEqual(summarize(undeployed), { passed: 1, failed: 0, blocked: 1, skipped: 8, exitCode: 2 });
  assert.ok(!funded.methods().includes("eth_sendRawTransaction"), "nothing was sent");

  setTestDeployment(TEST_DEPLOYMENT);
  // An RPC for another chain is a failure of the run, not a block.
  const base = await runSteps(preflightSteps, context(chain({ eth_chainId: "0x2105" }).rpc));
  assert.deepEqual(base.map((result) => result.status), ["failed", "skipped"]);
  assert.match(base[0].detail, /reports chain 8453; the harness runs on Base Sepolia \(84532\) only/);
  // No test ETH: blocked, naming the wallet to fund.
  const empty = await runSteps(preflightSteps, context(chain({ eth_getBalance: "0x0" }).rpc));
  assert.equal(empty[0].status, "blocked");
  assert.match(empty[0].detail, new RegExp(`the test wallet ${ADDRESS} holds 0 test ETH: send it at least 0\\.0002`));
  // Pins with no code behind them (a checkout of another deployment): a failure that names the pin.
  const noCode = await runSteps(preflightSteps, context(chain({ eth_getBalance: "0xde0b6b3a7640000", eth_getCode: "0x" }).rpc));
  assert.deepEqual(noCode.map((result) => result.status), ["passed", "blocked"]);
  setTestDeployment({ ...TEST_DEPLOYMENT, putDesk: `0x${"e".repeat(40)}` });
  const missing = await runSteps(preflightSteps, context(chain({ eth_getBalance: "0xde0b6b3a7640000", eth_getCode: "0x" }).rpc));
  assert.equal(missing[1].status, "failed");
  assert.match(missing[1].detail, /the app pins registry at 0x0+f001, but there is no contract there on this chain/);
  const present = await runSteps(preflightSteps, context(chain({ eth_getBalance: "0xde0b6b3a7640000", eth_getCode: "0x6080" }).rpc));
  assert.deepEqual(present.map((result) => [result.status, result.detail]).at(-1), ["passed", "6 pinned contracts have code"]);
  setTestDeployment(TEST_DEPLOYMENT);
});

/** Runs the script with `env` and resolves its exit code and output. */
function harness(env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "--experimental-loader", "./tests/cloudflare-loader.mjs", "scripts/e2e-sepolia.mjs"], { cwd: new URL("..", import.meta.url), env: { PATH: process.env.PATH, ...env } });
    let output = "";
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { output += chunk; });
    child.on("exit", (code) => resolve({ code, output }));
  });
}

test("the script refuses to start without a key, without a site, with borrowed pins, or on any chain but 84532", async () => {
  const noKey = await harness({ E2E_API_ONLY: "1" });
  assert.equal(noKey.code, 64);
  assert.match(noKey.output, /Set E2E_PRIVATE_KEY to the test wallet's key/);
  const badKey = await harness({ E2E_PRIVATE_KEY: "0x1234", E2E_API_ONLY: "1" });
  assert.equal(badKey.code, 64);
  const noSite = await harness({ E2E_PRIVATE_KEY: KEY });
  assert.equal(noSite.code, 64);
  assert.match(noSite.output, /Set E2E_SITE to the deployed app's origin, or E2E_API_ONLY=1/);
  const pins = await harness({ E2E_PRIVATE_KEY: KEY, E2E_API_ONLY: "1", E2E_PINS: "/nonexistent.json", E2E_RPC: "https://sepolia.base.org" });
  assert.equal(pins.code, 64);
  assert.match(pins.output, /E2E_PINS is for a local chain only/);

  // A node on this machine that says it is Base mainnet: the harness stops before it builds a wallet, and sends nothing.
  const methods = [];
  const server = http.createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => { const call = JSON.parse(body); methods.push(call.method); response.setHeader("Content-Type", "application/json"); response.end(JSON.stringify({ jsonrpc: "2.0", id: call.id, result: "0x2105" })); });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const wrong = await harness({ E2E_PRIVATE_KEY: KEY, E2E_API_ONLY: "1", E2E_RPC: `http://127.0.0.1:${server.address().port}` });
    assert.equal(wrong.code, 64);
    assert.match(wrong.output, /The RPC reports chain 8453\. The harness runs on Base Sepolia \(84532\) only and has sent nothing\./);
    assert.deepEqual(methods, ["eth_chainId"]);
    for (const run of [noKey, badKey, noSite, pins, wrong]) assert.ok(!run.output.includes(KEY.slice(2)), "the key is never printed");
  } finally {
    server.close();
  }
});

test("the recorded local proof: every API-only step passed on a local stack, and the wallet held in a real browser", () => {
  const proof = JSON.parse(readFileSync(new URL("../onchain/rehearsal/e2e-local.json", import.meta.url), "utf8"));
  assert.equal(proof.status, "passed");
  assert.deepEqual(proof.apiOnly.summary, { passed: 10, failed: 0, blocked: 0, skipped: 0, exitCode: 0 });
  assert.deepEqual(proof.apiOnly.steps.map((step) => step.id), apiSteps.map((step) => step.id));
  assert.ok(proof.apiOnly.steps.filter((step) => !["chain", "deployed", "portfolio"].includes(step.id)).every((step) => step.transactions > 0), "every acting step sent transactions");
  assert.equal(proof.browserWallet.passed, true);
  assert.equal(Object.values(proof.browserWallet.checks).filter(Boolean).length, 8);
  assert.equal(proof.browserWallet.refusals.switchToBase.code, 4902);
  // Against the app as it is today (no contract pinned), from this US host: it connects, then says why it stops.
  const app = proof.browserAgainstUndeployedApp;
  const status = Object.fromEntries(app.steps.map((step) => [step.id, step.status]));
  assert.deepEqual([status.open, status.connect, status.region, status.deployed, status.invest], ["passed", "passed", "blocked", "blocked", "skipped"]);
  assert.match(app.steps.find((step) => step.id === "region").detail, /^blocked by region \(expected from a US host\)/);
  const scripts = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).scripts;
  assert.match(scripts["e2e:sepolia"], /scripts\/e2e-sepolia\.mjs$/);
  assert.match(scripts["e2e:local"], /scripts\/e2e-local\.mjs$/);
});
