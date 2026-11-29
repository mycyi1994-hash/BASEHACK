import "./fixtures/deployment.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  COINBASE_API_URL, COINBASE_LISTING_TTL_MS, coinbaseListingGate, publisherListingGate, readNavFeeds, readTokenList,
} from "../lib/stocks/coinbase-api.ts";
import { COINBASE_STOCKS } from "../lib/stocks/constituents.ts";
import { MULTIPLIER_TOLERANCE_WAD, multiplierToWad, oracleRegistryGate } from "../lib/stocks/oracle-registry.ts";
import { fetchStockQuotes } from "../lib/stocks/prices.ts";
import { constituentsWithAddresses } from "../lib/stocks/basket.ts";
import { runStocksCycle, STATE_LATEST, STATE_LISTING } from "../lib/stocks/cycle.ts";
import { legsRegistryGate } from "../lib/oneclick/quote.ts";
import { baseMarket, LIST, NAV_FEEDS, REGISTRY_MULTIPLIERS, word } from "./fixtures/base-market.mjs";
import { GET_ORACLE_PARAMS, ORACLE_REGISTRY } from "../lib/stocks/oracle-registry.ts";

const PROBE = JSON.parse(readFileSync(new URL("../fixtures/base-tokenized-stocks/api-load-probe.json", import.meta.url), "utf8"));
const METADATA = JSON.parse(readFileSync(new URL("../fixtures/base-tokenized-stocks/metadata-AAPLc.json", import.meta.url), "utf8"));

const NOW = Date.parse("2026-11-30T15:00:00.000Z");
const edit = (symbol, change) => (tokens) => tokens.map((token) => token.symbol === symbol ? change(token) : token);
/** A market whose API requests are logged by kind. */
function logged(options = {}) {
  const market = baseMarket(options);
  const urls = [];
  const fetcher = (url, init) => { if (String(url).startsWith(COINBASE_API_URL)) urls.push(String(url).endsWith("/nav-feeds") ? "nav-feeds" : "list"); return market.fetcher(url, init); };
  return { fetcher, urls, count: (kind) => urls.filter((entry) => entry === kind).length };
}
function memoryCache(initial = null) {
  const store = { value: initial, reads: 0, writes: [] };
  return { store, read: async () => { store.reads += 1; return store.value; }, write: async (value) => { store.writes.push(value); store.value = value; } };
}

test("what the API offers besides the list, as recorded: nothing smaller carries the gate's fields, and nothing is conditional", () => {
  // GET /metadata/{ticker}: the address and the symbol, but no multiplier, decimals or pause.
  assert.equal(METADATA.symbol, "AAPLc");
  assert.equal(METADATA.contract_address.toLowerCase(), COINBASE_STOCKS[0].token);
  for (const field of ["multiplier", "decimals", "paused_features"]) assert.equal(field in METADATA, false, field);
  assert.deepEqual(PROBE.metadata.fields, Object.keys(METADATA));
  // GET /total-supply/{address}: a bare number.
  assert.match(PROBE.totalSupply.body, /^\d+(\.\d+)?$/);
  // The list: about a megabyte for 435 tokens, with the fields the gate reads; no validator, so no conditional request.
  assert.equal(PROBE.list.tokens, LIST.tokens.length);
  assert.ok(PROBE.list.bytes > 1_000_000);
  for (const field of ["contract_address", "symbol", "decimals", "multiplier"]) assert.ok(PROBE.list.fields.includes(field), field);
  assert.equal(PROBE.list.etag, null);
  assert.equal(PROBE.list.lastModified, null);
  for (const attempt of PROBE.conditional) { assert.equal(attempt.status, 200, attempt.header); assert.ok(attempt.bytes > 1_000_000); }
  assert.equal(PROBE.head.status, 404);
  // Every filter tried is ignored: the default first page of 100 comes back.
  for (const attempt of PROBE.filters) assert.equal(attempt.tokens, 100, attempt.query);
  assert.ok(PROBE.navFeeds.bytes < 2_500);
});

test("without a cache the publisher's gate reads both endpoints every time and agrees with the plain gate", async () => {
  const market = logged();
  const first = await publisherListingGate(market.fetcher, null, { now: NOW });
  const second = await publisherListingGate(market.fetcher, null, { now: NOW + 300_000 });
  assert.deepEqual(market.urls.sort(), ["list", "list", "nav-feeds", "nav-feeds"]);
  const { read, ...verdict } = first;
  assert.deepEqual(verdict, await coinbaseListingGate(baseMarket().fetcher));
  assert.equal(read.tokenList, "api");
  assert.equal(second.read.tokenList, "api");
});

test("a list read is reused for half an hour: the next cycles read the feed mapping only", async () => {
  const market = logged();
  const cache = memoryCache();
  const first = await publisherListingGate(market.fetcher, cache, { now: NOW });
  assert.deepEqual(first.blockers, []);
  assert.deepEqual(first.read, { tokenList: "api", tokenListReadAt: new Date(NOW).toISOString(), bytes: JSON.stringify({ tokens: LIST.tokens }).length + JSON.stringify({ nav_feeds: NAV_FEEDS.nav_feeds }).length });
  // What is kept: the seven pinned rows with the gate's fields only, not the megabyte.
  const kept = JSON.parse(cache.store.value);
  assert.equal(kept.tokens.length, COINBASE_STOCKS.length);
  assert.deepEqual(Object.keys(kept.tokens[0]).sort(), ["contract_address", "decimals", "multiplier", "symbol"]);
  assert.ok(cache.store.value.length < 2_000);

  for (const minutes of [5, 10, 29]) {
    const next = await publisherListingGate(market.fetcher, cache, { now: NOW + minutes * 60_000 });
    assert.deepEqual(next.blockers, []);
    assert.equal(next.read.tokenList, "cache");
    assert.equal(next.read.tokenListReadAt, new Date(NOW).toISOString());
    // The cycle's whole Coinbase API payload: the NAV-feed mapping.
    assert.equal(next.read.bytes, JSON.stringify({ nav_feeds: NAV_FEEDS.nav_feeds }).length);
    assert.ok(next.read.bytes < 2_500);
  }
  assert.equal(market.count("list"), 1);
  assert.equal(market.count("nav-feeds"), 4);

  // At the limit the list is read again and the cache renewed.
  const renewed = await publisherListingGate(market.fetcher, cache, { now: NOW + COINBASE_LISTING_TTL_MS });
  assert.equal(renewed.read.tokenList, "api");
  assert.equal(market.count("list"), 2);
  assert.equal(JSON.parse(cache.store.value).fetchedAt, new Date(NOW + COINBASE_LISTING_TTL_MS).toISOString());
  assert.equal(COINBASE_LISTING_TTL_MS, 30 * 60_000);
});

test("fail closed, exactly as before: an expired list is never used when the API cannot be read", async () => {
  const cache = memoryCache();
  await publisherListingGate(logged().fetcher, cache, { now: NOW });
  const down = logged({ api: () => new Response("unavailable", { status: 503 }) });
  // Inside the half hour the list is not requested, but the mapping is, every cycle: its failure blocks.
  const fresh = await publisherListingGate(down.fetcher, cache, { now: NOW + 300_000 });
  assert.match(fresh.blockers[0], /Coinbase Tokenized Stocks API unavailable \(HTTP 503\); nothing is recorded until it answers/);
  assert.deepEqual(down.urls, ["nav-feeds"]);
  // Past it, the list is requested, fails, and the stored one is not used in its place.
  const expired = await publisherListingGate(down.fetcher, cache, { now: NOW + COINBASE_LISTING_TTL_MS + 1 });
  assert.match(expired.blockers[0], /Coinbase Tokenized Stocks API unavailable \(HTTP 503\); nothing is recorded until it answers/);
  assert.equal(expired.read.tokenList, "unread");
  assert.ok(down.urls.includes("list"));
  // A rate limit still pauses pricing, bounded as before.
  const limited = await publisherListingGate(logged({ api: () => new Response("slow down", { status: 429 }) }).fetcher, cache, { now: NOW + 300_000 });
  assert.match(limited.blockers[0], /HTTP 429: rate limited/);
  assert.ok(Date.parse(limited.retryAt) > Date.now());
  // The relaxed gate (COINBASE_API_FAIL_CLOSED false) warns instead, as the plain gate does.
  const relaxed = await publisherListingGate(down.fetcher, cache, { now: NOW + 300_000, failClosed: false });
  assert.deepEqual(relaxed.blockers, []);
  assert.match(relaxed.warnings[0], /recorded without the listing check/);
  // A network error or a malformed answer blocks too.
  const thrown = await publisherListingGate(async () => { throw new TypeError("fetch failed"); }, memoryCache(), { now: NOW });
  assert.match(thrown.blockers[0], /unavailable \(fetch failed\)/);
  const malformed = await publisherListingGate(async () => Response.json({ data: [] }), memoryCache(), { now: NOW });
  assert.match(malformed.blockers[0], /Coinbase Tokenized Stocks API unavailable/);
});

test("a list that blocks is never kept, and a kept list never blocks on its own", async () => {
  // A pause reported by the API: blocked, nothing stored, so the next cycle reads the API again.
  const cache = memoryCache();
  const paused = logged({ list: edit("GOOGLc", (token) => ({ ...token, paused_features: ["transfer"] })) });
  const blocked = await publisherListingGate(paused.fetcher, cache, { now: NOW });
  assert.deepEqual(blocked.blockers, ["Coinbase Tokenized Stocks API: GOOGLc has paused features: transfer"]);
  assert.equal(cache.store.value, "");
  await publisherListingGate(paused.fetcher, cache, { now: NOW + 300_000 });
  assert.equal(paused.count("list"), 2, "read again on the next cycle");
  // Once the API reports no pause the list passes and is kept.
  const clear = logged();
  assert.deepEqual((await publisherListingGate(clear.fetcher, cache, { now: NOW + 600_000 })).blockers, []);
  assert.equal(JSON.parse(cache.store.value).tokens.length, 7);

  // A missing token, a changed multiplier and changed decimals block from the API read, as before.
  for (const [change, pattern] of [
    [(tokens) => tokens.filter((token) => token.symbol !== "TSLAc"), /TSLAc is not in Coinbase's token list/],
    [edit("AAPLc", (token) => ({ ...token, multiplier: 1.0006 })), /AAPLc's multiplier is 1\.0006, not the pinned/],
    [edit("MSFTc", (token) => ({ ...token, decimals: 18 })), /MSFTc is listed with 18 decimals/],
  ]) {
    const fresh = memoryCache();
    const result = await publisherListingGate(logged({ list: change }).fetcher, fresh, { now: NOW });
    assert.match(result.blockers.join(" "), pattern);
    assert.equal(fresh.store.value, "");
  }

  // The mapping changes while a list is kept: the list is read again before the verdict, the block stands
  // (it is the mapping's), and the kept list is dropped.
  const kept = memoryCache();
  await publisherListingGate(logged().fetcher, kept, { now: NOW });
  const msft = COINBASE_STOCKS.find((stock) => stock.symbol === "MSFTc");
  const moved = logged({ navFeeds: (rows) => rows.map((row) => row.contract_address.toLowerCase() === msft.token ? { ...row, nav_feed_address: `0x${"1".repeat(40)}` } : row) });
  const remapped = await publisherListingGate(moved.fetcher, kept, { now: NOW + 300_000 });
  assert.match(remapped.blockers.join(" "), /MSFTc's NAV feed in Coinbase's mapping is not the pinned/);
  assert.equal(remapped.read.tokenList, "api");
  assert.deepEqual(moved.urls.sort(), ["list", "nav-feeds"]);
  assert.equal(kept.store.value, "");
});

test("a cache that is unreadable, unwritable, corrupt, from the future or for other pins is ignored, never trusted", async () => {
  const good = memoryCache();
  await publisherListingGate(logged().fetcher, good, { now: NOW });
  const stored = JSON.parse(good.store.value);
  const cases = {
    "not JSON": "{",
    "another version": JSON.stringify({ ...stored, version: 2 }),
    "other pins": JSON.stringify({ ...stored, pins: "0xother" }),
    "no rows": JSON.stringify({ ...stored, tokens: null }),
    "from the future": JSON.stringify({ ...stored, fetchedAt: new Date(NOW + 3_600_000).toISOString() }),
    "no time": JSON.stringify({ ...stored, fetchedAt: undefined }),
    "empty": "",
  };
  for (const [name, value] of Object.entries(cases)) {
    const market = logged();
    const result = await publisherListingGate(market.fetcher, memoryCache(value), { now: NOW + 60_000 });
    assert.deepEqual(result.blockers, [], name);
    assert.equal(result.read.tokenList, "api", name);
    assert.equal(market.count("list"), 1, name);
  }
  // A store that throws on read or on write: the API is read and the verdict is the API's.
  const market = logged();
  const broken = { read: async () => { throw new Error("D1_ERROR"); }, write: async () => { throw new Error("D1_ERROR"); } };
  const result = await publisherListingGate(market.fetcher, broken, { now: NOW });
  assert.deepEqual(result.blockers, []);
  assert.equal(result.read.tokenList, "api");
  // A kept list with a row tampered to a pause would block, so it is checked against the API before the verdict.
  const tampered = memoryCache(JSON.stringify({ ...stored, tokens: stored.tokens.map((token) => token.symbol === "NVDAc" ? { ...token, paused_features: ["all"] } : token) }));
  const checked = await publisherListingGate(logged().fetcher, tampered, { now: NOW + 60_000 });
  assert.deepEqual(checked.blockers, []);
  assert.equal(checked.read.tokenList, "api");
});

test("the two readers report the bytes they read", async () => {
  const market = baseMarket();
  const list = await readTokenList(market.fetcher);
  assert.equal(list.tokens.length, LIST.tokens.length);
  assert.equal(list.bytes, JSON.stringify({ tokens: LIST.tokens }).length);
  const feeds = await readNavFeeds(market.fetcher);
  assert.equal(feeds.navFeeds.length, NAV_FEEDS.nav_feeds.length);
  await assert.rejects(readNavFeeds(async () => Response.json({})), /no nav_feeds array/);
});

test("the oracle registry gate compares each multiplier on chain with its pin, every cycle", async () => {
  // The recorded registry answers are the pinned multipliers to within the tolerance.
  for (const stock of COINBASE_STOCKS) {
    const gap = REGISTRY_MULTIPLIERS[stock.symbol] - multiplierToWad(stock.multiplier);
    assert.ok((gap < 0n ? -gap : gap) <= MULTIPLIER_TOLERANCE_WAD, stock.symbol);
  }
  assert.equal(multiplierToWad("1"), 10n ** 18n);
  assert.equal(multiplierToWad("1.0005003893019802"), 1_000_500_389_301_980_200n);
  assert.equal(multiplierToWad("8"), 8n * 10n ** 18n);
  assert.equal(multiplierToWad("1e3"), null);
  assert.deepEqual((await oracleRegistryGate(1, baseMarket().fetcher)).blockers, []);

  // A dividend moves AAPLc's multiplier on chain: the gate names it, whatever the API's list says.
  const aapl = COINBASE_STOCKS[0];
  const changed = baseMarket({ rpc: (call) => call.method === "eth_call" && call.params[0].to === ORACLE_REGISTRY && call.params[0].data === `${GET_ORACLE_PARAMS}${word(aapl.token)}` ? `0x${word(1_001_000_000_000_000_000n)}${word(0)}` : undefined });
  const gate = await oracleRegistryGate(63_485_803, changed.fetcher);
  assert.deepEqual(gate.blockers, ["AAPLc's multiplier in Coinbase's oracle registry on Base is 1.001 (block 63485803), not the pinned 1.0005003893019802"]);
  // A pause and a changed multiplier are both reported.
  const both = await oracleRegistryGate(1, baseMarket({ paused: ["NVDAc"], rpc: (call) => call.method === "eth_call" && call.params[0].to === ORACLE_REGISTRY && call.params[0].data === `${GET_ORACLE_PARAMS}${word(aapl.token)}` ? `0x${word(2n * 10n ** 18n)}${word(0)}` : undefined }).fetcher);
  assert.equal(both.blockers.length, 2);
  assert.match(both.blockers[0], /NVDAc is paused/);
  assert.match(both.blockers[1], /AAPLc's multiplier in Coinbase's oracle registry on Base is 2\.0/);
  // An entry with no pinned multiplier (the one-click buy's legs) is checked for the pause only, as before.
  assert.deepEqual(await legsRegistryGate(1, [{ symbol: aapl.symbol, token: aapl.token }], changed.fetcher), []);
  // The publisher's quote read blocks on it and says which source did.
  const quotes = await fetchStockQuotes(constituentsWithAddresses(), changed.fetcher);
  assert.match(quotes.blockers.join(" "), /AAPLc's multiplier in Coinbase's oracle registry/);
  assert.equal(quotes.sources.oracleRegistry.length, 1);
  assert.deepEqual(quotes.sources.coinbaseApi, []);
  assert.equal(quotes.sources.feedsError, null);
});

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
const confirmed = () => ({ async settle() { return { id: "stl", payloadHash: "0x", blockNumber: null, status: "confirmed", txHash: "0x1", error: null }; } });
const at = (seconds) => new Date(NOW + seconds * 1000).toISOString();

test("in the publisher: one list read serves the next cycles, while the registry and the mapping are read in each", async () => {
  const repo = memoryRepo();
  let time = at(0);
  const urls = [];
  let registryReads = 0;
  const market = (options = {}) => {
    const base = baseMarket({ updatedAt: at(-1800), ...options, blockTime: () => time });
    return async (url, init) => {
      if (String(url).startsWith(COINBASE_API_URL)) urls.push(String(url).endsWith("/nav-feeds") ? "nav-feeds" : "list");
      if (String(url) === "https://mainnet.base.org" && String(init.body).includes(ORACLE_REGISTRY)) registryReads += 1;
      return base.fetcher(url, init);
    };
  };
  const first = await runStocksCycle({}, repo, confirmed(), time, { fetcher: market() });
  assert.equal(first.navsPublished, 1);
  let latest = JSON.parse(repo.rows.get(STATE_LATEST));
  assert.equal(latest.listing.tokenList, "api");
  assert.ok(latest.listing.bytes > 1_000_000, "the first cycle reads the whole list");
  assert.deepEqual(Object.fromEntries(Object.entries(latest.gates).map(([name, value]) => [name, value.state])), { session: "pass", feeds: "pass", coinbaseApi: "pass", oracleRegistry: "pass", pools: "pass", record: "pass" });
  assert.ok(repo.rows.get(STATE_LISTING).length < 2_000);

  time = at(300);
  const second = await runStocksCycle({}, repo, confirmed(), time, { fetcher: market() });
  assert.equal(second.navsPublished, 1);
  latest = JSON.parse(repo.rows.get(STATE_LATEST));
  assert.equal(latest.listing.tokenList, "cache");
  assert.ok(latest.listing.bytes < 2_500, "the second cycle's Coinbase API payload is the feed mapping");
  assert.deepEqual([...urls].sort(), ["list", "nav-feeds", "nav-feeds"]);
  assert.equal(registryReads, 2, "the on-chain pause flag and multiplier are read in every cycle");

  // A pause in the registry stops the very next record although the list is still kept.
  time = at(600);
  const paused = await runStocksCycle({}, repo, confirmed(), time, { fetcher: market({ paused: ["TSLAc"] }) });
  assert.equal(paused.navsPublished, 0);
  latest = JSON.parse(repo.rows.get(STATE_LATEST));
  assert.equal(latest.listing.tokenList, "cache");
  assert.equal(latest.gates.oracleRegistry.state, "block");
  assert.match(latest.gates.oracleRegistry.detail, /TSLAc is paused in Coinbase's oracle registry/);
  assert.equal(latest.gates.coinbaseApi.state, "pass");
  assert.equal(latest.gates.pools.state, "not_checked");

  // So does a multiplier that changed on chain.
  time = at(900);
  const aapl = COINBASE_STOCKS[0];
  const remultiplied = await runStocksCycle({}, repo, confirmed(), time, { fetcher: market({ rpc: (call) => call.method === "eth_call" && call.params[0].to === ORACLE_REGISTRY && call.params[0].data === `${GET_ORACLE_PARAMS}${word(aapl.token)}` ? `0x${word(1_002_000_000_000_000_000n)}${word(0)}` : undefined }) });
  assert.equal(remultiplied.navsPublished, 0);
  assert.match(JSON.parse(repo.rows.get(STATE_LATEST)).gates.oracleRegistry.detail, /AAPLc's multiplier in Coinbase's oracle registry on Base is 1\.002/);

  // An unreachable API stops the record inside the half hour too: the mapping is asked every cycle.
  time = at(1200);
  const down = await runStocksCycle({}, repo, confirmed(), time, { fetcher: market({ api: () => new Response("unavailable", { status: 503 }) }) });
  assert.equal(down.navsPublished, 0);
  latest = JSON.parse(repo.rows.get(STATE_LATEST));
  assert.equal(latest.gates.coinbaseApi.state, "block");
  assert.match(latest.gates.coinbaseApi.detail, /nothing is recorded until it answers/);

  // After half an hour the list is read again.
  time = at(1800);
  await runStocksCycle({}, repo, confirmed(), time, { fetcher: market() });
  assert.equal(urls.filter((entry) => entry === "list").length, 2);
  assert.equal(JSON.parse(repo.rows.get(STATE_LATEST)).listing.tokenList, "api");
});

test("each gate's verdict is recorded with the attempt: closed market, unreadable Base, a stale feed, a pool gap", async () => {
  const state = async (time, options, deps = {}) => {
    const repo = memoryRepo();
    await runStocksCycle({}, repo, confirmed(), time, { fetcher: baseMarket({ updatedAt: at(-1800), blockTime: () => time, ...options }).fetcher, ...deps });
    return JSON.parse(repo.rows.get(STATE_LATEST));
  };
  const states = (latest) => Object.fromEntries(Object.entries(latest.gates).map(([name, value]) => [name, value.state]));
  // Saturday: nothing is read.
  const closed = await state("2026-11-28T15:00:00.000Z", {});
  assert.deepEqual(states(closed), { session: "block", feeds: "not_checked", coinbaseApi: "not_checked", oracleRegistry: "not_checked", pools: "not_checked", record: "not_checked" });
  assert.match(closed.gates.session.detail, /closed/i);
  // Base unreadable: the feeds gate says so and the registry was not asked.
  const rpcDown = await state(at(0), { rpc: () => { throw new Error("boom"); } });
  assert.equal(rpcDown.gates.feeds.state, "block");
  assert.match(rpcDown.gates.feeds.detail, /Coinbase NAV feeds on Base unreadable/);
  assert.equal(rpcDown.gates.oracleRegistry.state, "not_checked");
  assert.equal(rpcDown.gates.coinbaseApi.state, "pass");
  // A feed past its heartbeat.
  const stale = await state(at(0), { updatedAt: at(-(25 * 3600)) });
  assert.equal(stale.gates.feeds.state, "block");
  assert.match(stale.gates.feeds.detail, /NAV feed last updated .* hours ago, past its heartbeat/);
  // The pools 3% away from the feeds.
  const prices = Object.fromEntries(COINBASE_STOCKS.map((stock) => [stock.symbol, 1_030_000n]));
  const gap = await state(at(0), {}, { poolPrices: async () => ({ blockNumber: 1, blockTime: at(0), prices: COINBASE_STOCKS.map((stock) => ({ symbol: stock.symbol, token: stock.token, pool: "0x", stable: "USDC", priceMicros: (prices[stock.symbol] * 1_000n).toString() })) }) });
  assert.equal(gap.gates.pools.state, "block");
  assert.match(gap.gates.pools.detail, /beyond 1%/);
  // Pools that cannot be read: a warning, and the record goes on.
  const unread = await state(at(0), {}, { poolPrices: async () => { throw new Error("Base RPC 503"); } });
  assert.equal(unread.gates.pools.state, "warn");
  assert.equal(unread.gates.record.state, "pass");
  assert.equal(unread.publication.status, "confirmed");
});
