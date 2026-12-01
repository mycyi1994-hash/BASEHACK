// The one-click server quote's read of Base (lib/oneclick/server.ts `readServerQuote`), decided on
// 1 Dec 2026 by delegation: a private endpoint alone when one is set; else Base's own RPC; else the
// public fallbacks only when two endpoints on different networks agree on every read at one block
// (lib/rpc/agreement.ts). The recording is a real read of 1 Dec 2026 from bloXroute and a Pocket
// gateway (scripts/one-click-agreement-record.mjs); nothing here touches the network.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { RpcDisagreement, agreeingFetch } from "../lib/rpc/agreement.ts";
import { RPC_HOST_HEADER } from "../lib/rpc/failover.ts";
import { PUBLIC_RPC_FALLBACKS, RPC_FALLBACK_NETWORKS, agreementPair, createServerRpc, hasPrivateEndpoint } from "../lib/rpc/server.ts";
import { installRpcTransport } from "../lib/rpc/transport.ts";
import { readBasketQuote } from "../lib/oneclick/quote.ts";
import { basketLegs, legJson, oneClickConfig } from "../lib/oneclick/route.ts";
import { oneClickQuote, readServerQuote } from "../lib/oneclick/server.ts";
import { AERO_QUOTER } from "../lib/oneclick/aero.ts";

const RECORD = JSON.parse(readFileSync(new URL("../fixtures/base-tokenized-stocks/one-click-agreement.json", import.meta.url), "utf8"));
const BASE = "https://mainnet.base.org";
const [BLXR, NODIES, POCKET] = PUBLIC_RPC_FALLBACKS[8453].map(url => new URL(url).host);
const PRIVATE = "https://base-mainnet.node.example-provider.com/v2/not-a-real-key";
const LEGS = basketLegs({ kind: "mag7" }).legs;
const INPUT = { legs: LEGS, totalMicros: BigInt(RECORD.totalMicros), slippageBps: RECORD.slippageBps, now: RECORD.nowMs, listingBlockers: [] };
const BUYER = "0x00000000000000000000000000000000000b0b0b";
const clone = value => JSON.parse(JSON.stringify(value));
const key = request => JSON.stringify(request);
const quiet = () => {};

/** One network's recorded answers, by request. `change(request, response)` may alter an answer before it is served. */
function replay(host, change = null) {
  // The same request can come twice with different answers (the latest block, asked for the feeds and again for the pools): in order.
  const answers = new Map();
  for (const entry of RECORD.exchanges.filter(item => item.host === host)) answers.set(key(entry.request), [...(answers.get(key(entry.request)) ?? []), entry.response]);
  const next = new Map();
  return body => {
    const request = JSON.parse(body);
    if (!Array.isArray(request) && request.method === "eth_chainId") return { jsonrpc: "2.0", id: request.id, result: "0x2105" };
    const recorded = answers.get(key(request));
    if (!recorded) return null;
    const turn = next.get(key(request)) ?? 0;
    next.set(key(request), turn + 1);
    const answer = recorded[Math.min(turn, recorded.length - 1)];
    const served = clone(answer);
    return change ? change(request, served) ?? served : served;
  };
}
const respond = (payload, host) => payload === null
  ? new Response(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32000, message: "not recorded" } }), { status: 500 })
  : new Response(JSON.stringify(payload), { status: 200, headers: { "Content-Type": "application/json", [RPC_HOST_HEADER]: host } });
/** A side of an agreement straight from the recording. */
const side = (host, change = null) => { const answer = replay(host, change); return { network: RPC_FALLBACK_NETWORKS[host], fetch: async (_input, init) => respond(answer(init.body), host) }; };

/** The Worker's real endpoint list over a fake network: `routes` maps an endpoint's host to what it answers; `asked` lists who was called. */
function serverTransport(env, routes) {
  const asked = [];
  const fetcher = async (input, init) => {
    const host = new URL(typeof input === "string" ? input : input.url).host;
    asked.push(host);
    const route = routes[host];
    if (!route) return new Response("rate limited", { status: 429 });
    return respond(route(init.body), host);
  };
  return { transport: createServerRpc(env, { fetch: fetcher, log: quiet }), asked };
}
const changeCall = (matches, edit) => (request, response) => {
  const calls = Array.isArray(request) ? request : [request];
  for (const call of calls) {
    if (!matches(call)) continue;
    const entry = Array.isArray(response) ? response.find(item => item.id === call.id) : response;
    edit(entry);
    return response;
  }
  return response;
};
const isQuoterCall = call => call.method === "eth_call" && call.params[0].to.toLowerCase() === AERO_QUOTER.toLowerCase();
const flipLastDigit = entry => { entry.result = `${entry.result.slice(0, -1)}${entry.result.endsWith("0") ? "1" : "0"}`; };

function memoryDb() {
  const rows = new Map();
  return { rows, prepare(query) { return { bind: (...values) => ({
    run: async () => { if (/^INSERT/.test(query)) { const by = values.length === 3 ? BigInt(values[1]) : 1n; rows.set(values[0], (BigInt(rows.get(values[0]) ?? "0") + by).toString()); } return {}; },
    first: async () => (rows.has(values[0]) ? { value: rows.get(values[0]) } : null),
  }) }; } };
}

test("the recording: two endpoints on different networks answered every pinned read of one quote identically", () => {
  assert.deepEqual(RECORD.sides, [{ host: BLXR, network: "bloxroute" }, { host: NODIES, network: "pocket" }]);
  assert.equal(RECORD.quote.sessionOpen, true);
  assert.deepEqual(RECORD.quote.blockers, []);
  assert.equal(RECORD.quote.legs.length, 7);
  assert.ok(RECORD.compared >= 60, `${RECORD.compared} reads compared`);
  // The second network was never asked which block is the latest, and no request reads at "latest".
  const second = RECORD.exchanges.filter(entry => entry.host === NODIES).flatMap(entry => [entry.request].flat());
  assert.ok(second.every(call => call.method !== "eth_blockNumber"));
  for (const call of RECORD.exchanges.flatMap(entry => [entry.request].flat())) assert.doesNotMatch(JSON.stringify(call.params), /latest|pending|safe|finalized/, call.method);
});

test("agree → quote: the reader's quote through the agreement equals the recorded one, and the quote's block hash was compared", async () => {
  const agreement = agreeingFetch(side(BLXR), side(NODIES));
  const quote = await readBasketQuote({ ...INPUT, fetcher: agreement.fetch });
  assert.equal(quote.blockNumber, RECORD.quote.blockNumber);
  assert.deepEqual(quote.legs.map(legJson), RECORD.quote.legs);
  assert.deepEqual(quote.blockers, []);
  assert.equal(agreement.compared(), RECORD.compared);
  assert.match(agreement.blocks.get(`0x${quote.blockNumber.toString(16)}`), /^0x[0-9a-f]{64}$/);
  assert.deepEqual(agreement.hosts(), [BLXR, NODIES]);
});

test("differ in one leg → nothing: a single different quoter answer, pool read, block hash or revert on the second network stops the quote", async () => {
  const through = change => readBasketQuote({ ...INPUT, fetcher: agreeingFetch(side(BLXR), side(NODIES, change)).fetch });
  // One leg's quoter answer, one unit different.
  await assert.rejects(through(changeCall(isQuoterCall, flipLastDigit)), error => error instanceof RpcDisagreement && /bloxroute and pocket\) disagree on eth_call at block \d+: the returned data differs/.test(error.message));
  // Any other pinned call (the first eth_call of the read: a feed).
  await assert.rejects(through(changeCall(call => call.method === "eth_call", flipLastDigit)), /disagree on eth_call/);
  // The same block number with another hash: a different chain history.
  await assert.rejects(through(changeCall(call => call.method === "eth_getBlockByNumber", entry => { entry.result.hash = `0x${"ab".repeat(32)}`; })), /disagree on eth_getBlockByNumber at block \d+: the block's hash differs/);
  // One network reverts where the other answers.
  await assert.rejects(through(changeCall(isQuoterCall, entry => { delete entry.result; entry.error = { code: 3, message: "execution reverted" }; })), /Only one of two RPC networks|returned an error/);
  // And the same in the other direction: the first network is the one that differs.
  await assert.rejects(readBasketQuote({ ...INPUT, fetcher: agreeingFetch(side(BLXR, changeCall(isQuoterCall, flipLastDigit)), side(NODIES)).fetch }), /disagree on eth_call/);
  // No message carries a URL.
  await through(changeCall(isQuoterCall, flipLastDigit)).catch(error => assert.doesNotMatch(error.message, /https?:|blxrbdn|nodies/));
});

test("only one network answering → nothing: a second network that never has the block is asked again, then the read stops", async () => {
  let asked = 0;
  const waits = [];
  const silent = { network: "pocket", fetch: async () => { asked += 1; return new Response(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32000, message: "header not found" } }), { status: 503 }); } };
  const agreement = agreeingFetch(side(BLXR), silent, { attempts: 3, wait: async ms => { waits.push(ms); } });
  await assert.rejects(readBasketQuote({ ...INPUT, fetcher: agreement.fetch }), error => error instanceof RpcDisagreement && /Only one of two RPC networks \(bloxroute and pocket\) answered/.test(error.message));
  assert.equal(asked, 3);
  assert.deepEqual(waits, [400, 400]);
  // A second network one block behind catches up on the next ask.
  let late = 0;
  const base = replay(NODIES);
  const behind = { network: "pocket", fetch: async (_input, init) => { late += 1; return late === 2 ? new Response(JSON.stringify([{ jsonrpc: "2.0", id: 0, result: null }]), { status: 200 }) : respond(base(init.body), NODIES); } };
  const quote = await readBasketQuote({ ...INPUT, fetcher: agreeingFetch(side(BLXR), behind, { wait: async () => {} }).fetch });
  assert.equal(quote.blockNumber, RECORD.quote.blockNumber);
});

test("same-network pair → refused: two Pocket gateways are one witness, and a read that is not pinned to a block cannot be compared", async () => {
  assert.throws(() => agreeingFetch(side(NODIES), { ...side(NODIES), network: "pocket" }), error => error instanceof RpcDisagreement && /must be on different networks \(both are pocket\)/.test(error.message));
  assert.throws(() => agreeingFetch({ network: "", fetch }, { network: "pocket", fetch }), RpcDisagreement);
  assert.equal(RPC_FALLBACK_NETWORKS[NODIES], RPC_FALLBACK_NETWORKS[POCKET]);
  assert.notEqual(RPC_FALLBACK_NETWORKS[BLXR], RPC_FALLBACK_NETWORKS[NODIES]);
  // Every pinned fallback of Base has a network name, so none is silently left out of or let into a pair.
  for (const url of PUBLIC_RPC_FALLBACKS[8453]) assert.ok(RPC_FALLBACK_NETWORKS[new URL(url).host], url);

  // The Worker's own list gives bloXroute against Pocket (either gateway), never Pocket against Pocket.
  const { transport, asked } = serverTransport({}, { [BLXR]: replay(BLXR), [NODIES]: replay(NODIES), [POCKET]: replay(NODIES) });
  const pair = agreementPair(transport, 8453);
  assert.deepEqual(pair.map(entry => entry.network), ["bloxroute", "pocket"]);
  await pair[0].fetch(BASE, { method: "POST", body: key(RECORD.exchanges[0].request) });
  assert.deepEqual([...new Set(asked)], [BLXR]);
  asked.length = 0;
  await pair[1].fetch(BASE, { method: "POST", body: key(RECORD.exchanges.find(entry => entry.host === NODIES).request) });
  assert.deepEqual([...new Set(asked)], [NODIES]);
  // With only the two Pocket gateways known, or one network, there is no pair at all.
  assert.equal(agreementPair(transport, 8453, { [NODIES]: "pocket", [POCKET]: "pocket" }), null);
  assert.equal(agreementPair(transport, 8453, { [BLXR]: "bloxroute" }), null);
  assert.equal(agreementPair(transport, 84532), null);

  // "latest", a log query and a transaction are refused before anything is sent.
  let sent = 0;
  const counting = host => ({ network: RPC_FALLBACK_NETWORKS[host], fetch: async () => { sent += 1; return respond({}, host); } });
  const { fetch: strict } = agreeingFetch(counting(BLXR), counting(NODIES));
  const post = body => strict(BASE, { method: "POST", body: JSON.stringify(body) });
  await assert.rejects(post({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to: AERO_QUOTER, data: "0x" }, "latest"] }), /eth_call is not a read at a block number/);
  await assert.rejects(post([{ jsonrpc: "2.0", id: 1, method: "eth_getLogs", params: [{}] }]), /eth_getLogs is not a read at a block number/);
  await assert.rejects(post({ jsonrpc: "2.0", id: 1, method: "eth_sendRawTransaction", params: ["0x00"] }), RpcDisagreement);
  assert.equal(sent, 0);
});

test("private endpoint set → used alone as before: the operator's endpoint, then Base's own RPC, and never a third party", async () => {
  const privateHost = new URL(PRIVATE).host;
  const answering = serverTransport({ BASE_MAINNET_RPC_URL: PRIVATE }, { [privateHost]: replay(BLXR), [BLXR]: replay(BLXR), [NODIES]: replay(NODIES) });
  assert.equal(hasPrivateEndpoint(answering.transport, 8453), true);
  const quote = await readServerQuote(INPUT, answering.transport, quiet);
  assert.deepEqual(quote.legs.map(legJson), RECORD.quote.legs);
  assert.deepEqual(quote.source, { mode: "own", hosts: ["private:example-provider.com"] });
  assert.deepEqual([...new Set(answering.asked)], [privateHost]);

  // The private endpoint down: Base's own RPC, as before.
  const second = serverTransport({ BASE_MAINNET_RPC_URL: PRIVATE }, { "mainnet.base.org": replay(BLXR), [BLXR]: replay(BLXR), [NODIES]: replay(NODIES) });
  assert.deepEqual((await readServerQuote(INPUT, second.transport, quiet)).source, { mode: "own", hosts: ["mainnet.base.org"] });
  assert.ok(!second.asked.includes(BLXR) && !second.asked.includes(NODIES));

  // Both down: no quote, and the fallbacks are still never asked, although they would agree.
  const down = serverTransport({ BASE_MAINNET_RPC_URL: PRIVATE }, { [BLXR]: replay(BLXR), [NODIES]: replay(NODIES) });
  const waited = [];
  const realSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (run, ms, ...rest) => { waited.push(ms); return realSetTimeout(run, 0, ...rest); };
  try { await assert.rejects(readServerQuote(INPUT, down.transport, quiet), /rate limit/i); } finally { globalThis.setTimeout = realSetTimeout; }
  assert.deepEqual([...new Set(down.asked)].sort(), ["mainnet.base.org", privateHost].sort());
});

test("no private endpoint: Base's own RPC alone while it answers; when it refuses, the two networks, and the answer says which", async () => {
  const own = serverTransport({}, { "mainnet.base.org": replay(BLXR), [BLXR]: replay(BLXR), [NODIES]: replay(NODIES) });
  assert.equal(hasPrivateEndpoint(own.transport, 8453), false);
  assert.deepEqual((await readServerQuote(INPUT, own.transport, quiet)).source, { mode: "own", hosts: ["mainnet.base.org"] });
  assert.deepEqual([...new Set(own.asked)], ["mainnet.base.org"]);

  // Base's own RPC refuses the Worker (HTTP 429): one try, no pause, then bloXroute and Pocket together.
  const lines = [];
  const refused = serverTransport({}, { [BLXR]: replay(BLXR), [NODIES]: replay(NODIES), [POCKET]: replay(NODIES) });
  const quote = await readServerQuote(INPUT, refused.transport, line => lines.push(line));
  assert.deepEqual(quote.legs.map(legJson), RECORD.quote.legs);
  assert.deepEqual(quote.source, { mode: "agreement", hosts: [BLXR, NODIES] });
  assert.equal(refused.asked.filter(host => host === "mainnet.base.org").length, 1, "Base's own RPC is tried once");
  assert.ok(!refused.asked.includes(POCKET), "the second Pocket gateway is only the first one's stand-in");
  assert.match(lines.at(-1), new RegExp(`bloxroute and pocket agreed on ${RECORD.compared} reads at block ${RECORD.quote.blockNumber}`));

  // The first Pocket gateway down: the other Pocket gateway is the witness; bloXroute is still one side.
  const standIn = serverTransport({}, { [BLXR]: replay(BLXR), [POCKET]: replay(NODIES) });
  assert.deepEqual((await readServerQuote(INPUT, standIn.transport, quiet)).source, { mode: "agreement", hosts: [BLXR, POCKET] });

  // bloXroute down: the two Pocket gateways are never a pair.
  const pocketOnly = serverTransport({}, { [NODIES]: replay(NODIES), [POCKET]: replay(NODIES) });
  await assert.rejects(readServerQuote(INPUT, pocketOnly.transport, quiet));
  // Pocket down: bloXroute alone is not enough.
  const blxrOnly = serverTransport({}, { [BLXR]: replay(BLXR) });
  await assert.rejects(readServerQuote(INPUT, blxrOnly.transport, quiet), /Only one of two RPC networks/);
});

test("the route: an agreed quote prepares the calls and names both endpoints; a disagreement answers 503 and counts nothing against the wallet", async () => {
  const config = oneClickConfig({ ONE_CLICK_BUY_ENABLED: "true" });
  const sign = { target: { kind: "mag7" }, usd: 25, address: BUYER, attested: true, intent: "sign" };
  const deps = db => ({ db, config, visitor: "198.51.100.9", now: new Date(RECORD.nowMs), listing: async () => ({ blockers: [] }) });
  const realWarn = console.warn;
  console.warn = quiet;
  try {
    const agreed = serverTransport({}, { [BLXR]: replay(BLXR), [NODIES]: replay(NODIES) });
    installRpcTransport(agreed.transport);
    const db = memoryDb();
    const response = await oneClickQuote(sign, deps(db));
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body.quote.rpc, { mode: "agreement", hosts: [BLXR, NODIES] });
    assert.equal(body.quote.blockNumber, RECORD.quote.blockNumber);
    assert.equal(body.calls.length, 8);
    assert.equal(db.rows.get(`oneclick:wallet:${new Date(RECORD.nowMs).toISOString().slice(0, 10)}:${BUYER}`), "25000000");
    // The caps and the slippage are what they were.
    assert.deepEqual([config.maxOrderUsd, config.dailyUsd, config.maxSlippageBps], [25, 50, 50]);
    assert.equal((await oneClickQuote({ ...sign, usd: 26 }, deps(memoryDb()))).status, 409);

    const differing = serverTransport({}, { [BLXR]: replay(BLXR), [NODIES]: replay(NODIES, changeCall(isQuoterCall, flipLastDigit)) });
    installRpcTransport(differing.transport);
    const refusedDb = memoryDb();
    const refused = await oneClickQuote(sign, deps(refusedDb));
    assert.equal(refused.status, 503);
    const refusal = await refused.json();
    assert.equal(refusal.code, "unavailable");
    assert.match(refusal.error, /^Base could not be read: Two RPC networks \(bloxroute and pocket\) disagree on eth_call at block \d+/);
    assert.equal(refusal.calls, undefined);
    assert.ok(![...refusedDb.rows.keys()].some(row => row.startsWith("oneclick:wallet:")), "nothing counted for the wallet");

    // Only one network: 503 too, for a preview as well.
    installRpcTransport(serverTransport({}, { [BLXR]: replay(BLXR) }).transport);
    assert.equal((await oneClickQuote({ ...sign, intent: "preview" }, deps(memoryDb()))).status, 503);
  } finally {
    installRpcTransport(null);
    console.warn = realWarn;
  }
});
