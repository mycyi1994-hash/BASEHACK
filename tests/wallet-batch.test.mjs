import "./fixtures/deployment.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { fundCalls } from "../lib/stocks/fund.ts";
import { lendingCalls } from "../lib/stocks/lending.ts";
import { callDeskCalls } from "../lib/calls/desk.ts";
import { setTestDeployment } from "../lib/deployment.ts";
import { TEST_DEPLOYMENT } from "./fixtures/deployment.mjs";
import { encodeBuilderCodes } from "../lib/builder-code.ts";
import {
  NO_CAPABILITIES, callsId, canBatch, capabilitiesFor, paymasterRefused, parseCallsStatus, planBatch, readWalletCapabilities,
  sendBatch, sendCallsParams, simulateCalls, waitForCalls, walletCancelled,
} from "../lib/wallet/batch.ts";
import { approveThenAct } from "../lib/wallet/approve-then-act.ts";
import { markSmartWallet } from "../lib/wallet/providers.ts";

const FROM = "0x00000000000000000000000000000000000a11ce";
const SEPOLIA = 84532;
const SUFFIX = encodeBuilderCodes(["bc_test1234"]);
const MAX = (1n << 256n) - 1n;

/** A wallet that answers each method with `answers[method]` (a value, or a function that may throw). */
function wallet(answers) {
  const requests = [];
  const provider = { request: async ({ method, params }) => {
    requests.push({ method, params });
    const answer = answers[method];
    if (answer === undefined) throw Object.assign(new Error("The method does not exist / is not available."), { code: -32601 });
    return typeof answer === "function" ? answer(params) : answer;
  } };
  return { provider, requests };
}

const amountOf = (data) => BigInt(`0x${data.slice(74, 138)}`);

test("capability detection reads EIP-5792 v2, the Coinbase reference's spelling, the 0x0 entry and a missing method", async () => {
  // EIP-5792 v2 shape: atomic.status, keyed by hex chain id.
  assert.deepEqual(capabilitiesFor({ "0x14a34": { atomic: { status: "supported" }, paymasterService: { supported: true }, dataSuffix: { supported: true } } }, SEPOLIA), { atomic: "supported", paymasterService: true, dataSuffix: true });
  // The Coinbase Wallet SDK reference: atomic.supported; capabilities for every chain under "0x0".
  assert.deepEqual(capabilitiesFor({ "0x0": { dataSuffix: { supported: false } }, "0x14a34": { atomic: { supported: "ready" } } }, SEPOLIA), { atomic: "ready", paymasterService: false, dataSuffix: false });
  // EIP-5792 v1 wallets: atomicBatch.supported.
  assert.equal(capabilitiesFor({ "0x14a34": { atomicBatch: { supported: true } } }, SEPOLIA).atomic, "supported");
  // Another chain's capabilities do not count.
  assert.equal(canBatch(capabilitiesFor({ "0x2105": { atomic: { status: "supported" } } }, SEPOLIA)), false);
  assert.equal(canBatch(capabilitiesFor({ "0x14a34": { atomic: { status: "unsupported" } } }, SEPOLIA)), false);
  assert.equal(capabilitiesFor(null, SEPOLIA), NO_CAPABILITIES);

  // A wallet without the method: no batching, and the sequential path.
  const none = wallet({});
  assert.deepEqual(await readWalletCapabilities(none.provider, FROM, SEPOLIA), NO_CAPABILITIES);
  assert.deepEqual(none.requests.map(request => request.params), [[FROM, ["0x14a34"]], [FROM]]);
  assert.deepEqual(planBatch([1, 2], NO_CAPABILITIES), { batch: false, reason: "not_supported" });
  // A wallet that refuses the chain filter is asked again without it.
  const picky = wallet({ wallet_getCapabilities: params => { if (params.length > 1) throw new Error("Invalid params"); return { "0x14a34": { atomic: { status: "supported" } } }; } });
  assert.equal(canBatch(await readWalletCapabilities(picky.provider, FROM, SEPOLIA)), true);
  // One call is never a batch.
  assert.deepEqual(planBatch([1], { ...NO_CAPABILITIES, atomic: "supported" }), { batch: false, reason: "single_call" });
});

test("a batch carries the exact approvals, no value, atomicRequired and the Builder Code as an optional dataSuffix capability", () => {
  const capabilities = { atomic: "supported", paymasterService: false, dataSuffix: true };
  const flows = [
    [fundCalls.approve(1_000_000_000n), fundCalls.invest(1_000_000_000n, 990_000n)],
    [lendingCalls.approveShares(5_000_000n), lendingCalls.supplyCollateral(5_000_000n)],
    [lendingCalls.approveDollars(25_000_000n), lendingCalls.repay(25_000_000n)],
  ];
  for (const calls of flows) {
    const params = sendCallsParams({ from: FROM, chainId: SEPOLIA, calls, dataSuffix: SUFFIX, capabilities, sdkAttribution: false });
    assert.equal(params.version, "2.0.0");
    assert.equal(params.chainId, "0x14a34");
    assert.equal(params.atomicRequired, true);
    assert.deepEqual(params.capabilities, { dataSuffix: { value: SUFFIX, optional: true } });
    assert.deepEqual(params.calls, calls.map(call => ({ ...call, value: "0x0" })));
    // The approval is for the action's own amount, never unlimited.
    const approved = amountOf(params.calls[0].data);
    assert.equal(params.calls[0].data.slice(0, 10), "0x095ea7b3");
    assert.notEqual(approved, MAX);
    assert.equal(approved, BigInt(`0x${calls[1].data.slice(10, 74)}`));
  }
});

test("Base Account gets no second suffix; a wallet without dataSuffix gets it on each call; the paymaster only where supported", () => {
  const calls = [fundCalls.approve(10_000_000n), fundCalls.invest(10_000_000n, 1n)];
  const smart = sendCallsParams({ from: FROM, chainId: SEPOLIA, calls, dataSuffix: SUFFIX, capabilities: { atomic: "supported", paymasterService: true, dataSuffix: true }, sdkAttribution: true, paymasterUrl: "https://grabit.example/api/paymaster/t" });
  assert.deepEqual(smart.capabilities, { paymasterService: { url: "https://grabit.example/api/paymaster/t", optional: true } });
  assert.deepEqual(smart.calls.map(call => call.data), calls.map(call => call.data));
  const plain = sendCallsParams({ from: FROM, chainId: SEPOLIA, calls, dataSuffix: SUFFIX, capabilities: { atomic: "supported", paymasterService: false, dataSuffix: false }, sdkAttribution: false, paymasterUrl: "https://grabit.example/api/paymaster/t" });
  assert.equal(plain.capabilities, undefined);
  assert.deepEqual(plain.calls.map(call => call.data), calls.map(call => `${call.data}${SUFFIX.slice(2)}`));
  const unsuffixed = sendCallsParams({ from: FROM, chainId: SEPOLIA, calls, dataSuffix: null, capabilities: { atomic: "ready", paymasterService: false, dataSuffix: null }, sdkAttribution: false });
  assert.equal(unsuffixed.capabilities, undefined);
  assert.throws(() => sendCallsParams({ from: FROM, chainId: SEPOLIA, calls: [], dataSuffix: null, capabilities: NO_CAPABILITIES, sdkAttribution: false }));
});

test("batch ids and statuses: v2 { id }, v1 string, the reference's { batchId }; 100/200/400/500 and PENDING/CONFIRMED", async () => {
  assert.equal(callsId({ id: "0xabc" }), "0xabc");
  assert.equal(callsId("0xdef"), "0xdef");
  assert.equal(callsId({ batchId: "0x123", status: "pending" }), "0x123");
  assert.throws(() => callsId({}));
  const hash = `0x${"ab".repeat(32)}`;
  assert.deepEqual(parseCallsStatus({ status: 200, atomic: true, receipts: [{ transactionHash: hash, status: "0x1" }] }), { state: "confirmed", transactionHashes: [hash], atomic: true });
  assert.equal(parseCallsStatus({ status: 100 }).state, "pending");
  assert.equal(parseCallsStatus({ status: 400 }).state, "failed");
  assert.equal(parseCallsStatus({ status: 500 }).state, "reverted");
  assert.equal(parseCallsStatus({ status: 600 }).state, "partial");
  assert.equal(parseCallsStatus({ status: "PENDING" }).state, "pending");
  assert.equal(parseCallsStatus({ status: "CONFIRMED", receipts: [{ transactionHash: hash, status: "0x0" }] }).state, "reverted");

  let polls = 0;
  const { provider } = wallet({ wallet_getCallsStatus: () => (++polls < 3 ? { status: 100 } : { status: 200, receipts: [{ transactionHash: hash, status: "0x1" }] }) });
  const done = await waitForCalls(provider, "0xabc", { sleep: async () => {} });
  assert.equal(polls, 3);
  assert.deepEqual(done.transactionHashes, [hash]);
  await assert.rejects(waitForCalls(wallet({ wallet_getCallsStatus: { status: 500 } }).provider, "0x1", { sleep: async () => {} }), /reverted/);
  await assert.rejects(waitForCalls(wallet({ wallet_getCallsStatus: { status: 100 } }).provider, "0x1", { sleep: async () => {}, timeoutMs: -1 }), /not confirmed/);
});

test("sendBatch sends one wallet_sendCalls and polls its status", async () => {
  const hash = `0x${"cd".repeat(32)}`;
  const { provider, requests } = wallet({ wallet_sendCalls: { id: "0xbatch" }, wallet_getCallsStatus: { status: 200, receipts: [{ transactionHash: hash, status: "0x1" }] } });
  setTestDeployment({ ...TEST_DEPLOYMENT, callDesk: "0x000000000000000000000000000000000000ca11" });
  const calls = [callDeskCalls.approveDollars(7_000_000n), callDeskCalls.buyCalls(1_000_000n, 7_000_000n)];
  setTestDeployment(TEST_DEPLOYMENT);
  const sent = await sendBatch(provider, { from: FROM, chainId: SEPOLIA, calls, dataSuffix: null, capabilities: { atomic: "supported", paymasterService: false, dataSuffix: null }, sdkAttribution: false, wait: { sleep: async () => {} } });
  assert.deepEqual(sent, { id: "0xbatch", transactionHashes: [hash] });
  assert.deepEqual(requests.map(request => request.method), ["wallet_sendCalls", "wallet_getCallsStatus"]);
  assert.equal(requests[0].params[0].calls.length, 2);
  assert.deepEqual(requests[1].params, ["0xbatch"]);
});

test("simulation runs the approval and the action in one block and reports a revert with its data", async () => {
  const calls = [fundCalls.approve(10_000_000n), fundCalls.invest(10_000_000n, 1n)];
  const seen = [];
  const rpc = async (method, params) => { seen.push({ method, params }); return [{ calls: [{ status: "0x1", returnData: "0x01", gasUsed: "0x5208" }, { status: "0x1", returnData: "0x", gasUsed: "0x10000" }] }]; };
  const results = await simulateCalls(rpc, FROM, calls, "0x10");
  assert.equal(results.length, 2);
  assert.equal(seen[0].method, "eth_simulateV1");
  assert.deepEqual(seen[0].params[0].blockStateCalls[0].calls, calls.map(call => ({ from: FROM, ...call })));
  assert.equal(seen[0].params[1], "0x10");
  const reverting = async () => [{ calls: [{ status: "0x1", returnData: "0x01" }, { status: "0x0", returnData: "0x8199f5f3", error: { message: "execution reverted", code: 3 } }] }];
  await assert.rejects(simulateCalls(reverting, FROM, calls, "latest"), error => error.data === "0x8199f5f3" && error.callIndex === 1);
  await assert.rejects(simulateCalls(async () => [{ calls: [] }], FROM, calls, "latest"), /could not simulate/);
});

test("approveThenAct: one wallet step for a batch, two sequential transactions otherwise", async () => {
  const approval = fundCalls.approve(10_000_000n);
  const action = fundCalls.invest(10_000_000n, 1n);
  const receipt = (hash, block) => ({ hash, block, status: "success", logs: [] });
  const marks = [];
  const base = {
    provider: markSmartWallet({ request: async () => null }), from: FROM, approval, action, minBlock: 5,
    markApproval: (state, hash) => marks.push(["approve", state, hash]), markAction: (state, hash) => marks.push(["action", state, hash]),
    simulateAction: async () => marks.push(["simulate"]), waitReceipt: async hash => receipt(hash, hash === "0xa" ? 6 : 7), approvalFailed: "approval failed",
  };
  const batched = await approveThenAct({ ...base, batched: true, sendOne: async () => assert.fail("no single send"), sendCalls: async (_provider, _from, calls, options) => { assert.deepEqual(calls, [approval, action]); assert.equal(options.minBlock, 5); return { transactionHashes: ["0xb"], sponsored: true }; } });
  assert.deepEqual(batched, { receipt: receipt("0xb", 7), hash: "0xb", sponsored: true, batched: true });
  assert.deepEqual(marks, [["action", "wallet", undefined], ["action", "chain", "0xb"]]);

  marks.length = 0;
  const sentOne = [];
  const sequential = await approveThenAct({ ...base, batched: false, sendCalls: async () => assert.fail("no batch"), sendOne: async (_provider, _from, call) => { sentOne.push(call); return sentOne.length === 1 ? "0xa" : "0xb"; } });
  assert.deepEqual(sentOne, [approval, action]);
  assert.equal(sequential.batched, false);
  assert.deepEqual(marks.map(mark => mark.slice(0, 2)), [["approve", "wallet"], ["approve", "chain"], ["approve", "done"], ["simulate"], ["action", "wallet"], ["action", "chain"]]);

  // A reverted approval stops before the action.
  await assert.rejects(approveThenAct({ ...base, batched: false, waitReceipt: async hash => ({ ...receipt(hash, 6), status: "reverted" }), sendCalls: async () => [], sendOne: async () => "0xa" }), /approval failed/);
});

test("refusals: a cancellation is kept, a paymaster refusal is retried without sponsorship", () => {
  assert.equal(walletCancelled({ code: 4001 }), true);
  assert.equal(walletCancelled(new Error("User rejected the request.")), true);
  assert.equal(walletCancelled({ code: 4300 }), false);
  assert.equal(paymasterRefused({ code: 4300, message: "Paymaster service error" }), true);
  assert.equal(paymasterRefused(new Error("sponsorship denied by policy")), true);
  assert.equal(paymasterRefused({ code: -32000, message: "insufficient funds" }), false);
});
