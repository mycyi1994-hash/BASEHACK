import "./fixtures/deployment.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { env } from "cloudflare:workers";
import { EngineRepository } from "../lib/engine/repository.ts";
import { runEngineCycle } from "../lib/engine/runner.ts";
import { jsonError } from "../lib/engine/api-helpers.ts";
import { fetchXStockQuotes } from "../lib/xstocks/prices.ts";
import { constituentsWithAddresses } from "../lib/xstocks/basket.ts";
import { baseMarket } from "./fixtures/base-market.mjs";
import { runXStocksCycle, STATE_BASKET, STATE_CONFIRMED, STATE_DOCUMENT_PREFIX, STATE_HISTORY, STATE_LATEST } from "../lib/xstocks/cycle.ts";
import { STATE_SERIES } from "../lib/xstocks/series.ts";
import { GET as marketGET } from "../app/api/market/route.ts";
import { GET as portfolioGET } from "../app/api/portfolio/route.ts";
import { GET as healthGET } from "../app/api/health/route.ts";
import { GET as xstocksGET } from "../app/api/xstocks/route.ts";

function database() {
  const sql = new DatabaseSync(":memory:");
  sql.exec(readFileSync(new URL("../drizzle/0000_giant_speedball.sql", import.meta.url), "utf8"));
  const db = { readOnly: false, prepare(query) {
    if (this.readOnly && !/^\s*SELECT/i.test(query)) throw Error("Unexpected write on a read-only request");
    const prepared = sql.prepare(query);
    let args = [];
    return {
      bind(...values) { args = values; return this; },
      async first() { return prepared.get(...args) ?? null; },
      async all() { return { results: prepared.all(...args) }; },
      async run() { return { success: true, meta: { changes: prepared.run(...args).changes } }; },
    };
  }, async batch(statements) { return Promise.all(statements.map((s) => s.run())); } };
  return { db, sql, changes: () => Number(sql.prepare("SELECT total_changes() n").get().n) };
}

test("seed is retryable and writes nothing once the same catalog is initialized", async () => {
  const { db, sql, changes } = database();
  try {
    const repo = new EngineRepository(db);
    await repo.seed();
    assert.equal((await repo.listProducts()).length, 4);
    const before = changes();
    await repo.seed();
    assert.equal(changes(), before);
  } finally { sql.close(); }
});

test("public market, portfolio and health GETs work with database writes disabled", async (t) => {
  const { db, sql } = database();
  try {
    await new EngineRepository(db).seed();
    db.readOnly = true;
    env.DB = db;
    env.TRADING_MODE = "paper";
    t.mock.method(globalThis, "fetch", async (_url, init) => Response.json({ result: JSON.parse(init.body).method === "eth_chainId" ? "0x14a34" : "0x123" }));
    const market = await marketGET();
    assert.equal(market.status, 200, await market.text());
    const portfolio = await portfolioGET(new Request("https://test/api/portfolio"));
    assert.equal(portfolio.status, 200);
    assert.deepEqual((await portfolio.json()).positions, []);
    assert.equal((await healthGET()).status, 200);
  } finally { delete env.DB; delete env.TRADING_MODE; sql.close(); }
});

test("the public health check reports an RPC failure without its error text", async (t) => {
  const { db, sql } = database();
  try {
    await new EngineRepository(db).seed();
    env.DB = db;
    env.SETTLEMENT_RPC_URL = "https://rpc.example.test/v1/secret-provider-key";
    t.mock.method(console, "error", () => {});
    t.mock.method(globalThis, "fetch", async () => { throw new TypeError("request to https://rpc.example.test/v1/secret-provider-key failed"); });
    const response = await healthGET();
    const body = await response.text();
    assert.equal(response.status, 503);
    assert.doesNotMatch(body, /secret-provider-key|rpc\.example/);
    assert.equal(JSON.parse(body).settlement.connected, false);
  } finally { delete env.DB; delete env.SETTLEMENT_RPC_URL; sql.close(); }
});

test("a cycle that is not due performs no writes or outbound requests", async (t) => {
  const { db, sql, changes } = database();
  try {
    await new EngineRepository(db).setState("last_cycle", "{}");
    db.readOnly = true;
    t.mock.method(globalThis, "fetch", () => { throw Error("Unexpected network request"); });
    const before = changes();
    assert.equal((await runEngineCycle({ DB: db }, "request")).skipped, true);
    assert.equal(changes(), before);
  } finally { sql.close(); }
});

test("unchanged candles consume no additional writes", async () => {
  const { db, sql, changes } = database();
  try {
    const repo = new EngineRepository(db);
    await repo.seed();
    const candles = new Map([["BTC", [{ symbol: "BTC", candleDate: "2026-09-23", openKrw: 1, highKrw: 2, lowKrw: 1, closeKrw: 2, volumeKrw: 9, source: "test" }]]]);
    await repo.saveCandles(candles);
    const before = changes();
    await repo.saveCandles(candles);
    assert.equal(changes(), before);
  } finally { sql.close(); }
});

test("the public proof API reports a registry read failure without its error text", async (t) => {
  const { db, sql } = database();
  try {
    db.readOnly = true;
    env.DB = db;
    env.NAV_REGISTRY_ADDRESS = "0x" + "b".repeat(40);
    env.SETTLEMENT_RPC_URL = "https://rpc.example.test/v1/secret-provider-key";
    const logged = [];
    t.mock.method(console, "error", (...args) => logged.push(args.join(" ")));
    t.mock.method(globalThis, "fetch", async () => { throw new TypeError("request to https://rpc.example.test/v1/secret-provider-key failed"); });
    const response = await xstocksGET();
    const body = await response.text();
    assert.equal(response.status, 200);
    assert.doesNotMatch(body, /secret-provider-key|rpc\.example|request to/);
    assert.equal(JSON.parse(body).onchainError, "The chain read is unavailable.");
    assert.ok(logged.some((line) => line.includes("registry read failed")));
    assert.ok(logged.every((line) => !line.includes("secret-provider-key")));
  } finally { delete env.DB; delete env.NAV_REGISTRY_ADDRESS; delete env.SETTLEMENT_RPC_URL; sql.close(); }
});

test("the public proof API returns the stored NAV series without writing", async (t) => {
  const { db, sql } = database();
  try {
    await new EngineRepository(db).setState(STATE_SERIES, JSON.stringify({ v: 1, points: [[1790000000, "98000000"], [1790000300, "98100000"]] }));
    db.readOnly = true;
    env.DB = db;
    t.mock.method(globalThis, "fetch", async () => { throw new TypeError("offline"); });
    t.mock.method(console, "error", () => {});
    const body = await (await xstocksGET()).json();
    assert.deepEqual(body.series, [[1790000000, "98000000"], [1790000300, "98100000"]]);
    assert.equal(body.seriesCount, 2);
  } finally { delete env.DB; sql.close(); }
});

test("proof API recovers the current chain document after rolling history has expired", async (t) => {
  const { db, sql } = database();
  try {
    const hash = "0x" + "a".repeat(64);
    const document = { asOf: "2026-09-23T12:00:00Z", navPerShareMicros: "99999999", holdingsHash: hash, canonical: "{\"preserved\":true}", status: "queued", txHash: null, error: null };
    await new EngineRepository(db).setState(STATE_DOCUMENT_PREFIX + hash, JSON.stringify(document));
    db.readOnly = true;
    env.DB = db;
    env.NAV_REGISTRY_ADDRESS = "0x" + "b".repeat(40);
    const word = (value) => BigInt(value).toString(16).padStart(64, "0");
    t.mock.method(globalThis, "fetch", async () => Response.json({ result: "0x" + word(99999999) + word(0) + hash.slice(2) + word(1790164800) + word(1790164801) }));
    const response = await xstocksGET();
    assert.equal(response.status, 200);
    assert.equal((await response.json()).history[0].canonical, document.canonical);
  } finally { delete env.DB; delete env.NAV_REGISTRY_ADDRESS; sql.close(); }
});

test("quota, transient D1 and missing schema errors stay distinct", async () => {
  const quota = jsonError(new Error("D1_ERROR: daily write limit exceeded"));
  assert.equal(quota.status, 503);
  assert.equal((await quota.json()).code, "DATABASE_CAPACITY");
  assert.equal((await jsonError(new Error("D1_ERROR: database unavailable")).json()).code, "DATABASE_UNAVAILABLE");
  assert.equal((await jsonError(new Error("D1_ERROR: no such table: products")).json()).code, "DATABASE_SCHEMA_MISSING");
});

test("feed and API timeouts are bounded and reported, never thrown", async () => {
  const signals = [];
  const timeout = await fetchXStockQuotes(constituentsWithAddresses(), async (_url, init) => {
    signals.push(init.signal);
    throw new DOMException("Timed out", "TimeoutError");
  });
  assert.ok(signals.length >= 2 && signals.every((signal) => signal instanceof AbortSignal), "every request carries a timeout");
  assert.equal(timeout.quotes.size, 0);
  assert.match(timeout.warnings.join(" "), /NAV feeds on Base unreadable: Timed out/);
  assert.match(timeout.blockers.join(" "), /API unavailable \(Timed out\)/);
  const serverError = await fetchXStockQuotes(constituentsWithAddresses(), baseMarket({ rpc: () => { throw new Error("boom"); }, api: () => new Response("unavailable", { status: 503 }) }).fetcher).catch((error) => error);
  assert.ok(!(serverError instanceof Error), "a failing RPC answer is a warning, not an exception");
});

test("repeated failed publications retain the last confirmed composition, and an API rate limit pauses pricing", async (t) => {
  const rows = new Map();
  const repo = { async getState(key) { return rows.has(key) ? { value: rows.get(key) } : null; }, async setState(key, value) { rows.set(key, value); }, async saveSettlement() {}, async deleteStatesWithPrefix(prefix, keep) { for (const key of [...rows.keys()]) if (key.startsWith(prefix) && !keep.includes(key)) rows.delete(key); } };
  // Monday 30 Nov 2026, 10:00 New York, on a mocked clock so the provider's wait and the cycle agree.
  const now = "2026-11-30T15:00:00.000Z";
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(now) });
  let blockTime = now;
  const market = (options = {}) => baseMarket({ blockTime: () => blockTime, updatedAt: "2026-11-30T14:30:00.000Z", ...options });
  t.mock.method(globalThis, "fetch", market().fetcher);
  let confirmed = true;
  const settlement = { async settle() { assert.ok(rows.has(STATE_HISTORY), "document must exist before NAV broadcast"); return { status: confirmed ? "confirmed" : "failed", txHash: confirmed ? "0xabc" : null, error: confirmed ? null : "unavailable" }; } };
  const first = await runXStocksCycle({}, repo, settlement, now);
  assert.equal(first.navsPublished, 1);
  const lastGood = rows.get(STATE_CONFIRMED);
  const basket = rows.get(STATE_BASKET);
  confirmed = false;
  for (let i = 1; i <= 14; i++) {
    blockTime = new Date(Date.parse(now) + i * 1000).toISOString();
    const result = await runXStocksCycle({}, repo, settlement, blockTime);
    assert.equal(result.navsPublished, 0);
  }
  assert.equal(rows.get(STATE_CONFIRMED), lastGood);
  assert.equal(rows.get(STATE_BASKET), basket);
  const limited = market({ api: () => new Response("rate limited", { status: 429 }) });
  t.mock.method(globalThis, "fetch", limited.fetcher);
  await runXStocksCycle({}, repo, settlement, now);
  assert.equal(JSON.parse(rows.get(STATE_LATEST)).status, "priced");
  assert.match(JSON.parse(rows.get(STATE_LATEST)).blockers.join(" "), /HTTP 429: rate limited; waiting 2 minutes/);
  assert.equal(rows.get(STATE_CONFIRMED), lastGood);
  assert.equal(rows.get(STATE_BASKET), basket);
  t.mock.method(globalThis, "fetch", () => { throw Error("Cooldown should prevent requests"); });
  const cooldown = await runXStocksCycle({}, repo, settlement, now);
  assert.match(cooldown.warnings[0], /cooldown/);
  const retryAt = Date.parse(JSON.parse(rows.get(STATE_LATEST)).retryAt);
  assert.equal(retryAt, Date.parse(now) + 2 * 60_000);
  // A cycle that starts within a minute of the retry time asks again instead of waiting another five minutes.
  const resumed = market();
  t.mock.method(globalThis, "fetch", resumed.fetcher);
  blockTime = new Date(retryAt - 30_000).toISOString();
  const result = await runXStocksCycle({}, repo, settlement, blockTime);
  assert.ok(resumed.calls.api > 0, "the API is asked again");
  assert.ok(!result.warnings.some((warning) => /cooldown/.test(warning)));
});
