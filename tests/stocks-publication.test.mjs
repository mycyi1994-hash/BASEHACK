import "./fixtures/deployment.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { SettlementClient } from "../lib/engine/settlement.ts";
import { sha256Hex } from "../lib/engine/fixed.ts";
import { MAX_COOLDOWN_MS } from "../lib/stocks/prices.ts";
import { runStocksCycle, STATE_BASKET, STATE_CONFIRMED, STATE_DOCUMENT_PREFIX, STATE_HISTORY, STATE_LATEST, STATE_REBALANCE } from "../lib/stocks/cycle.ts";
import { constituentsWithAddresses, fixBasket, serializeBasket } from "../lib/stocks/basket.ts";
import { parseComposition } from "../lib/stocks/proof.ts";
import { ANSWERS, baseMarket, registryWithCorporateActions } from "./fixtures/base-market.mjs";
import { COINBASE_STOCKS } from "../lib/stocks/constituents.ts";
import { GET_ORACLE_PARAMS, ORACLE_REGISTRY, decodeOracleParams } from "../lib/stocks/oracle-registry.ts";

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

function settlementRecorder(outcome) {
  const requests = [];
  return { requests, async settle(request) { requests.push(request); return { id: "stl", payloadHash: "0x", blockNumber: null, ...outcome(request, requests) }; } };
}

const at = (base, seconds) => new Date(Date.parse(base) + seconds * 1000).toISOString();
const confirmed = () => settlementRecorder(() => ({ status: "confirmed", txHash: "0x1", error: null }));
// Monday 30 Nov 2026, 10:00 New York: the US session is open. Feeds last moved half an hour before.
const START = "2026-11-30T15:00:00.000Z";
const FEED_TIME = "2026-11-30T14:30:00.000Z";
/** Base mainnet whose blocks are stamped at the cycle's own time. */
const market = (options = {}) => {
  let time = options.time ?? START;
  const base = baseMarket({ updatedAt: FEED_TIME, ...options, blockTime: () => time });
  return { ...base, at: (value) => { time = value; } };
};

test("in the session a record is priced from the feeds, timed at the read, and carries each feed's update time", async (t) => {
  const repo = memoryRepo();
  t.mock.method(globalThis, "fetch", market().fetcher);
  const settlement = confirmed();
  const result = await runStocksCycle({}, repo, settlement, START);
  assert.equal(result.navsPublished, 1);
  const latest = JSON.parse(repo.rows.get(STATE_LATEST));
  assert.equal(latest.status, "priced");
  assert.equal(latest.session.open, true);
  assert.deepEqual(latest.blockers, []);
  const [record] = JSON.parse(repo.rows.get(STATE_HISTORY));
  // The record's time is the block the feeds were read at, not their last update half an hour earlier.
  assert.equal(record.asOf, START);
  const doc = parseComposition(record.canonical);
  assert.equal(doc.pricingChainIndex, "8453");
  assert.equal(doc.holdings.length, 7);
  const aapl = doc.holdings.find((holding) => holding.symbol === "AAPLc");
  assert.equal(aapl.priceMicros, (ANSWERS.AAPLc / 100n).toString());
  assert.equal(aapl.feedUpdatedAt, FEED_TIME);
  assert.equal(aapl.priceTime, START);
  assert.equal(aapl.multiplier, "1.0005003893019802");
  assert.equal(aapl.feed, "0x787f13dea48db0897cbcdd985de77809d837f988");
  assert.equal(settlement.requests.find((request) => request.action === "publish_nav").effectiveAt, START);
});

test("outside the session nothing is read or recorded, and the state says when it reopens", async (t) => {
  for (const [now, reason] of [["2026-11-28T15:00:00.000Z", /it is the weekend/], ["2026-11-26T15:00:00.000Z", /NYSE holiday \(Thanksgiving Day\)/], ["2026-11-30T08:59:00.000Z", /opens at 04:00/], ["2026-12-01T01:00:00.000Z", /closed at 20:00/]]) {
    const repo = memoryRepo();
    const { fetcher, calls } = market({ time: now });
    t.mock.method(globalThis, "fetch", fetcher);
    const settlement = confirmed();
    const result = await runStocksCycle({}, repo, settlement, now);
    assert.equal(result.navsPublished, 0, now);
    assert.equal(calls.rpc + calls.api, 0, "no feed, pool or API read");
    assert.equal(settlement.requests.length, 0);
    const latest = JSON.parse(repo.rows.get(STATE_LATEST));
    assert.equal(latest.status, "market_closed");
    assert.equal(latest.session.open, false);
    assert.match(latest.blockers[0], reason);
    assert.match(latest.blockers[0], /cash orders at the fund close once the last record is an hour old/);
    assert.match(result.warnings[0], /MAG7 not published: The US stock market session is closed/);
  }
});

test("a feed silent past its heartbeat stops the record during the session", async (t) => {
  const repo = memoryRepo();
  t.mock.method(globalThis, "fetch", market({ updatedAt: { AMZNc: "2026-11-27T15:00:00.000Z" } }).fetcher);
  const settlement = confirmed();
  await runStocksCycle({}, repo, settlement, START);
  assert.equal(settlement.requests.length, 0);
  assert.match(JSON.parse(repo.rows.get(STATE_LATEST)).blockers.join(" "), /AMZNc NAV feed last updated 72\.0 hours ago, past its heartbeat/);
});

test("the Coinbase API gate stops the record on a pause, a changed multiplier, a missing token or no answer", async (t) => {
  const cases = [
    [{ list: (tokens) => tokens.map((token) => token.symbol === "METAc" ? { ...token, paused_features: ["transfer"] } : token) }, /METAc has paused features: transfer/],
    [{ list: (tokens) => tokens.map((token) => token.symbol === "AAPLc" ? { ...token, multiplier: 1.0010007 } : token) }, /AAPLc's multiplier is 1\.0010007, not the pinned/],
    [{ list: (tokens) => tokens.filter((token) => token.symbol !== "GOOGLc") }, /GOOGLc is not in Coinbase's token list/],
    [{ api: () => new Response("bad gateway", { status: 502 }) }, /Coinbase Tokenized Stocks API unavailable \(HTTP 502\); nothing is recorded until it answers/],
  ];
  for (const [options, reason] of cases) {
    const repo = memoryRepo();
    t.mock.method(globalThis, "fetch", market(options).fetcher);
    const settlement = confirmed();
    const result = await runStocksCycle({}, repo, settlement, START);
    assert.equal(result.navsPublished, 0);
    assert.equal(settlement.requests.length, 0);
    assert.equal(repo.rows.has(STATE_BASKET), false, "the basket is not fixed from a blocked cycle");
    assert.match(JSON.parse(repo.rows.get(STATE_LATEST)).blockers.join(" "), reason);
  }
});

test("a constituent paused in Coinbase's oracle registry on Base, or a registry that cannot be read, stops the record", async (t) => {
  const cases = [
    [{ paused: ["NVDAc"] }, /NVDAc is paused in Coinbase's oracle registry on Base \(block 63284882\): the NAV feed holds its last value during a corporate action/],
    [{ paused: ["AAPLc", "TSLAc"] }, /AAPLc, TSLAc are paused in Coinbase's oracle registry on Base/],
    [{ rpc: (call) => call.method === "eth_call" && call.params[0].to === ORACLE_REGISTRY ? "0x01" : undefined }, /Coinbase's oracle registry on Base could not be read at block 63284882: Coinbase's oracle registry returned no parameters for AAPLc/],
    [{ rpc: (call) => call.method === "eth_call" && call.params[0].to === ORACLE_REGISTRY ? `0x${"0".repeat(63)}1${"0".repeat(63)}2` : undefined }, /an invalid pause flag for AAPLc/],
  ];
  for (const [options, reason] of cases) {
    const repo = memoryRepo();
    t.mock.method(globalThis, "fetch", market(options).fetcher);
    const settlement = confirmed();
    const result = await runStocksCycle({}, repo, settlement, START);
    assert.equal(result.navsPublished, 0);
    assert.equal(settlement.requests.length, 0);
    assert.equal(repo.rows.has(STATE_BASKET), false, "the basket is not fixed from a blocked cycle");
    assert.match(JSON.parse(repo.rows.get(STATE_LATEST)).blockers.join(" "), reason);
  }
});

test("the registry is read at the feeds' block for every constituent, and an unpaused basket is recorded", async (t) => {
  const reads = [];
  const base = market({ rpc: (call) => { if (call.method === "eth_call" && call.params[0].to === ORACLE_REGISTRY) reads.push(call); return undefined; } });
  t.mock.method(globalThis, "fetch", base.fetcher);
  const result = await runStocksCycle({}, memoryRepo(), confirmed(), START);
  assert.equal(result.navsPublished, 1);
  assert.equal(reads.length, 7);
  assert.ok(reads.every((call) => call.params[1] === "0x3c5a692" && call.params[0].data.startsWith(GET_ORACLE_PARAMS)));
  assert.deepEqual(reads.map((call) => `0x${call.params[0].data.slice(-40)}`), COINBASE_STOCKS.map((stock) => stock.token));
});

test("a publication whose outcome was unknown is asked about again with the same key and recorded as confirmed", async (t) => {
  const repo = memoryRepo();
  const base = market();
  t.mock.method(globalThis, "fetch", base.fetcher);
  let answer = { status: "queued", txHash: null, error: "Settlement relayer no answer in time; the result will be checked again" };
  const settlement = settlementRecorder(() => answer);
  await runStocksCycle({}, repo, settlement, START);
  const [first] = JSON.parse(repo.rows.get(STATE_HISTORY));
  assert.equal(first.status, "queued");
  assert.equal(repo.rows.has(STATE_CONFIRMED), false);

  answer = { status: "confirmed", txHash: `0x${"ab".repeat(32)}`, error: null };
  base.at(at(START, 300));
  await runStocksCycle({}, repo, settlement, at(START, 300));
  const asked = settlement.requests.filter((request) => request.entityId === `mag7:${START}`);
  assert.equal(asked.length, 2, "the unresolved publication was asked about again");
  assert.deepEqual(asked[1], asked[0], "with the identical request, so the relayer's idempotency key matches");
  const reconciled = JSON.parse(repo.rows.get(STATE_HISTORY)).find((entry) => entry.asOf === START);
  assert.equal(reconciled.status, "confirmed");
  assert.equal(reconciled.txHash, `0x${"ab".repeat(32)}`);
  assert.equal(JSON.parse(repo.rows.get(`${STATE_DOCUMENT_PREFIX}${reconciled.holdingsHash}`)).status, "confirmed");
  assert.equal(JSON.parse(repo.rows.get(STATE_CONFIRMED)).asOf, at(START, 300), "the newer confirmed publication stays the confirmed record");
});

test("a relayer 5xx or silence is retryable, a 409 is final, and error text never carries a URL", async (t) => {
  const client = new SettlementClient({ SETTLEMENT_RELAYER_URL: "https://relayer.test", SETTLEMENT_RELAYER_TOKEN: "token" });
  const request = { entityType: "nav", entityId: "mag7:2026-09-24T10:00:00.000Z", action: "publish_nav", productId: "mag7", navPerShareMicros: "1", holdingsHash: `0x${"a".repeat(64)}`, effectiveAt: "2026-09-24T10:00:00.000Z" };
  t.mock.method(globalThis, "fetch", async () => Response.json({ error: "RPC https://rpc.provider.test/v2/SECRET-KEY failed", code: "submission_failed" }, { status: 502 }));
  const transient = await client.settle(request);
  assert.equal(transient.status, "queued");
  assert.doesNotMatch(transient.error, /SECRET|https?:/);
  t.mock.method(globalThis, "fetch", async () => Response.json({ error: "An equal or newer snapshot exists", code: "stale_publication" }, { status: 409 }));
  assert.equal((await client.settle(request)).status, "failed");
  t.mock.method(globalThis, "fetch", async () => { throw new DOMException("The operation was aborted due to timeout", "TimeoutError"); });
  const silent = await client.settle(request);
  assert.equal(silent.status, "queued");
  assert.match(silent.error, /checked again/);
});

test("an API rate limit pauses pricing for at most an hour, and an older unbounded wait is ignored", async (t) => {
  const limitedRepo = memoryRepo();
  t.mock.method(globalThis, "fetch", market({ api: () => new Response("slow down", { status: 429, headers: { "Retry-After": "31536000" } }) }).fetcher);
  const before = Date.now();
  await runStocksCycle({}, limitedRepo, confirmed(), START);
  const limited = JSON.parse(limitedRepo.rows.get(STATE_LATEST));
  assert.ok(Date.parse(limited.retryAt) - before <= MAX_COOLDOWN_MS + 1000);
  assert.match(limited.blockers.join(" "), /HTTP 429: rate limited/);

  const repo = memoryRepo();
  repo.rows.set(STATE_LATEST, JSON.stringify({ evaluatedAt: START, retryAt: "2099-10-21T07:28:00.000Z", status: "awaiting_prices", blockers: [], warnings: [] }));
  const { fetcher, calls } = market();
  t.mock.method(globalThis, "fetch", fetcher);
  const result = await runStocksCycle({}, repo, confirmed(), at(START, 300));
  assert.ok(calls.api > 0, "the far-future wait did not stop pricing");
  assert.equal(result.navsPublished, 1);
});

test("a new quarter re-fixes at the prevailing NAV and publishes rebalance evidence anyone can recompute", async (t) => {
  const repo = memoryRepo();
  const constituents = constituentsWithAddresses();
  const prices = new Map(constituents.map((item) => [item.symbol, ANSWERS[item.symbol] / 100n]));
  repo.rows.set(STATE_BASKET, serializeBasket(fixBasket(constituents, prices, 98_000_000n, "2026-09-24T14:00:00.000Z")));
  t.mock.method(globalThis, "fetch", market().fetcher);
  const settlement = confirmed();
  await runStocksCycle({}, repo, settlement, START);
  const evidence = JSON.parse(repo.rows.get(STATE_REBALANCE));
  assert.equal(evidence.status, "confirmed");
  assert.equal(evidence.fixedAt, START);
  assert.equal(await sha256Hex(evidence.canonical), evidence.holdingsHash);
  assert.equal(settlement.requests.find((request) => request.action === "publish_rebalance").holdingsHash, evidence.holdingsHash);
  const nav = BigInt(JSON.parse(repo.rows.get(STATE_HISTORY))[0].navPerShareMicros);
  assert.ok(nav <= 98_000_000n && 98_000_000n - nav < 20n,  `NAV moved to ${nav} across the re-fixing (two roundings, at most a micro per holding each)`);
  for (const holding of JSON.parse(evidence.canonical).holdings) assert.equal(holding.address, holding.address.toLowerCase());
});

test("stored report documents are pruned to the listed publications and the confirmed one", async (t) => {
  const repo = memoryRepo();
  const base = market();
  t.mock.method(globalThis, "fetch", base.fetcher);
  let cycle = 0;
  const settlement = settlementRecorder(() => ({ status: cycle === 0 ? "confirmed" : "failed", txHash: cycle === 0 ? "0x1" : null, error: cycle === 0 ? null : "rejected" }));
  for (; cycle < 20; cycle += 1) {
    base.at(at(START, cycle * 300));
    await runStocksCycle({}, repo, settlement, at(START, cycle * 300));
  }
  const documents = [...repo.rows.keys()].filter((key) => key.startsWith(STATE_DOCUMENT_PREFIX));
  assert.ok(documents.length <= 13, `${documents.length} documents kept`);
  const kept = JSON.parse(repo.rows.get(STATE_CONFIRMED));
  assert.equal(kept.asOf, START);
  assert.ok(repo.rows.has(`${STATE_DOCUMENT_PREFIX}${kept.holdingsHash}`), "the confirmed record's document is kept after rotating out of history");
});

test("a read no newer than the last record is not sent, and each publication keeps its calculation time", async (t) => {
  const repo = memoryRepo();
  t.mock.method(globalThis, "fetch", market().fetcher);
  const settlement = confirmed();
  await runStocksCycle({}, repo, settlement, START);
  const [first] = JSON.parse(repo.rows.get(STATE_HISTORY));
  assert.equal(first.asOf, START);
  assert.equal(first.calculatedAt, START);
  const navsBefore = settlement.requests.filter((request) => request.action === "publish_nav").length;
  // The RPC still serves the same block five minutes later: the registry would refuse an equal time.
  const result = await runStocksCycle({}, repo, settlement, at(START, 300));
  assert.equal(settlement.requests.filter((request) => request.action === "publish_nav").length, navsBefore);
  assert.ok(result.warnings.some((warning) => /No price is newer than the last NAV record/.test(warning)));
});

test("a block more than ten minutes behind the cycle is not recorded, with the reason", async (t) => {
  const repo = memoryRepo();
  t.mock.method(globalThis, "fetch", market({ time: at(START, -11 * 60) }).fetcher);
  const result = await runStocksCycle({}, repo, confirmed(), START);
  assert.equal(result.navsPublished, 0);
  assert.match(JSON.parse(repo.rows.get(STATE_LATEST)).blockers.join(" "), /AAPLc price is 11 minutes old/);
});

test("a cycle that loses its lease while waiting for prices stops before writing", async (t) => {
  const repo = memoryRepo();
  t.mock.method(globalThis, "fetch", market().fetcher);
  const settlement = confirmed();
  const result = await runStocksCycle({}, repo, settlement, START, { renewLease: async () => false });
  assert.equal(result.navsPublished, 0);
  assert.equal(settlement.requests.length, 0);
  assert.match(result.warnings.join(" "), /lease lost while waiting for prices/);
  assert.equal(repo.rows.get(STATE_LATEST), undefined);
});

test("the oracle registry's answers decode as recorded on Base mainnet, and anything else is refused", async () => {
  const { readFileSync } = await import("node:fs");
  const recorded = registryWithCorporateActions(JSON.parse(readFileSync(new URL("../fixtures/base-tokenized-stocks/oracle-registry-read.json", import.meta.url), "utf8")));
  assert.equal(recorded.registry.toLowerCase(), ORACLE_REGISTRY);
  const params = recorded.calls.filter((call) => call.label.endsWith("registry.getOracleParams(token)"));
  assert.equal(params.length, 7);
  for (const call of params) {
    const [symbol] = call.label.split(" ");
    const stock = COINBASE_STOCKS.find((entry) => entry.symbol === symbol);
    assert.equal(call.request.params[0].data, `${GET_ORACLE_PARAMS}${stock.token.slice(2).padStart(64, "0")}`);
    const decoded = decodeOracleParams(call.response.result, symbol);
    assert.deepEqual(decoded, { multiplierWad: BigInt(call.decoded.multiplierWad), paused: false });
    // The registry's multiplier is the token's own multiplier(), read at the same block.
    assert.equal(recorded.calls.find((entry) => entry.label === `${symbol} token.multiplier()`).decoded.multiplierWad, call.decoded.multiplierWad);
    // And the API's decimal multiplier pinned in code, which JSON gives to about 16 decimals.
    const [whole, fraction = ""] = stock.multiplier.split(".");
    const pinnedWad = BigInt(whole) * 10n ** 18n + BigInt(fraction.padEnd(18, "0").slice(0, 18));
    const gap = decoded.multiplierWad - pinnedWad;
    assert.ok(gap > -1000n && gap < 1000n, `${symbol}: registry ${decoded.multiplierWad}, pinned ${stock.multiplier}`);
  }
  assert.ok(recorded.calls.find((call) => call.label.includes("USDC")).response.error, "a token with no multiplier() reverts");
  assert.throws(() => decodeOracleParams("0x01", "X"), /no parameters/);
  assert.throws(() => decodeOracleParams(`0x${"0".repeat(64)}${"0".repeat(63)}2`, "X"), /invalid pause flag/);
  assert.deepEqual(decodeOracleParams(`0x${"0".repeat(63)}1${"0".repeat(63)}1`, "X"), { multiplierWad: 1n, paused: true });
});
