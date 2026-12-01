import "./fixtures/deployment.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { env } from "cloudflare:workers";
import { createRpcFailover, judgeAnswer, traceRpc, RPC_CHAIN_HEADER, RPC_COOLDOWN_MS, RPC_HOST_HEADER, RPC_RANK_HEADER, RPC_WRONG_CHAIN_COOLDOWN_MS } from "../lib/rpc/failover.ts";
import { createServerRpc, installServerRpc, privateEndpoint, PUBLIC_RPC_FALLBACKS, serverRpcChains, uninstallServerRpc } from "../lib/rpc/server.ts";
import { installedRpcTransport, rpcFetch } from "../lib/rpc/transport.ts";
import { batch, headBlock } from "../lib/stocks/mainnet.ts";
import { fundRpc } from "../lib/stocks/fund.ts";
import { readChainlinkPrices } from "../lib/stocks/chainlink-prices.ts";
import { checkFeedSource } from "../lib/stocks/feed-source.ts";
import { runStocksCycle, STATE_HISTORY, STATE_LATEST } from "../lib/stocks/cycle.ts";
import { faucetSender } from "../lib/faucet.ts";
import { clearReadCache } from "../lib/read-cache.ts";
import { GET as gaugeGET } from "../app/api/v1/mag7/dex-gauge/route.ts";
import { GET as healthGET } from "../app/api/health/route.ts";
import { oneClickQuote } from "../lib/oneclick/server.ts";
import { oneClickConfig } from "../lib/oneclick/route.ts";
import { AERO_QUOTER, AERO_SWAP_ROUTER } from "../lib/oneclick/aero.ts";
import { POOL_FACTORY, STOCK_POOLS } from "../lib/stocks/pool-prices.ts";
import { baseMarket, word } from "./fixtures/base-market.mjs";

const REFUSALS = JSON.parse(readFileSync(new URL("../fixtures/base-tokenized-stocks/rpc-refusals.json", import.meta.url), "utf8"));
const EGRESS = JSON.parse(readFileSync(new URL("../fixtures/base-tokenized-stocks/rpc-cloudflare-egress.json", import.meta.url), "utf8"));
const BASE = "https://mainnet.base.org";
const SEPOLIA = "https://sepolia.base.org";
const A = { url: "https://a.rpc.test", label: "a.rpc.test" };
const B = { url: "https://b.rpc.test", label: "b.rpc.test" };
const C = { url: "https://c.rpc.test", label: "c.rpc.test" };
const chain = (endpoints, extra = {}) => ({ chainId: 8453, name: "Base", publicUrl: BASE, endpoints, ...extra });
const post = (body) => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const CALLS = [{ jsonrpc: "2.0", id: 0, method: "eth_blockNumber", params: [] }, { jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to: "0x" + "1".repeat(40), data: "0x313ce567" }, "latest"] }];

/** An endpoint that answers every call, the chain check with `chainId`. */
const node = (chainId = "0x2105", result = "0x06") => async (_url, init) => {
  const body = JSON.parse(init.body);
  const one = (call) => ({ jsonrpc: "2.0", id: call.id, result: call.method === "eth_chainId" ? chainId : result });
  return Response.json(Array.isArray(body) ? body.map(one) : one(body));
};
/** Passes the chain check, then gives `answer(init)` to everything else. */
const afterCheck = (answer, chainId = "0x2105") => async (url, init) => {
  const body = JSON.parse(init.body);
  if (!Array.isArray(body) && body.method === "eth_chainId") return Response.json({ jsonrpc: "2.0", id: body.id, result: chainId });
  return answer(url, init);
};
const replay = (entry) => async () => new Response(typeof entry.body === "string" ? entry.body : JSON.stringify(entry.body), { status: entry.status });
/** The -32007 refusal of https://mainnet.base.org, inside an HTTP 200 batch (fixtures/base-tokenized-stocks/README.md). */
const baseOrgLimit = async (_url, init) => Response.json(JSON.parse(init.body).map((call) => ({ jsonrpc: "2.0", id: call.id, error: { code: -32007, message: "25/second request limit reached" } })));

/** A network of named hosts; `seen` lists "host method" for every request that left. */
function network(routes) {
  const seen = [];
  const fetcher = async (input, init) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(init.body) : null;
    seen.push(`${new URL(url).host} ${body ? (Array.isArray(body) ? body.map((call) => call.method).join("+") : body.method) : "GET"}`);
    const route = routes[new URL(url).host];
    if (!route) throw new TypeError(`request to ${url} failed`);
    return route(url, init);
  };
  return { seen, fetch: fetcher, hosts: () => seen.map((line) => line.split(" ")[0]) };
}
const quiet = () => { const lines = []; return { lines, log: (line) => lines.push(line) }; };

test("a request to the chain's public URL is served by the first endpoint; others are never contacted", async () => {
  const net = network({ "a.rpc.test": node(), "b.rpc.test": node() });
  const rpc = createRpcFailover([chain([A, B])], { fetch: net.fetch, ...quiet() });
  const response = await rpc.fetch(BASE, post(CALLS));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get(RPC_HOST_HEADER), "a.rpc.test");
  assert.equal(response.headers.get(RPC_RANK_HEADER), "0");
  assert.equal(response.headers.get(RPC_CHAIN_HEADER), "8453");
  assert.deepEqual((await response.json()).map((entry) => entry.id), [0, 1]);
  // The chain check once, then the request; a second request needs no second check.
  await rpc.fetch(BASE, post(CALLS));
  assert.deepEqual(net.seen, ["a.rpc.test eth_chainId", "a.rpc.test eth_blockNumber+eth_call", "a.rpc.test eth_blockNumber+eth_call"]);
});

test("requests to any other URL pass through untouched", async () => {
  const net = network({ "api.coinbase.com": async () => Response.json({ tokens: [] }), "a.rpc.test": node() });
  const rpc = createRpcFailover([chain([A])], { fetch: net.fetch, ...quiet() });
  const response = await rpc.fetch("https://api.coinbase.com/v1/tokenized-stocks");
  assert.deepEqual(await response.json(), { tokens: [] });
  assert.equal(response.headers.get(RPC_HOST_HEADER), null);
  assert.deepEqual(net.seen, ["api.coinbase.com GET"]);
});

test("failover order: a rate-limited endpoint is followed by the next in the list, in order", async () => {
  const net = network({ "a.rpc.test": afterCheck(baseOrgLimit), "b.rpc.test": afterCheck(async () => new Response("bad gateway", { status: 502 })), "c.rpc.test": node() });
  const { lines, log } = quiet();
  const rpc = createRpcFailover([chain([A, B, C])], { fetch: net.fetch, log });
  const response = await rpc.fetch(BASE, post(CALLS));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get(RPC_HOST_HEADER), "c.rpc.test");
  assert.equal(response.headers.get(RPC_RANK_HEADER), "2");
  assert.deepEqual(net.hosts(), ["a.rpc.test", "a.rpc.test", "b.rpc.test", "b.rpc.test", "c.rpc.test", "c.rpc.test"]);
  assert.deepEqual(lines, [
    "Base RPC: a.rpc.test rate limited; trying the next endpoint and leaving this one for 60 s",
    "Base RPC: b.rpc.test answered HTTP 502; trying the next endpoint and leaving this one for 60 s",
  ]);
});

test("every refusal recorded from the public endpoints moves the request on to the next endpoint", async () => {
  const refusals = [...REFUSALS.baseMainnet, ...REFUSALS.baseSepolia].filter((entry) => !(entry.status === 200 && Array.isArray(entry.body) && entry.body.every((item) => "result" in item)));
  assert.ok(refusals.length >= 8, "the fixture records the refusals");
  for (const entry of refusals) {
    assert.ok(judgeAnswer(entry.status, typeof entry.body === "string" ? entry.body : JSON.stringify(entry.body), REFUSALS.request.baseMainnet), `${entry.url} is a refusal`);
    // Refused at the chain check, and refused after it: the next endpoint serves either way.
    for (const first of [replay(entry), afterCheck(replay(entry))]) {
      const net = network({ "a.rpc.test": first, "b.rpc.test": node() });
      const rpc = createRpcFailover([chain([A, B])], { fetch: net.fetch, ...quiet() });
      const response = await rpc.fetch(BASE, post(REFUSALS.request.baseMainnet));
      assert.equal(response.headers.get(RPC_HOST_HEADER), "b.rpc.test", entry.url);
      assert.equal((await response.json()).length, 3, entry.url);
    }
  }
  // The pinned endpoints' recorded answers are answers, on the right chains.
  for (const [list, request, chainId] of [[REFUSALS.baseMainnet, REFUSALS.request.baseMainnet, "0x2105"], [REFUSALS.baseSepolia, REFUSALS.request.baseSepolia, "0x14a34"]]) {
    const pinned = list.filter((entry) => entry.status === 200 && Array.isArray(entry.body) && entry.body.every((item) => "result" in item));
    const chains = serverRpcChains({}).chains.find((entry) => BigInt(entry.chainId) === BigInt(chainId));
    for (const endpoint of chains.endpoints) assert.ok(pinned.some((entry) => entry.url === endpoint.url), `${endpoint.url} was recorded answering`);
    for (const entry of pinned) {
      assert.equal(judgeAnswer(entry.status, JSON.stringify(entry.body), request), null, entry.url);
      assert.equal(entry.body.find((item) => item.id === 0).result, chainId, `${entry.url} chain id`);
    }
  }
});

test("the pinned Base fallbacks are the ones recorded answering every batch from a Worker; the refusals recorded there move on", async () => {
  const pinned = PUBLIC_RPC_FALLBACKS[8453];
  assert.equal(EGRESS.load.length, 2);
  for (const pass of EGRESS.load) {
    for (const url of pinned) assert.equal(pass.rows.find((row) => row.url === url).batchesAnswered, 8, `${url} at ${pass.at}`);
    // Base's own public RPC, and the candidates that only answer from elsewhere, refuse a Worker.
    for (const url of [BASE, "https://base-rpc.publicnode.com", "https://base.gateway.tenderly.co", "https://base.meowrpc.com"]) assert.ok(pass.rows.find((row) => row.url === url).batchesAnswered <= 2, `${url} at ${pass.at}`);
  }
  // What a Worker was answered instead (Base's RPC: HTTP 429 with a bare error object), replayed as the first endpoint.
  const refused = EGRESS.once.baseMainnet.filter((row) => row.batch.status !== 200 || !row.batch.body.startsWith("["));
  assert.ok(refused.some((row) => row.url === BASE && row.batch.status === 429 && /-32007/.test(row.batch.body)));
  for (const row of refused) {
    const net = network({ "a.rpc.test": afterCheck(async () => new Response(row.batch.body, { status: row.batch.status })), "b.rpc.test": node() });
    const rpc = createRpcFailover([chain([A, B])], { fetch: net.fetch, ...quiet() });
    assert.equal((await rpc.fetch(BASE, post(CALLS))).headers.get(RPC_HOST_HEADER), "b.rpc.test", row.url);
  }
  // Base Sepolia's three endpoints all answered a Worker with chain 84532.
  assert.deepEqual(EGRESS.once.baseSepolia.map((row) => row.url), serverRpcChains({}).chains[1].endpoints.map((endpoint) => endpoint.url));
  for (const row of EGRESS.once.baseSepolia) assert.match(row.batch.body, /"result":"0x14a34"/, row.url);
});

test("chain-id check: an endpoint on another network is never sent a request, and the check is kept for the isolate", async () => {
  let time = 1_000_000;
  const net = network({ "a.rpc.test": node("0x1"), "b.rpc.test": node("0x2105") });
  const { lines, log } = quiet();
  const rpc = createRpcFailover([chain([A, B])], { fetch: net.fetch, log, now: () => time });
  for (let index = 0; index < 3; index += 1) {
    const response = await rpc.fetch(BASE, post(CALLS));
    assert.equal(response.headers.get(RPC_HOST_HEADER), "b.rpc.test");
  }
  // A: one chain check and nothing else. B: one chain check, then the three requests.
  assert.deepEqual(net.seen, ["a.rpc.test eth_chainId", "b.rpc.test eth_chainId", "b.rpc.test eth_blockNumber+eth_call", "b.rpc.test eth_blockNumber+eth_call", "b.rpc.test eth_blockNumber+eth_call"]);
  assert.deepEqual(lines, ["Base RPC: a.rpc.test is not Base (chain 8453); trying the next endpoint and leaving this one for 600 s"]);
  // Much later it is checked again, and still never read.
  time += RPC_WRONG_CHAIN_COOLDOWN_MS + 1;
  await rpc.fetch(BASE, post(CALLS));
  assert.deepEqual(net.seen.slice(5), ["a.rpc.test eth_chainId", "b.rpc.test eth_blockNumber+eth_call"]);
  assert.ok(net.seen.every((line) => !line.startsWith("a.rpc.test eth_blockNumber")));
  // With only wrong-chain endpoints nothing is answered at all.
  const wrong = createRpcFailover([chain([A])], { fetch: network({ "a.rpc.test": node("0x14a34") }).fetch, ...quiet() });
  const refused = await wrong.fetch(BASE, post(CALLS));
  assert.equal(refused.status, 503);
  assert.match((await refused.json()).error.message, /a\.rpc\.test is not Base \(chain 8453\)/);
});

test("cool-down: a failing endpoint is left alone for a minute, then tried again; with nothing else it is still the last resort", async () => {
  let time = 5_000_000;
  let aFails = true;
  const net = network({ "a.rpc.test": afterCheck((url, init) => (aFails ? baseOrgLimit(url, init) : node()(url, init))), "b.rpc.test": node() });
  const rpc = createRpcFailover([chain([A, B])], { fetch: net.fetch, now: () => time, ...quiet() });
  assert.equal((await rpc.fetch(BASE, post(CALLS))).headers.get(RPC_HOST_HEADER), "b.rpc.test");
  const before = net.seen.length;
  // Within the cool-down A is not contacted at all.
  time += RPC_COOLDOWN_MS - 1;
  assert.equal((await rpc.fetch(BASE, post(CALLS))).headers.get(RPC_HOST_HEADER), "b.rpc.test");
  assert.deepEqual(net.seen.slice(before), ["b.rpc.test eth_blockNumber+eth_call"]);
  // After it, A is first again, and serves once it is well.
  time += 2;
  aFails = false;
  const again = await rpc.fetch(BASE, post(CALLS));
  assert.equal(again.headers.get(RPC_HOST_HEADER), "a.rpc.test");
  assert.equal(again.headers.get(RPC_RANK_HEADER), "0");

  // Every endpoint cooling down: they are still tried, in order, rather than answering nothing.
  let down = true;
  const both = network({ "a.rpc.test": afterCheck((url, init) => (down ? baseOrgLimit(url, init) : node()(url, init))), "b.rpc.test": afterCheck(baseOrgLimit) });
  const pool = createRpcFailover([chain([A, B])], { fetch: both.fetch, now: () => time, ...quiet() });
  assert.equal((await pool.fetch(BASE, post(CALLS))).status, 429);
  down = false;
  assert.equal((await pool.fetch(BASE, post(CALLS))).headers.get(RPC_HOST_HEADER), "a.rpc.test");
});

test("when every endpoint is rate limited the reader's own pause-and-retry still runs, with its message", async () => {
  const net = network({ "a.rpc.test": afterCheck(baseOrgLimit), "b.rpc.test": afterCheck(async () => new Response("slow down", { status: 429 })) });
  const rpc = createRpcFailover([chain([A, B])], { fetch: net.fetch, ...quiet() });
  const waits = [];
  await assert.rejects(batch([{ method: "eth_blockNumber", params: [] }], rpc.fetch, async (ms) => { waits.push(ms); }), /^Error: Base RPC rate limit reached; try again shortly\.$/);
  assert.deepEqual(waits, [1_100, 2_200]);
  // One batch at a time: three passes over the two endpoints, never two requests at once.
  assert.equal(net.seen.filter((line) => line.endsWith("eth_blockNumber")).length, 6);
});

test("an honest JSON-RPC error (a revert) is the answer: no failover, no cool-down", async () => {
  const revert = async (_url, init) => Response.json(JSON.parse(init.body).map((call) => (call.id === 1 ? { jsonrpc: "2.0", id: 1, error: { code: 3, message: "execution reverted" } } : { jsonrpc: "2.0", id: call.id, result: "0x10" })));
  const net = network({ "a.rpc.test": afterCheck(revert), "b.rpc.test": node() });
  const rpc = createRpcFailover([chain([A, B])], { fetch: net.fetch, ...quiet() });
  const response = await rpc.fetch(BASE, post(CALLS));
  assert.equal(response.headers.get(RPC_HOST_HEADER), "a.rpc.test");
  assert.equal((await response.json())[1].error.message, "execution reverted");
  assert.ok(net.hosts().every((host) => host === "a.rpc.test"));
  // A revert reason or a node's own gas error that happens to speak of limits is still the answer.
  for (const error of [{ code: 3, message: "execution reverted: rate limit of the vault reached" }, { code: -32000, message: "execution reverted: quota used" }, { code: -32000, message: "gas limit reached" }, { code: -32602, message: "invalid argument 0: hex string has length 2, want 40 for common.Address" }]) {
    assert.equal(judgeAnswer(200, JSON.stringify({ jsonrpc: "2.0", id: 7, error }), { jsonrpc: "2.0", id: 7, method: "eth_call", params: [] }), null, error.message);
  }
});

test("an endpoint that lacks the block or the method is skipped for that request only; if none does better its own answer is returned", async () => {
  const behind = async (_url, init) => Response.json({ jsonrpc: "2.0", id: JSON.parse(init.body).id, error: { code: -32000, message: "header not found" } });
  const unsupported = async (_url, init) => Response.json({ jsonrpc: "2.0", id: JSON.parse(init.body).id, error: { code: -32601, message: "the method eth_simulateV1 does not exist/is not available" } });
  const call = { jsonrpc: "2.0", id: 7, method: "eth_call", params: [{ to: "0x" + "1".repeat(40), data: "0x" }, "0x10"] };
  const net = network({ "a.rpc.test": afterCheck(behind), "b.rpc.test": node() });
  const { lines, log } = quiet();
  const rpc = createRpcFailover([chain([A, B])], { fetch: net.fetch, log });
  assert.equal((await rpc.fetch(BASE, post(call))).headers.get(RPC_HOST_HEADER), "b.rpc.test");
  // No cool-down: the next request starts at A again.
  assert.equal((await rpc.fetch(BASE, post(call))).headers.get(RPC_HOST_HEADER), "b.rpc.test");
  assert.deepEqual(net.seen, ["a.rpc.test eth_chainId", "a.rpc.test eth_call", "b.rpc.test eth_chainId", "b.rpc.test eth_call", "a.rpc.test eth_call", "b.rpc.test eth_call"]);
  assert.deepEqual(lines, []);
  const none = createRpcFailover([chain([A, B])], { fetch: network({ "a.rpc.test": afterCheck(unsupported), "b.rpc.test": afterCheck(unsupported) }).fetch, log });
  const response = await none.fetch(BASE, post({ jsonrpc: "2.0", id: 7, method: "eth_simulateV1", params: [] }));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get(RPC_HOST_HEADER), "a.rpc.test");
  assert.equal((await response.json()).error.code, -32601);
});

test("an endpoint that does not answer in time is passed over; the caller's own abort stops everything", async (t) => {
  const hangs = (_url, init) => new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason)));
  // Node does not stay alive for an AbortSignal.timeout alone.
  const alive = setInterval(() => {}, 5);
  t.after(() => clearInterval(alive));
  const net = network({ "a.rpc.test": afterCheck(hangs), "b.rpc.test": node() });
  const { lines, log } = quiet();
  const rpc = createRpcFailover([chain([A, B])], { fetch: net.fetch, log, attemptTimeoutMs: 30 });
  const response = await rpc.fetch(BASE, post(CALLS));
  assert.equal(response.headers.get(RPC_HOST_HEADER), "b.rpc.test");
  assert.match(lines[0], /^Base RPC: a\.rpc\.test did not answer in time;/);

  const slow = network({ "a.rpc.test": afterCheck(hangs), "b.rpc.test": node() });
  const other = createRpcFailover([chain([A, B])], { fetch: slow.fetch, ...quiet(), attemptTimeoutMs: 5_000 });
  await assert.rejects(other.fetch(BASE, { ...post(CALLS), signal: AbortSignal.timeout(30) }), (error) => error.name === "TimeoutError");
  assert.ok(slow.hosts().every((host) => host === "a.rpc.test"), "nothing was sent to the next endpoint after the caller gave up");
});

test("a transaction is sent to another endpoint only after a plain refusal, never after a timeout or a server error", async () => {
  const send = { jsonrpc: "2.0", id: 1, method: "eth_sendRawTransaction", params: ["0x02"] };
  for (const [first, expected] of [
    [async () => new Response("slow down", { status: 429 }), ["a.rpc.test", "b.rpc.test"]],
    [async () => new Response("no key", { status: 403 }), ["a.rpc.test", "b.rpc.test"]],
    [async () => new Response("bad gateway", { status: 502 }), ["a.rpc.test"]],
    [async () => { throw new TypeError("network connection lost"); }, ["a.rpc.test"]],
    [async () => new Response("<html>", { status: 200 }), ["a.rpc.test"]],
  ]) {
    const net = network({ "a.rpc.test": afterCheck(first), "b.rpc.test": node("0x2105", "0x" + "ab".repeat(32)) });
    const rpc = createRpcFailover([chain([A, B])], { fetch: net.fetch, ...quiet() });
    const response = await rpc.fetch(BASE, post(send));
    assert.deepEqual(net.seen.filter((line) => line.endsWith("eth_sendRawTransaction")).map((line) => line.split(" ")[0]), expected);
    assert.equal(response.ok, expected.length === 2);
    if (!response.ok) assert.match((await response.json()).error.message, /the transaction may have been sent, so no other endpoint was tried/);
  }
});

test("secret precedence: the private endpoint is first, then the chain's public RPC, then the pinned fallbacks", () => {
  const none = serverRpcChains({});
  assert.deepEqual(none.problems, []);
  assert.deepEqual(none.chains.map((entry) => [entry.chainId, entry.publicUrl]), [[8453, BASE], [84532, SEPOLIA]]);
  assert.deepEqual(none.chains[0].endpoints.map((endpoint) => endpoint.label), ["mainnet.base.org", "base.rpc.blxrbdn.com", "base-pokt.nodies.app", "base.api.pocket.network"]);
  assert.deepEqual(none.chains[1].endpoints.map((endpoint) => endpoint.label), ["sepolia.base.org", "base-sepolia-rpc.publicnode.com", "base-sepolia.gateway.tenderly.co"]);
  assert.deepEqual(none.chains[0].endpoints.slice(1).map((endpoint) => endpoint.url), [...PUBLIC_RPC_FALLBACKS[8453]]);

  const both = serverRpcChains({ BASE_MAINNET_RPC_URL: " https://base-mainnet.g.alchemy.com/v2/KEY-ONE ", BASE_SEPOLIA_RPC_URL: "https://api.developer.coinbase.com/rpc/v1/base-sepolia/KEY-TWO", SETTLEMENT_RPC_URL: "https://old.provider.test/KEY-THREE" });
  assert.deepEqual(both.chains[0].endpoints.map((endpoint) => endpoint.label), ["private:alchemy.com", "mainnet.base.org", "base.rpc.blxrbdn.com", "base-pokt.nodies.app", "base.api.pocket.network"]);
  assert.equal(both.chains[0].endpoints[0].url, "https://base-mainnet.g.alchemy.com/v2/KEY-ONE");
  assert.deepEqual(both.chains[1].endpoints.map((endpoint) => endpoint.label), ["private:coinbase.com", "sepolia.base.org", "base-sepolia-rpc.publicnode.com", "base-sepolia.gateway.tenderly.co"]);
  // The older name still works when the new one is unset.
  assert.equal(serverRpcChains({ SETTLEMENT_RPC_URL: "https://old.provider.test/KEY-THREE" }).chains[1].endpoints[0].label, "private:provider.test");
  // A label never carries a subdomain, a path or a query.
  assert.equal(privateEndpoint("https://my-endpoint-name.base-mainnet.quiknode.pro/TOKEN/").label, "private:quiknode.pro");
  assert.equal(privateEndpoint("https://lb.drpc.org/ogrpc?network=base&dkey=KEY").label, "private:drpc.org");
  // A secret that repeats a public endpoint is that public endpoint.
  assert.deepEqual(serverRpcChains({ BASE_MAINNET_RPC_URL: "https://mainnet.base.org/" }).chains[0].endpoints.map((endpoint) => endpoint.label), none.chains[0].endpoints.map((endpoint) => endpoint.label));
});

test("a secret that is not an https URL is ignored, and the problem names the variable without its value", () => {
  for (const value of ["http://plain.provider.test/KEY-FOUR", "KEY-FOUR", "https://user:KEY-FOUR@provider.test/", "wss://provider.test/KEY-FOUR", "https://localhost/KEY-FOUR"]) {
    assert.equal(privateEndpoint(value), null, value);
    const { chains, problems } = serverRpcChains({ BASE_MAINNET_RPC_URL: value });
    assert.equal(chains[0].endpoints[0].label, "mainnet.base.org");
    assert.deepEqual(problems, ["BASE_MAINNET_RPC_URL is set but is not an https URL; it is ignored and the public Base endpoints are used"]);
    assert.doesNotMatch(problems.join(" "), /KEY-FOUR|provider\.test/);
  }
  assert.equal(privateEndpoint(""), null);
  assert.equal(privateEndpoint(undefined), null);
});

test("the private endpoint serves first; when it fails the public list takes over and nothing names its URL", async () => {
  const secret = "https://base-mainnet.provider.test/v2/SECRET-KEY-123";
  let privateUp = true;
  const net = network({
    "base-mainnet.provider.test": (url, init) => { if (!privateUp) throw new TypeError(`request to ${url} failed, reason: getaddrinfo ENOTFOUND`); return node()(url, init); },
    "mainnet.base.org": node(),
  });
  const { lines, log } = quiet();
  const rpc = createServerRpc({ BASE_MAINNET_RPC_URL: secret }, { fetch: net.fetch, log });
  const first = await rpc.fetch(BASE, post(CALLS));
  assert.equal(first.headers.get(RPC_HOST_HEADER), "private:provider.test");
  assert.equal(first.headers.get(RPC_RANK_HEADER), "0");
  assert.deepEqual(rpc.endpoints(8453).slice(0, 2), [{ chainId: 8453, host: "private:provider.test", rank: 0 }, { chainId: 8453, host: "mainnet.base.org", rank: 1 }]);
  privateUp = false;
  const second = await rpc.fetch(BASE, post(CALLS));
  assert.equal(second.headers.get(RPC_HOST_HEADER), "mainnet.base.org");
  assert.equal(second.headers.get(RPC_RANK_HEADER), "1");
  assert.deepEqual(lines, ["Base RPC: private:provider.test could not be reached; trying the next endpoint and leaving this one for 60 s"]);
  const everything = [...lines, [...first.headers].join(" "), [...second.headers].join(" "), await first.text(), await second.text()].join("\n");
  assert.doesNotMatch(everything, /SECRET-KEY-123|\/v2\/|base-mainnet\.provider\.test|https?:/);
});

test("when nothing answers, the error names labels and reasons only: no URL, no key, no provider text", async () => {
  const secret = "https://base-mainnet.provider.test/v2/SECRET-KEY-123";
  const ankr = REFUSALS.baseMainnet.find((entry) => entry.url.includes("ankr"));
  assert.match(ankr.body.error.message, /https:\/\//, "the recorded refusal quotes a URL, as provider errors do");
  const net = network({
    "base-mainnet.provider.test": (url) => { throw new TypeError(`request to ${url} failed`); },
    "mainnet.base.org": replay(ankr),
    "base.rpc.blxrbdn.com": async () => new Response(`upstream ${secret} unavailable`, { status: 503 }),
  });
  const { lines, log } = quiet();
  const rpc = createServerRpc({ BASE_MAINNET_RPC_URL: secret }, { fetch: net.fetch, log });
  const response = await rpc.fetch(BASE, post(CALLS));
  assert.equal(response.status, 503);
  assert.equal(response.headers.get(RPC_HOST_HEADER), null);
  const body = await response.text();
  assert.equal(JSON.parse(body).error.message, "No Base RPC endpoint answered: private:provider.test could not be reached; mainnet.base.org refused the request; base.rpc.blxrbdn.com answered HTTP 503; base-pokt.nodies.app could not be reached; base.api.pocket.network could not be reached");
  assert.doesNotMatch([body, ...lines].join("\n"), /SECRET-KEY-123|\/v2\/|base-mainnet\.provider\.test|https?:|ankr|Unauthorized/);
  // A reader on top of it reports its own short message.
  await assert.rejects(headBlock(rpc.fetch), /^Error: Base RPC 503$/);
});

test("without an installed transport the readers use plain fetch; the Worker's install is kept across calls", async (t) => {
  uninstallServerRpc();
  assert.equal(installedRpcTransport(), null);
  const net = network({ "mainnet.base.org": node(), "sepolia.base.org": node("0x14a34", "0x2a") });
  t.mock.method(globalThis, "fetch", net.fetch);
  // The browser's path: straight to the URL the reader names, no chain check, no headers.
  const plain = await rpcFetch(BASE, post(CALLS));
  assert.equal(plain.headers.get(RPC_HOST_HEADER), null);
  assert.deepEqual(net.seen, ["mainnet.base.org eth_blockNumber+eth_call"]);
  try {
    const installed = installServerRpc({}, quiet());
    assert.equal(installServerRpc({}), installed, "the same settings keep the transport, its chain checks and cool-downs");
    assert.equal(installedRpcTransport(), installed);
    const served = await rpcFetch(BASE, post(CALLS));
    assert.equal(served.headers.get(RPC_HOST_HEADER), "mainnet.base.org");
    // Base Sepolia readers go through the same transport, checked against 84532.
    assert.equal(await fundRpc()("eth_getBalance", ["0x" + "1".repeat(40), "latest"]), "0x2a");
    assert.deepEqual(net.seen.slice(1), ["mainnet.base.org eth_chainId", "mainnet.base.org eth_blockNumber+eth_call", "sepolia.base.org eth_chainId", "sepolia.base.org eth_getBalance"]);
    assert.notEqual(installServerRpc({ BASE_MAINNET_RPC_URL: "https://base.provider.test/KEY" }, quiet()), installed, "changed settings build a new transport");
  } finally { uninstallServerRpc(); }
  assert.equal(installedRpcTransport(), null);
});

// ── the two-endpoint agreement rule ────────────────────────────────────────────

// Monday 30 Nov 2026, 10:00 New York: the US session is open.
const START = "2026-11-30T15:00:00.000Z";
const FEED_TIME = "2026-11-30T14:30:00.000Z";
const market = (options = {}) => baseMarket({ updatedAt: FEED_TIME, blockTime: START, ...options });
/** A public endpoint backed by the recorded Base market (which answers batches addressed to mainnet.base.org). */
const marketNode = (base) => afterCheck((_url, init) => base.fetcher(BASE, init));
const limited = afterCheck(async (_url, init) => { const body = JSON.parse(init.body); return Array.isArray(body) ? baseOrgLimit(_url, init) : new Response("limited", { status: 429 }); });
function memoryRepo() {
  const rows = new Map();
  return {
    rows,
    async getState(key) { return rows.has(key) ? { value: rows.get(key) } : null; },
    async setState(key, value) { rows.set(key, value); },
    async saveSettlement() {},
    async deleteStatesWithPrefix(prefix, keep) { for (const key of [...rows.keys()]) if (key.startsWith(prefix) && !keep.includes(key)) rows.delete(key); },
  };
}
const confirmed = () => { const requests = []; return { requests, rpcUrl: SEPOLIA, async settle(request) { requests.push(request); return { id: "stl", payloadHash: "0x", blockNumber: null, status: "confirmed", txHash: "0x1", error: null }; } }; };
const LATEST_ROUND_DATA = "0xfeaf968c";
const roundReads = (net, host) => net.seen.filter((line) => line === `${host} ${Array(7).fill("eth_call").join("+")}`).length;

test("feeds served by the first endpoint are not read twice, and the record names that endpoint", async (t) => {
  const base = market();
  const net = network({ "mainnet.base.org": marketNode(base), "api.coinbase.com": base.fetcher });
  t.mock.method(globalThis, "fetch", net.fetch);
  const repo = memoryRepo();
  const result = await runStocksCycle({}, repo, confirmed(), START, { rpc: createServerRpc({}, quiet()) });
  assert.equal(result.navsPublished, 1);
  const latest = JSON.parse(repo.rows.get(STATE_LATEST));
  assert.deepEqual(latest.feedSource, { hosts: ["mainnet.base.org"], fallback: false, crossCheck: null });
  assert.deepEqual(JSON.parse(repo.rows.get(STATE_HISTORY))[0].feedSource, latest.feedSource);
  assert.ok(net.hosts().every((host) => host === "mainnet.base.org" || host === "api.coinbase.com" || host === "sepolia.base.org"), "no fallback was contacted");
});

test("feeds served by a fallback are read again from a second endpoint, and the record is taken when they agree", async (t) => {
  const base = market();
  const net = network({ "mainnet.base.org": limited, "base.rpc.blxrbdn.com": marketNode(base), "base-pokt.nodies.app": marketNode(market()), "api.coinbase.com": base.fetcher });
  t.mock.method(globalThis, "fetch", net.fetch);
  const repo = memoryRepo();
  try {
    // Installed, as the Worker does: the cycle finds the transport itself.
    installServerRpc({}, quiet());
    const result = await runStocksCycle({}, repo, confirmed(), START);
    assert.equal(result.navsPublished, 1);
    const latest = JSON.parse(repo.rows.get(STATE_LATEST));
    assert.deepEqual(latest.feedSource, { hosts: ["base.rpc.blxrbdn.com"], fallback: true, crossCheck: { host: "base-pokt.nodies.app", blockNumber: 0x3c5a692, agrees: true } });
    assert.deepEqual(latest.blockers, []);
    assert.deepEqual(JSON.parse(repo.rows.get(STATE_HISTORY))[0].feedSource, latest.feedSource);
    // Cheap: one batch of seven latestRoundData calls to the second endpoint.
    assert.equal(roundReads(net, "base-pokt.nodies.app"), 1);
    const second = net.seen.filter((line) => line.startsWith("base-pokt.nodies.app"));
    assert.deepEqual(second, ["base-pokt.nodies.app eth_chainId", `base-pokt.nodies.app ${Array(7).fill("eth_call").join("+")}`]);
  } finally { uninstallServerRpc(); }
});

test("a fallback whose feed rounds a second endpoint does not confirm stops the record", async (t) => {
  // The fallback reports AAPLc 0.5% higher: inside the pools' 1% tolerance, so only the second read catches it.
  const honest = market();
  const lying = market({ answers: { AAPLc: 36_012_000_000n } });
  const net = network({ "mainnet.base.org": limited, "base.rpc.blxrbdn.com": marketNode(lying), "base-pokt.nodies.app": marketNode(honest), "api.coinbase.com": honest.fetcher });
  t.mock.method(globalThis, "fetch", net.fetch);
  const repo = memoryRepo();
  const settlement = confirmed();
  const result = await runStocksCycle({}, repo, settlement, START, { rpc: createServerRpc({}, quiet()) });
  assert.equal(result.navsPublished, 0);
  assert.equal(settlement.requests.length, 0, "nothing was sent to the relayer");
  assert.equal(repo.rows.has(STATE_HISTORY), false);
  const latest = JSON.parse(repo.rows.get(STATE_LATEST));
  assert.deepEqual(latest.blockers, ["The NAV feeds read from base.rpc.blxrbdn.com, a fallback RPC, differ from base-pokt.nodies.app at Base block 63284882 (AAPLc); a record is taken only when two endpoints agree"]);
  assert.deepEqual(latest.feedSource, { hosts: ["base.rpc.blxrbdn.com"], fallback: true, crossCheck: { host: "base-pokt.nodies.app", blockNumber: 63284882, agrees: false } });
  assert.equal(latest.publication, null);
});

test("the second read: a different round or update time is a difference; no second endpoint leaves a warning", async () => {
  const served = [{ chainId: 8453, host: "base.rpc.blxrbdn.com", rank: 1 }];
  const first = market();
  const feeds = await readChainlinkPrices(first.fetcher);
  const check = (routes, options = {}) => {
    const net = network({ "mainnet.base.org": limited, ...routes });
    return checkFeedSource(feeds, served, createServerRpc({}, { fetch: net.fetch, ...quiet() }), { wait: async () => {}, ...options }).then((result) => ({ ...result, net }));
  };
  // The same answers with a later update time: not the same round data.
  const times = Object.fromEntries(feeds.prices.map((price) => [price.symbol, ["MSFTc", "TSLAc"].includes(price.symbol) ? "2026-11-30T14:45:00.000Z" : FEED_TIME]));
  const later = await check({ "base-pokt.nodies.app": marketNode(market({ updatedAt: times })) });
  assert.match(later.blockers[0], /differ from base-pokt\.nodies\.app at Base block 63284882 \(MSFTc, TSLAc\)/);
  // An answer that is not a round at all counts as a difference, not as agreement.
  const empty = await check({ "base-pokt.nodies.app": afterCheck((_url, init) => first.fetcher(BASE, init).then(async (response) => Response.json((await response.json()).map((entry) => ({ ...entry, result: "0x" })))))});
  assert.equal(empty.blockers.length, 1);
  assert.equal(empty.source.crossCheck.agrees, false);
  // The second endpoint is a block behind at first: read again after a pause, then agreed.
  let asked = 0;
  const waits = [];
  const behind = await check({ "base-pokt.nodies.app": afterCheck((_url, init) => (asked++ === 0 ? Response.json(JSON.parse(init.body).map((call) => ({ jsonrpc: "2.0", id: call.id, error: { code: -32000, message: "header not found" } }))) : first.fetcher(BASE, init))) }, { wait: async (ms) => { waits.push(ms); } });
  assert.deepEqual(behind.blockers, []);
  assert.deepEqual(behind.source.crossCheck, { host: "base-pokt.nodies.app", blockNumber: 63284882, agrees: true });
  assert.deepEqual(waits, [1_500]);
  // Every call of the second read is latestRoundData at the feeds' own block.
  const tagged = [];
  await check({ "base-pokt.nodies.app": afterCheck((_url, init) => { tagged.push(...JSON.parse(init.body)); return first.fetcher(BASE, init); }) });
  assert.equal(tagged.length, 7);
  assert.ok(tagged.every((call) => call.params[0].data === LATEST_ROUND_DATA && call.params[1] === "0x3c5a692"));
  // No other endpoint answers: the record may go ahead, and the warning names the one endpoint it rests on.
  const alone = await check({});
  assert.deepEqual(alone.blockers, []);
  assert.equal(alone.source.crossCheck, null);
  assert.match(alone.warnings[0], /^The NAV feeds were read from base\.rpc\.blxrbdn\.com, a fallback RPC, and could not be read again from a second endpoint: Base RPC (503|rate limit reached; try again shortly\.)$/);
  // The fallback itself is never asked to confirm itself.
  assert.ok(alone.net.hosts().every((host) => host !== "base.rpc.blxrbdn.com"));
  // A list with nothing but the endpoint that served: said plainly.
  const single = createRpcFailover([chain([{ url: "https://base.rpc.blxrbdn.com", label: "base.rpc.blxrbdn.com" }])], { fetch: network({}).fetch, ...quiet() });
  const lone = await checkFeedSource(feeds, [{ chainId: 8453, host: "base.rpc.blxrbdn.com", rank: 1 }], single);
  assert.deepEqual(lone.warnings, ["The NAV feeds were read from base.rpc.blxrbdn.com, a fallback RPC, and there is no second endpoint to read them from again."]);
  // Under a plain fetch nothing is known about the source, and nothing is claimed.
  assert.deepEqual(await checkFeedSource(feeds, [], null), { source: null, blockers: [], warnings: [] });
});

test("a trace notes each endpoint once, and nothing under a plain fetch", async () => {
  const net = network({ "a.rpc.test": afterCheck(baseOrgLimit), "b.rpc.test": node(), "plain.test": async () => Response.json({}) });
  const rpc = createRpcFailover([chain([A, B])], { fetch: net.fetch, ...quiet() });
  const trace = traceRpc(rpc.fetch);
  await trace.fetch(BASE, post(CALLS));
  await trace.fetch(BASE, post(CALLS));
  await trace.fetch("https://plain.test/x");
  assert.deepEqual(trace.served, [{ chainId: 8453, host: "b.rpc.test", rank: 1 }]);
  const plain = traceRpc(net.fetch);
  await plain.fetch("https://b.rpc.test", post(CALLS));
  assert.deepEqual(plain.served, []);
});

// ── the public API and the Worker's secrets ────────────────────────────────────

const schema = readFileSync(new URL("../drizzle/0000_giant_speedball.sql", import.meta.url), "utf8");
function database() {
  const sql = new DatabaseSync(":memory:");
  sql.exec(schema);
  const db = { prepare(query) {
    if (!/^\s*SELECT/i.test(query)) throw Error("Unexpected write on a read-only request");
    const prepared = sql.prepare(query);
    let args = [];
    return { bind(...values) { args = values; return this; }, async first() { return prepared.get(...args) ?? null; }, async all() { return { results: prepared.all(...args) }; }, async run() { throw Error("write"); } };
  } };
  return { db, sql };
}
const SECRET = "https://base-mainnet.provider.test/v2/SECRET-KEY-123";
const LEAK = /SECRET-KEY-123|\/v2\/|base-mainnet\.provider\.test/;

test("GET /api/v1/mag7/dex-gauge is served through a fallback when Base's public RPC refuses the Worker, and names the endpoint", async (t) => {
  clearReadCache();
  env.DB = database().db;
  const base = market();
  const net = network({ "mainnet.base.org": limited, "base.rpc.blxrbdn.com": marketNode(base) });
  t.mock.method(globalThis, "fetch", net.fetch);
  const warned = [];
  t.mock.method(console, "warn", (...args) => warned.push(args.join(" ")));
  try {
    installServerRpc({});
    const response = await gaugeGET();
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.constituents.length, 7);
    assert.deepEqual(body.rpc, { chainId: 8453, hosts: ["base.rpc.blxrbdn.com"] });
    assert.deepEqual(warned, ["Base RPC: mainnet.base.org rate limited; trying the next endpoint and leaving this one for 60 s"]);
  } finally { uninstallServerRpc(); delete env.DB; clearReadCache(); }
});

test("the gauge API with a private endpoint names it by label only, and a failure leaks neither the URL nor its key", async (t) => {
  clearReadCache();
  env.DB = database().db;
  const base = market();
  let up = true;
  const net = network({ "base-mainnet.provider.test": (url, init) => { if (!up) throw new TypeError(`request to ${url} failed`); return marketNode(base)(url, init); } });
  t.mock.method(globalThis, "fetch", net.fetch);
  const logged = [];
  t.mock.method(console, "warn", (...args) => logged.push(args.join(" ")));
  t.mock.method(console, "error", (...args) => logged.push(args.join(" ")));
  try {
    installServerRpc({ BASE_MAINNET_RPC_URL: SECRET });
    const good = await gaugeGET();
    const text = await good.text();
    assert.equal(good.status, 200);
    assert.deepEqual(JSON.parse(text).rpc, { chainId: 8453, hosts: ["private:provider.test"] });
    assert.doesNotMatch(text, LEAK);
    assert.ok(net.hosts().every((host) => host === "base-mainnet.provider.test"), "the public endpoints were not needed");

    clearReadCache();
    up = false;
    const bad = await gaugeGET();
    const failure = await bad.text();
    assert.equal(bad.status, 503);
    assert.equal(JSON.parse(failure).error, "The NAV feeds on Base could not be read: Base RPC 503");
    assert.doesNotMatch([failure, ...logged].join("\n"), LEAK);
    assert.ok(logged.some((line) => line.startsWith("Base RPC: no endpoint answered (private:provider.test could not be reached; mainnet.base.org could not be reached;")));
  } finally { uninstallServerRpc(); delete env.DB; clearReadCache(); }
});

test("GET /api/health reads Base Sepolia through the private endpoint first and reports only its label", async (t) => {
  const { db, sql } = database();
  const net = network({ "base-sepolia.provider.test": node("0x14a34", "0x123"), "sepolia.base.org": node("0x14a34", "0x456") });
  t.mock.method(globalThis, "fetch", net.fetch);
  try {
    env.DB = db;
    env.BASE_SEPOLIA_RPC_URL = "https://base-sepolia.provider.test/v2/SECRET-KEY-123";
    installServerRpc(env);
    const response = await healthGET();
    const text = await response.text();
    assert.equal(response.status, 200);
    const body = JSON.parse(text);
    assert.equal(body.settlement.connected, true);
    assert.equal(body.settlement.blockNumber, "291");
    assert.equal(body.settlement.rpcHost, "private:provider.test");
    assert.doesNotMatch(text, /SECRET-KEY-123|\/v2\/|base-sepolia\.provider\.test/);
    assert.ok(net.hosts().every((host) => host === "base-sepolia.provider.test"));
  } finally { uninstallServerRpc(); delete env.DB; delete env.BASE_SEPOLIA_RPC_URL; sql.close(); }
});

test("the faucet's sender goes through the transport, so a private Base Sepolia endpoint serves its transaction", async (t) => {
  const sent = [];
  const answer = (call) => {
    if (call.method === "eth_chainId") return "0x14a34";
    if (call.method === "eth_getTransactionCount") return "0x0";
    if (call.method === "eth_estimateGas") return "0x5208";
    if (call.method === "eth_maxPriorityFeePerGas" || call.method === "eth_gasPrice") return "0x1";
    if (call.method === "eth_getBlockByNumber") return { number: "0x1", baseFeePerGas: "0x1", timestamp: "0x1", gasLimit: "0x1c9c380", transactions: [] };
    if (call.method === "eth_sendRawTransaction") { sent.push(call.params[0]); return "0x" + "ab".repeat(32); }
    return undefined;
  };
  // Anything else (viem first asks for eth_fillTransaction) is a method this node does not serve.
  const serve = async (_url, init) => {
    const body = JSON.parse(init.body);
    const result = answer(body);
    return Response.json(result === undefined ? { jsonrpc: "2.0", id: body.id, error: { code: -32601, message: `the method ${body.method} does not exist/is not available` } } : { jsonrpc: "2.0", id: body.id, result });
  };
  const net = network({ "base-sepolia.provider.test": serve });
  t.mock.method(globalThis, "fetch", net.fetch);
  try {
    installServerRpc({ BASE_SEPOLIA_RPC_URL: "https://base-sepolia.provider.test/v2/SECRET-KEY-123" }, quiet());
    // A throwaway key made of ones: it holds nothing on any chain.
    const hash = await faucetSender("0x" + "11".repeat(32))("0x" + "22".repeat(20), 500_000_000_000_000n);
    assert.equal(hash, "0x" + "ab".repeat(32));
    assert.equal(sent.length, 1);
    assert.deepEqual(net.seen.filter((line) => line.endsWith("eth_sendRawTransaction")), ["base-sepolia.provider.test eth_sendRawTransaction"]);
  } finally { uninstallServerRpc(); }
});

// ── the one-click server quote: own endpoints only ─────────────────────────────

function memoryDb() {
  const rows = new Map();
  return { rows, prepare(query) { return { bind: (...values) => ({
    run: async () => { if (/^INSERT/.test(query)) { const by = values.length === 3 ? BigInt(values[1]) : 1n; rows.set(values[0], (BigInt(rows.get(values[0]) ?? "0") + by).toString()); } return {}; },
    first: async () => (rows.has(values[0]) ? { value: rows.get(values[0]) } : null),
  }) }; } };
}
/** The recorded market plus the router's factory, each pool's fee and a quote of one c-token unit per call. */
const quotingMarket = () => market({ rpc: (call) => {
  if (call.method !== "eth_call") return undefined;
  const { to, data } = call.params[0];
  if (to === AERO_SWAP_ROUTER) return `0x${word(POOL_FACTORY)}`;
  if (to === AERO_QUOTER) return `0x${word(1_000_000n)}${word(1n << 96n)}${word(0)}`;
  if (STOCK_POOLS.some((pool) => pool.pool === to) && data === "0xddca3f43") return `0x${word(216)}`;
  return undefined;
} });

/** The simulated market's headers carry no hash; a node of chain `seed` adds one, so two nodes can be on the same chain or on different ones. */
const onChain = (seed, node) => async (url, init) => {
  const response = await node(url, init);
  const payload = await response.clone().json().catch(() => null);
  if (!Array.isArray(payload)) return response;
  for (const entry of payload) if (entry?.result && typeof entry.result === "object" && "timestamp" in entry.result) Object.assign(entry.result, { hash: `0x${seed.repeat(32)}`, parentHash: `0x${"00".repeat(32)}` });
  return new Response(JSON.stringify(payload), { status: response.status, headers: response.headers });
};

test("the one-click server quote reads Base through the operator's own endpoint or Base's RPC; without them, only through two fallback networks that agree", async (t) => {
  const preview = { target: { kind: "mag7" }, usd: 10, intent: "preview" };
  const deps = () => ({ db: memoryDb(), config: oneClickConfig({}), visitor: "198.51.100.9", now: new Date(START), listing: async () => ({ blockers: [] }) });
  const third = ["base.rpc.blxrbdn.com", "base-pokt.nodies.app", "base.api.pocket.network"];
  // Base's RPC refuses the Worker and each fallback answers from a chain of its own (another block hash): nothing is prepared.
  const refusing = network({ "mainnet.base.org": limited, ...Object.fromEntries(third.map((host, index) => [host, onChain(["aa", "bb", "bb"][index], marketNode(quotingMarket()))])) });
  t.mock.method(globalThis, "fetch", refusing.fetch);
  try {
    const transport = installServerRpc({}, quiet());
    const response = await oneClickQuote(preview, deps());
    assert.equal(response.status, 503);
    const body = await response.json();
    assert.equal(body.code, "unavailable");
    assert.match(body.error, /^Base could not be read: Two RPC networks \(bloxroute and pocket\) disagree on eth_getBlockByNumber at block \d+: the block's hash differs\.$/);
    assert.doesNotMatch(JSON.stringify(body), LEAK);
    assert.equal(refusing.hosts().filter((host) => host === "mainnet.base.org").length, 2, "Base's own RPC: its chain check and one try, no pause-and-retry");
    assert.ok(!refusing.hosts().includes("base.api.pocket.network"), "the second Pocket gateway is not a second witness");
    // The same transport serves other readers through the fallbacks.
    assert.equal((await transport.fetch(BASE, post([{ jsonrpc: "2.0", id: 0, method: "eth_blockNumber", params: [] }]))).headers.get(RPC_HOST_HEADER), "base.rpc.blxrbdn.com");
    assert.equal((await transport.own(8453)(BASE, post([{ jsonrpc: "2.0", id: 0, method: "eth_blockNumber", params: [] }]))).status, 429);
  } finally { uninstallServerRpc(); }

  // The same refusal with bloXroute and Pocket answering from one chain: the quote, and it says who served it.
  const shared = onChain("aa", marketNode(quotingMarket()));
  const agreeing = network({ "mainnet.base.org": limited, ...Object.fromEntries(third.map((host) => [host, shared])) });
  t.mock.method(globalThis, "fetch", agreeing.fetch);
  try {
    installServerRpc({}, quiet());
    const response = await oneClickQuote(preview, deps());
    const text = await response.text();
    assert.equal(response.status, 200, text);
    assert.deepEqual(JSON.parse(text).quote.rpc, { mode: "agreement", hosts: ["base.rpc.blxrbdn.com", "base-pokt.nodies.app"] });
    assert.equal(JSON.parse(text).quote.legs.length, 7);
    assert.doesNotMatch(text, LEAK);
  } finally { uninstallServerRpc(); }

  // Tightened back: with a private endpoint set, the fallbacks are never asked, even when it and Base's RPC both refuse and the fallbacks would agree.
  const tight = network({ "base-mainnet.provider.test": limited, "mainnet.base.org": limited, ...Object.fromEntries(third.map((host) => [host, shared])) });
  t.mock.method(globalThis, "fetch", tight.fetch);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    installServerRpc({ BASE_MAINNET_RPC_URL: SECRET }, quiet());
    const pending = oneClickQuote(preview, deps());
    for (let turn = 0; turn < 40; turn += 1) { await new Promise((resolve) => setImmediate(resolve)); t.mock.timers.tick(2_500); }
    const response = await pending;
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: "Base could not be read: Base RPC rate limit reached; try again shortly.", code: "unavailable" });
    assert.ok(tight.hosts().every((host) => host === "base-mainnet.provider.test" || host === "mainnet.base.org"), "no third-party endpoint was asked");
  } finally { t.mock.timers.reset(); uninstallServerRpc(); }

  // With the private endpoint set, it serves the quote; with Base's own RPC answering, that does.
  for (const [settings, host, label] of [[{ BASE_MAINNET_RPC_URL: SECRET }, "base-mainnet.provider.test", "private:provider.test"], [{}, "mainnet.base.org", "mainnet.base.org"]]) {
    const net = network({ [host]: marketNode(quotingMarket()), ...Object.fromEntries(third.map((name) => [name, marketNode(quotingMarket())])) });
    t.mock.method(globalThis, "fetch", net.fetch);
    try {
      const transport = installServerRpc(settings, quiet());
      const response = await oneClickQuote(preview, deps());
      const text = await response.text();
      assert.equal(response.status, 200, text);
      assert.equal(JSON.parse(text).quote.legs.length, 7);
      assert.doesNotMatch(text, LEAK);
      assert.ok(net.hosts().every((name) => name === host), `only ${label} was asked`);
      assert.deepEqual(transport.endpoints(8453).filter((entry) => third.includes(entry.host)).length, 3);
    } finally { uninstallServerRpc(); }
  }
});

// ── the split between the server and the browser ───────────────────────────────

const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(new URL(`${entry.name}/`, dir)) : [new URL(entry.name, dir)]));

test("no reader in lib/ or the API routes calls a Base RPC with a bare fetch", () => {
  const root = new URL("../", import.meta.url);
  const files = ["lib/", "app/api/", "app/mcp/", "worker/"].flatMap((dir) => walk(new URL(dir, root))).filter((file) => /\.tsx?$/.test(file.pathname) && !file.pathname.includes("/lib/rpc/"));
  const bare = /typeof fetch = fetch\b|\?\? fetch\b|=> fetch\(\s*(input|url)\b|[^.\w]fetch\(\s*(rpcUrl|MAINNET|BASE_RPC_URL|FUND_DEPLOYMENT|this\.rpcUrl)/;
  // Not chain RPCs: the Coinbase Tokenized Stocks API, OpenAI and the CDP paymaster keep plain fetch.
  const allowed = new Set(["lib/stocks/coinbase-api.ts", "lib/assistant/ask.ts", "lib/paymaster/proxy.ts"]);
  const offenders = files.filter((file) => !allowed.has(file.pathname.slice(root.pathname.length)) && bare.test(readFileSync(file, "utf8"))).map((file) => file.pathname.slice(root.pathname.length));
  assert.deepEqual(offenders, []);
  assert.ok(files.length > 60);
});

test("the browser bundle carries no endpoint list and no secret name", () => {
  const assets = walk(new URL("../dist/client/", import.meta.url)).filter((file) => /\.(js|mjs|html|json)$/.test(file.pathname));
  assert.ok(assets.length > 10, "the build's client assets are there");
  // The pinned fallbacks by their exact hosts (a wallet SDK's own chain list names other publicnode endpoints).
  const hosts = Object.values(PUBLIC_RPC_FALLBACKS).flat().map((url) => new URL(url).host.replaceAll(".", "\\."));
  assert.equal(hosts.length, 5);
  const pattern = new RegExp(`${hosts.join("|")}|BASE_MAINNET_RPC_URL|BASE_SEPOLIA_RPC_URL|SETTLEMENT_RPC_URL`);
  const carrying = assets.filter((file) => pattern.test(readFileSync(file, "utf8"))).map((file) => file.pathname.split("/dist/client/")[1]);
  assert.deepEqual(carrying, []);
  // The browser still reads the public RPCs it names.
  assert.ok(assets.some((file) => readFileSync(file, "utf8").includes("https://mainnet.base.org")));
});
