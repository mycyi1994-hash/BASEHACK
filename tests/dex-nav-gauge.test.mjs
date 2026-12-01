import "./fixtures/deployment.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { env } from "cloudflare:workers";
import { dexNavGauge, frozenLabel, gaugeUnitsOf, readDexNavGauge } from "../lib/stocks/dex-nav-gauge.ts";
import { fixBasket, serializeBasket, WAD } from "../lib/stocks/basket.ts";
import { STATE_BASKET } from "../lib/stocks/cycle.ts";
import { COINBASE_STOCKS } from "../lib/stocks/constituents.ts";
import { STOCK_POOLS } from "../lib/stocks/pool-prices.ts";
import { clearReadCache } from "../lib/read-cache.ts";
import { GET } from "../app/api/v1/mag7/dex-gauge/route.ts";
import { OPENAPI } from "../app/api/v1/openapi.json/route.ts";
import { schemaErrors } from "./openapi-check.mjs";
import { ANSWERS, baseMarket, SQRT_PRICES, UPDATED_AT, word } from "./fixtures/base-market.mjs";

// The pools' recorded slot0 (28 Nov 2026) as dollars per whole c-token, computed independently in
// tests/pool-prices.test.mjs, and the feeds' recorded answers in micros.
const POOL_MICROS = { AAPLc: 358813373n, MSFTc: 494700165n, NVDAc: 148271113n, AMZNc: 254346007n, METAc: 626075016n, TSLAc: 398526130n, GOOGLc: 275000735n };
const FEED_MICROS = Object.fromEntries(Object.entries(ANSWERS).map(([symbol, answer]) => [symbol, answer / 100n]));
// Monday 30 Nov 2026 10:00 New York (session open) and Saturday 28 Nov 2026 01:28 New York (closed).
const OPEN = "2026-11-30T15:00:00.000Z";
const CLOSED = "2026-11-28T06:28:45.000Z";

/** The recorded slot0 of every pinned pool, the recorded feed answers and their recorded update times. */
const recorded = (extra = {}) => baseMarket({
  updatedAt: UPDATED_AT,
  rpc: (call) => {
    if (call.method === "eth_call" && call.params[0].data === "0x3850c7bd") {
      const pool = STOCK_POOLS.find((entry) => entry.pool === call.params[0].to);
      if (pool) return `0x${word(SQRT_PRICES[pool.symbol])}${word(0).repeat(5)}`;
    }
    return extra.rpc?.(call);
  },
  ...extra.options,
});
const units = () => {
  const basket = fixBasket(COINBASE_STOCKS.map((stock) => ({ symbol: stock.symbol, address: stock.token })), new Map(Object.entries(FEED_MICROS)), 100_000_000n, "2026-10-01T13:30:00.000Z");
  return { basket, units: gaugeUnitsOf(basket) };
};
const expectedBps = (pool, feed) => Number(((pool - feed) * 1_000_000n) / feed) / 100;

test("each constituent's pool is set against its feed, and the basket's units are valued at both", async () => {
  const { basket, units: fixing } = units();
  const gauge = await readDexNavGauge(fixing, { fetcher: recorded().fetcher, now: () => Date.parse(OPEN) });
  assert.equal(gauge.state, "live");
  assert.equal(gauge.frozenSince, null);
  assert.deepEqual(gauge.rows.map((row) => row.symbol), COINBASE_STOCKS.map((stock) => stock.symbol));
  for (const row of gauge.rows) {
    assert.equal(row.poolMicros, POOL_MICROS[row.symbol].toString(), `${row.symbol} pool`);
    assert.equal(row.navMicros, FEED_MICROS[row.symbol].toString(), `${row.symbol} feed`);
    assert.equal(row.gapBps, expectedBps(POOL_MICROS[row.symbol], FEED_MICROS[row.symbol]), `${row.symbol} gap`);
    assert.equal(row.feedUpdatedAt, UPDATED_AT[row.symbol]);
  }
  // AAPLc: the pool at 358.81 against the feed at 358.33, 13.52 bps above (docs/BASE_PLAN.md §1).
  assert.equal(gauge.rows[0].gapBps, 13.52);
  // Σ units × price with the NAV's integer rounding, computed here on its own.
  const nav = basket.holdings.reduce((sum, holding) => sum + (holding.unitsWad * FEED_MICROS[holding.symbol]) / WAD, 0n);
  const dex = basket.holdings.reduce((sum, holding) => sum + (holding.unitsWad * POOL_MICROS[holding.symbol]) / WAD, 0n);
  assert.equal(gauge.basket.state, "live");
  assert.equal(gauge.basket.navMicros, nav.toString());
  assert.equal(gauge.basket.dexMicros, dex.toString());
  assert.equal(gauge.basket.gapBps, expectedBps(dex, nav));
  assert.equal(gauge.basket.unitsFixedAt, "2026-10-01T13:30:00.000Z");
  assert.ok(Math.abs(gauge.basket.gapBps) < 100, "the recorded pools agree with the feeds within the 1% tolerance");
});

test("outside the US session the gap is still shown, marked frozen since the latest feed update", async () => {
  const gauge = await readDexNavGauge(units().units, { fetcher: recorded().fetcher, now: () => Date.parse(CLOSED) });
  assert.equal(gauge.state, "frozen");
  assert.equal(gauge.session.open, false);
  assert.equal(gauge.session.reason, "weekend");
  // The latest of the recorded updates: TSLA's, Fri 27 Nov 2026.
  const latest = Object.entries(UPDATED_AT).filter(([symbol]) => COINBASE_STOCKS.some((stock) => stock.symbol === symbol)).map(([, at]) => at).sort().at(-1);
  assert.equal(gauge.frozenSince, latest);
  assert.equal(gauge.basket.state, "frozen");
  assert.equal(gauge.rows.length, 7);
  assert.equal(frozenLabel(gauge.frozenSince), `NAV feed frozen since ${latest} (US market closed)`);
});

test("an unreadable pool or feed makes the gauge unavailable with the reason; no units leave only the basket unavailable", async () => {
  const elsewhere = `0x${word("0x" + "9".repeat(40))}`;
  const movedPool = recorded({ rpc: (call) => call.method === "eth_call" && call.params[0].to === STOCK_POOLS[1].pool && call.params[0].data === "0xd21220a7" ? elsewhere : undefined });
  const pools = await readDexNavGauge(null, { fetcher: movedPool.fetcher, now: () => Date.parse(OPEN) });
  assert.deepEqual(pools, { state: "unavailable", reason: "The Base pools could not be read: The MSFTc pool holds other tokens." });
  const down = await readDexNavGauge(null, { fetcher: async () => new Response("bad gateway", { status: 502 }), now: () => Date.parse(OPEN) });
  assert.deepEqual(down, { state: "unavailable", reason: "The NAV feeds on Base could not be read: Base RPC 502" });
  const noUnits = await readDexNavGauge(null, { fetcher: recorded().fetcher, now: () => Date.parse(OPEN) });
  assert.equal(noUnits.state, "live");
  assert.equal(noUnits.rows.length, 7);
  assert.equal(noUnits.basket.state, "unavailable");
  assert.match(noUnits.basket.reason, /No MAG7 basket has been fixed yet/);
  // A basket holding a token with no pinned pool is not valued against these pools.
  const feeds = { blockNumber: 1, blockTime: OPEN, prices: COINBASE_STOCKS.map((stock) => ({ symbol: stock.symbol, token: stock.token, feed: stock.feed, description: stock.description, roundId: "1", answer: "1", priceMicros: FEED_MICROS[stock.symbol].toString(), updatedAt: OPEN })) };
  const poolRead = { blockNumber: 1, blockTime: OPEN, prices: STOCK_POOLS.map((pool) => ({ symbol: pool.symbol, token: pool.token, pool: pool.pool, stable: "USDC", priceMicros: POOL_MICROS[pool.symbol].toString() })) };
  const other = dexNavGauge(feeds, poolRead, { fixedAt: OPEN, holdings: [{ symbol: "ORCLc", address: "0x" + "1".repeat(40), unitsWad: WAD }] }, OPEN);
  assert.equal(other.basket.state, "unavailable");
  assert.match(other.basket.reason, /ORCLc, which has no pinned Base pool/);
});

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

test("GET /api/v1/mag7/dex-gauge serves the gauge to any origin with the basket's fixing, and never writes", async (t) => {
  clearReadCache();
  const { db, sql } = database();
  const { basket } = units();
  sql.prepare("INSERT INTO engine_state (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)").run(STATE_BASKET, serializeBasket(basket));
  env.DB = db;
  t.mock.method(globalThis, "fetch", recorded().fetcher);
  const response = await GET();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  const body = await response.json();
  assert.deepEqual(schemaErrors(body, OPENAPI.paths["/api/v1/mag7/dex-gauge"].get.responses[200].content["application/json"].schema), []);
  assert.equal(body.constituents.length, 7);
  assert.equal(body.constituents[0].poolUsd, "358.813373");
  assert.equal(body.constituents[0].navUsd, "358.328714");
  assert.ok(["live", "frozen"].includes(body.state));
  assert.equal(body.label === null, body.state === "live");
  assert.equal(body.basket.state, body.state);
  assert.match(body.basket.dexUsd, /^\d+\.\d{6}$/);
  assert.equal(body.stale, false);
});

test("GET /api/v1/mag7/dex-gauge answers 503 with the reason when the pools cannot be read", async (t) => {
  clearReadCache();
  env.DB = database().db;
  const broken = recorded({ rpc: (call) => call.method === "eth_call" && call.params[0].to === STOCK_POOLS[0].pool && call.params[0].data === "0x0dfe1681" ? `0x${word("0x" + "9".repeat(40))}` : undefined });
  t.mock.method(globalThis, "fetch", broken.fetcher);
  t.mock.method(console, "error", () => {});
  const response = await GET();
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "The Base pools could not be read: The AAPLc pool holds other tokens.", code: "gauge_unavailable", state: "unavailable" });
});

test("on a weeknight the gauge says the US session is closed and the feeds are live, not frozen", async () => {
  assert.equal(frozenLabel("2026-12-01T02:10:00.000Z", undefined, true), "US session closed; feeds live (24/5), last update 2026-12-01T02:10:00.000Z");
  assert.equal(frozenLabel("2026-11-27T19:27:40.000Z"), "NAV feed frozen since 2026-11-27T19:27:40.000Z (US market closed)");
});
