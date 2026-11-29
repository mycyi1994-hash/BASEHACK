import test from "node:test";
import assert from "node:assert/strict";
import { BaseError, ContractFunctionRevertedError, encodeErrorResult } from "viem";
import { Submitter } from "../src/submitter.ts";
import { NAV_REGISTRY_ABI } from "../src/contracts.ts";
import worker from "../src/index.ts";

const publish = (overrides = {}) => ({ entityType: "nav", entityId: "mag7:1", action: "publish_nav", productId: "mag7", navPerShareMicros: "100000000", holdingsHash: "0x" + "a".repeat(64), effectiveAt: "2026-09-24T00:00:00Z", ...overrides });

function harness(publicOverrides = {}, walletWrite = async () => "0x" + "b".repeat(64)) {
  const rows = new Map();
  const db = { prepare: () => ({ bind: (...values) => ({
    first: async () => rows.get(values[0]) ?? null,
    run: async () => { const [key, status, tx_hash, block_number, error, note, updated_at] = values; rows.set(key, { key, status, tx_hash, block_number, error, note, updated_at }); },
  }) }) };
  const publicClient = { simulateContract: async () => ({ request: {} }), getTransactionCount: async () => 7, waitForTransactionReceipt: async () => ({ status: "success", blockNumber: 1n }), ...publicOverrides };
  const writes = [];
  const submitter = new Submitter({}, { DB: db, NAV_REGISTRY_ADDRESS: "0x" + "2".repeat(40) });
  submitter.clients = () => ({ account: { address: "0x" + "3".repeat(40) }, publicClient, walletClient: { writeContract: async (args) => { writes.push(args); return walletWrite(args); } } });
  const send = async (request) => {
    const response = await submitter.fetch(new Request("https://test/submit", { method: "POST", body: JSON.stringify(request) }));
    return { status: response.status, body: await response.json() };
  };
  return { send, writes, rows, submitter };
}

function revert(errorName) {
  return new BaseError("Simulation reverted", { cause: new ContractFunctionRevertedError({ abi: NAV_REGISTRY_ABI, functionName: "publishNav", data: encodeErrorResult({ abi: NAV_REGISTRY_ABI, errorName }) }) });
}

test("malformed amounts are a 400 the app will not retry, not a 502", async () => {
  const h = harness();
  for (const navPerShareMicros of ["2.5", "", "-1"]) {
    const result = await h.send(publish({ navPerShareMicros }));
    assert.equal(result.status, 400, navPerShareMicros);
    assert.equal(result.body.code, "invalid_request");
  }
  assert.equal(h.writes.length, 0);
});

test("a payload the registry already holds is confirmed without a transaction", async () => {
  const h = harness({ simulateContract: async () => { throw revert("DuplicatePayload"); } });
  const result = await h.send(publish());
  assert.equal(result.status, 200);
  assert.equal(result.body.status, "confirmed");
  assert.equal(h.writes.length, 0);
});

test("a role the relayer key does not hold is an operational failure, recorded and never retried as a client error", async () => {
  const h = harness({ simulateContract: async () => { throw revert("Unauthorized"); } });
  const result = await h.send(publish());
  assert.equal(result.status, 500);
  assert.equal(result.body.code, "role_misconfigured");
  assert.equal(h.writes.length, 0);
});

test("a failed send whose nonce resync also fails does not leave a nonce gap", async () => {
  let chainNonce = 7;
  let failNext = true;
  const h = harness(
    { getTransactionCount: async () => { if (failNext) throw new Error("RPC 429 while resyncing"); return chainNonce; } },
    async () => { if (failNext) throw new Error("nonce too low at https://rpc.provider.test/v2/SECRET-KEY"); return "0x" + "d".repeat(64); },
  );
  // Prime the counter at the chain's nonce, then fail both the send and the resync.
  failNext = false;
  await h.send(publish({ entityId: "mag7:prime" }));
  chainNonce = 8;
  failNext = true;
  const writesBefore = h.writes.length;
  const failed = await h.send(publish({ entityId: "mag7:2" }));
  assert.equal(failed.status, 502);
  assert.doesNotMatch(JSON.stringify(failed.body), /https?:/);
  failNext = false;
  await h.send(publish({ entityId: "mag7:3" }));
  const retried = h.writes.slice(writesBefore);
  assert.equal(retried.at(-1).nonce, 8, "the next send reads the chain's pending nonce again");
});

test("health reports an RPC on the wrong network as not ready and never echoes the RPC URL", async (t) => {
  const env = { SETTLEMENT_CHAIN: "base-sepolia", SETTLEMENT_RPC_URL: "https://rpc.provider.test/v2/SECRET-KEY" };
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    const { id, method } = JSON.parse(init.body);
    return Response.json({ jsonrpc: "2.0", id, result: method === "eth_chainId" ? "0x1" : "0x10" });
  });
  const wrong = await (await worker.fetch(new Request("https://relayer.test/v1/health"), env)).json();
  assert.equal(wrong.ready, false);
  assert.match(wrong.error, /chain 1, expected 84532/);
  t.mock.method(globalThis, "fetch", async () => { throw new Error("connect ECONNREFUSED https://rpc.provider.test/v2/SECRET-KEY"); });
  const down = await worker.fetch(new Request("https://relayer.test/v1/health"), env);
  assert.equal(down.status, 503);
  assert.doesNotMatch(await down.text(), /SECRET|https?:/);
});

test("the RPC endpoint: the BASE_SEPOLIA_RPC_URL secret, then the older SETTLEMENT_RPC_URL, then the chain's public RPC", async (t) => {
  const { settlementRpcSource, settlementRpcUrl } = await import("../src/rpc.ts");
  const { baseSepolia } = await import("../src/chain.ts");
  const PUBLIC = "https://sepolia.base.org";
  assert.equal(settlementRpcUrl({}, baseSepolia), PUBLIC);
  assert.equal(settlementRpcSource({}), "public");
  assert.equal(settlementRpcUrl({ BASE_SEPOLIA_RPC_URL: " https://new.provider.test/v2/KEY-ONE ", SETTLEMENT_RPC_URL: "https://old.provider.test/KEY-TWO" }, baseSepolia), "https://new.provider.test/v2/KEY-ONE");
  assert.equal(settlementRpcSource({ BASE_SEPOLIA_RPC_URL: "https://new.provider.test/v2/KEY-ONE", SETTLEMENT_RPC_URL: "https://old.provider.test/KEY-TWO" }), "BASE_SEPOLIA_RPC_URL");
  assert.equal(settlementRpcUrl({ SETTLEMENT_RPC_URL: "https://old.provider.test/KEY-TWO" }, baseSepolia), "https://old.provider.test/KEY-TWO");
  assert.equal(settlementRpcSource({ SETTLEMENT_RPC_URL: "https://old.provider.test/KEY-TWO" }), "SETTLEMENT_RPC_URL");
  assert.equal(settlementRpcUrl({ BASE_SEPOLIA_RPC_URL: "", SETTLEMENT_RPC_URL: "  " }, baseSepolia), PUBLIC);
  // A secret that is not an https URL is ignored; the log names the variable, never its value.
  const logged = [];
  t.mock.method(console, "error", (...args) => logged.push(args.join(" ")));
  for (const value of ["http://plain.provider.test/KEY-THREE", "KEY-THREE", "https://user:KEY-THREE@provider.test/", "wss://provider.test/KEY-THREE"]) {
    assert.equal(settlementRpcUrl({ BASE_SEPOLIA_RPC_URL: value }, baseSepolia), PUBLIC, value);
    assert.equal(settlementRpcSource({ BASE_SEPOLIA_RPC_URL: value }), "public", value);
  }
  assert.equal(logged.length, 4);
  assert.ok(logged.every((line) => line === "BASE_SEPOLIA_RPC_URL is set but is not an https URL; it is ignored and the public Base Sepolia RPC is used"));
});

test("health and the keeper read through the private endpoint when the secret is set, and never echo it", async (t) => {
  // Requests by host. A client of an earlier test can still be retrying in the background, so each
  // check counts the hosts it is about rather than expecting no other request at all.
  const asked = [];
  const to = (host) => asked.filter((url) => new URL(url).host === host);
  t.mock.method(globalThis, "fetch", async (url, init) => {
    asked.push(String(url));
    const { id, method } = JSON.parse(init.body);
    return Response.json({ jsonrpc: "2.0", id, result: method === "eth_chainId" ? "0x14a34" : "0x10" });
  });
  const env = { SETTLEMENT_CHAIN: "base-sepolia", BASE_SEPOLIA_RPC_URL: "https://new.provider.test/v2/SECRET-KEY", SETTLEMENT_RPC_URL: "https://old.provider.test/OLD-KEY" };
  const response = await worker.fetch(new Request("https://relayer.test/v1/health"), env);
  const text = await response.text();
  assert.equal(response.status, 200);
  assert.equal(JSON.parse(text).ready, true);
  assert.equal(JSON.parse(text).rpc, "BASE_SEPOLIA_RPC_URL");
  assert.doesNotMatch(text, /SECRET-KEY|OLD-KEY|provider\.test|https?:/);
  assert.ok(to("new.provider.test").length >= 2 && to("new.provider.test").every((url) => url === "https://new.provider.test/v2/SECRET-KEY"), "the reads went to the private endpoint");
  assert.equal(to("sepolia.base.org").length + to("old.provider.test").length, 0, "nothing went to the public RPC or the older setting");
  // Without a secret the same reads go to the chain's public RPC.
  asked.length = 0;
  const open = await (await worker.fetch(new Request("https://relayer.test/v1/health"), { SETTLEMENT_CHAIN: "base-sepolia" })).json();
  assert.equal(open.rpc, "public");
  assert.ok(to("sepolia.base.org").length >= 2);
  assert.equal(to("new.provider.test").length, 0);
  // The keeper signs through the same endpoint.
  asked.length = 0;
  const { settlementKeeperChain } = await import("../src/keeper.ts");
  const keeper = settlementKeeperChain({ KEEPER_PRIVATE_KEY: `0x${"1".repeat(64)}`, ARBITRAGE_ADDRESS: `0x${"a".repeat(40)}`, DOLLAR_ADDRESS: `0x${"b".repeat(40)}`, BASE_SEPOLIA_RPC_URL: "https://new.provider.test/v2/SECRET-KEY" });
  await keeper.dollarBalance().catch(() => {});
  assert.ok(to("new.provider.test").length >= 1 && to("new.provider.test").every((url) => url === "https://new.provider.test/v2/SECRET-KEY"));
  assert.equal(to("sepolia.base.org").length, 0);
});

// A testnet stall: the transactions sent meanwhile never reached the chain,
// some nodes kept counting them, and every later send waited behind the gap (nonce 9751, nodes at 10701).
const NETWORK_FEES = { maxFeePerGas: 24_000_001n, maxPriorityFeePerGas: 1n };

test("transactions a stall dropped are sent again from the chain's own count, outbidding copies nodes still count", async () => {
  let latest = 9751;
  const h = harness({
    getTransactionCount: async ({ blockTag }) => blockTag === "latest" ? latest : 10701,
    estimateFeesPerGas: async () => NETWORK_FEES,
    waitForTransactionReceipt: async () => { latest += 1; return { status: "success", blockNumber: 1n }; },
  });
  assert.equal((await h.send(publish({ entityId: "mag7:a" }))).body.status, "confirmed");
  assert.equal((await h.send(publish({ entityId: "mag7:b" }))).body.status, "confirmed");
  assert.deepEqual(h.writes.map((write) => write.nonce), [9751, 9752]);
  for (const write of h.writes) {
    assert.equal(write.maxPriorityFeePerGas, 2_000_000n, "double the least tip, past the 10% a node needs to replace its copy");
    assert.equal(write.maxFeePerGas, 2n * NETWORK_FEES.maxFeePerGas + 2_000_000n);
  }
});

test("when the oldest transaction ahead of the chain waits past the stall window, the queue sends again from it, paying more each time", async () => {
  let clock = 0;
  let pending = 7;
  const h = harness({
    getTransactionCount: async ({ blockTag }) => blockTag === "latest" ? 7 : pending,
    estimateFeesPerGas: async () => NETWORK_FEES,
    waitForTransactionReceipt: async () => { throw new Error("timed out"); },
  });
  h.submitter.now = () => clock;
  await h.send(publish({ entityId: "mag7:1" }));
  pending = 8;
  clock += 30_000;
  await h.send(publish({ entityId: "mag7:2" }));
  clock += 100_000;
  pending = 9;
  await h.send(publish({ entityId: "mag7:3" }));
  clock += 130_000;
  await h.send(publish({ entityId: "mag7:4" }));
  assert.deepEqual(h.writes.map((write) => write.nonce), [7, 8, 7, 7], "a slow transaction is waited for; a lost one is sent again");
  assert.equal(h.writes[0].maxFeePerGas, undefined);
  assert.equal(h.writes[1].maxFeePerGas, undefined, "within the window the next nonce pays the network's own fees");
  assert.equal(h.writes[2].maxPriorityFeePerGas, 2_000_000n);
  assert.equal(h.writes[3].maxPriorityFeePerGas, 4_000_000n);
});

// At 02:00 UTC on 7 October 2026 the MAG7 record missed its cycle: the object, evicted since the last
// cycle, had forgotten that nodes still held copies up to nonce 10715, read the pending count from a node
// that held none, and its send at 9938 reached one that did ("replacement transaction underpriced").
test("a send refused by a node that holds a copy is sent again at its nonce, paying double, within the same request", async () => {
  let latest = 9938;
  const stored = new Map();
  const h = harness({
    getTransactionCount: async () => latest,
    estimateFeesPerGas: async () => NETWORK_FEES,
    waitForTransactionReceipt: async () => { latest += 1; return { status: "success", blockNumber: 1n }; },
  }, async (args) => {
    if (args.maxPriorityFeePerGas === undefined) throw new Error("replacement transaction underpriced");
    return "0x" + "e".repeat(64);
  });
  h.submitter.state = { storage: { get: async (key) => stored.get(key), put: async (key, value) => { stored.set(key, value); } } };
  const result = await h.send(publish({ entityId: "mag7:refused" }));
  assert.equal(result.status, 200);
  assert.equal(result.body.status, "confirmed");
  assert.deepEqual(h.writes.map((write) => [write.nonce, write.maxPriorityFeePerGas]), [[9938, undefined], [9938, 2_000_000n]]);
  assert.equal(stored.get("outbidBelow"), 9939, "the nonce a node held a copy at is remembered");
});

test("an evicted object still outbids the nonces it stored, and three refusals are the caller's", async () => {
  const stored = new Map([["outbidBelow", 10715]]);
  const h = harness({
    getTransactionCount: async () => 9938,
    estimateFeesPerGas: async () => NETWORK_FEES,
  }, async () => { throw new Error("replacement transaction underpriced"); });
  h.submitter.state = { storage: { get: async (key) => stored.get(key), put: async (key, value) => { stored.set(key, value); } } };
  const result = await h.send(publish({ entityId: "mag7:held" }));
  assert.equal(result.status, 502);
  assert.deepEqual(h.writes.map((write) => [write.nonce, write.maxPriorityFeePerGas]), [[9938, 2_000_000n], [9938, 4_000_000n], [9938, 8_000_000n]],
    "every attempt outbids from the stored floor, doubling at the same nonce");
  assert.equal(stored.get("outbidBelow"), 10715);
});

test("a queue whose transactions land never outbids", async () => {
  let latest = 7;
  const h = harness({
    getTransactionCount: async () => latest,
    estimateFeesPerGas: async () => { throw new Error("fees are not read when nothing is outbid"); },
    waitForTransactionReceipt: async () => { latest += 1; return { status: "success", blockNumber: 1n }; },
  });
  for (const entityId of ["mag7:x", "mag7:y", "mag7:z"]) assert.equal((await h.send(publish({ entityId }))).status, 200);
  assert.deepEqual(h.writes.map((write) => [write.nonce, write.maxFeePerGas]), [[7, undefined], [8, undefined], [9, undefined]]);
});
