import assert from "node:assert/strict";
import test from "node:test";
import { coinbaseListingGate, COINBASE_API_URL, listingBlockers, readCoinbaseListing } from "../lib/xstocks/coinbase-api.ts";
import { COINBASE_STOCKS } from "../lib/xstocks/constituents.ts";
import { baseMarket, LIST, NAV_FEEDS } from "./fixtures/base-market.mjs";

const listing = (tokens = structuredClone(LIST.tokens), navFeeds = structuredClone(NAV_FEEDS.nav_feeds)) => ({ tokens, navFeeds });
const edit = (symbol, change) => (tokens) => tokens.map((token) => token.symbol === symbol ? change(token) : token);

test("the recorded API responses match every pinned token, multiplier and feed", () => {
  assert.deepEqual(listingBlockers(listing()), []);
  // Pinned addresses come from the API in mixed case; the comparison ignores case.
  for (const stock of COINBASE_STOCKS) assert.equal(stock.token, stock.token.toLowerCase());
});

test("a missing token, a pause, a changed multiplier or decimals each block the record", () => {
  assert.match(listingBlockers(listing(LIST.tokens.filter((token) => token.symbol !== "TSLAc"))).join(" "), /TSLAc is not in Coinbase's token list/);
  assert.match(listingBlockers(listing(edit("NVDAc", (token) => ({ ...token, paused_features: ["transfer"] }))(structuredClone(LIST.tokens)))).join(" "), /NVDAc has paused features: transfer/);
  assert.match(listingBlockers(listing(edit("NVDAc", (token) => ({ ...token, paused_features: "all" }))(structuredClone(LIST.tokens)))).join(" "), /NVDAc has paused features: "all"/);
  assert.deepEqual(listingBlockers(listing(edit("NVDAc", (token) => ({ ...token, paused_features: [] }))(structuredClone(LIST.tokens)))), [], "an empty list is not a pause");
  assert.match(listingBlockers(listing(edit("AAPLc", (token) => ({ ...token, multiplier: 1.0006 }))(structuredClone(LIST.tokens)))).join(" "), /AAPLc's multiplier is 1\.0006, not the pinned 1\.0005003893019802/);
  assert.match(listingBlockers(listing(edit("MSFTc", (token) => ({ ...token, decimals: 18 }))(structuredClone(LIST.tokens)))).join(" "), /MSFTc is listed with 18 decimals/);
});

test("a feed mapping that is missing or names another feed blocks the record", () => {
  const msft = COINBASE_STOCKS.find((stock) => stock.symbol === "MSFTc");
  const without = NAV_FEEDS.nav_feeds.filter((row) => row.contract_address.toLowerCase() !== msft.token);
  assert.match(listingBlockers(listing(undefined, without)).join(" "), /MSFTc has no NAV feed in Coinbase's mapping/);
  const moved = NAV_FEEDS.nav_feeds.map((row) => row.contract_address.toLowerCase() === msft.token ? { ...row, nav_feed_address: `0x${"1".repeat(40)}` } : row);
  assert.match(listingBlockers(listing(undefined, moved)).join(" "), /MSFTc's NAV feed in Coinbase's mapping is not the pinned/);
});

test("the token list is read page by page with page_size 500 and page_token", async () => {
  const urls = [];
  const half = Math.floor(LIST.tokens.length / 2);
  const fetcher = async (url) => {
    urls.push(String(url));
    if (String(url).endsWith("/nav-feeds")) return Response.json(NAV_FEEDS);
    if (!String(url).includes("page_token=")) return Response.json({ tokens: LIST.tokens.slice(0, half), next_page_token: "NEXT/+=" });
    return Response.json({ tokens: LIST.tokens.slice(half) });
  };
  const read = await readCoinbaseListing(fetcher);
  assert.equal(read.tokens.length, LIST.tokens.length);
  assert.ok(urls.includes(`${COINBASE_API_URL}?page_size=500`));
  assert.ok(urls.includes(`${COINBASE_API_URL}?page_size=500&page_token=NEXT%2F%2B%3D`));
  assert.ok(urls.includes(`${COINBASE_API_URL}/nav-feeds`));
});

test("an unreachable or malformed API fails closed by default, and is a warning when the gate is relaxed", async () => {
  const down = baseMarket({ api: () => new Response("unavailable", { status: 503 }) }).fetcher;
  const closed = await coinbaseListingGate(down);
  assert.match(closed.blockers[0], /Coinbase Tokenized Stocks API unavailable \(HTTP 503\); nothing is recorded until it answers/);
  const relaxed = await coinbaseListingGate(down, false);
  assert.deepEqual(relaxed.blockers, []);
  assert.match(relaxed.warnings[0], /recorded without the listing check/);
  const thrown = await coinbaseListingGate(async () => { throw new TypeError("fetch failed"); });
  assert.match(thrown.blockers[0], /unavailable \(fetch failed\)/);
  const malformed = await coinbaseListingGate(async () => Response.json({ data: [] }));
  assert.match(malformed.blockers[0], /no tokens array/);
});

test("a rate limit blocks the cycle and pauses pricing within bounds", async () => {
  const before = Date.now();
  const limited = await coinbaseListingGate(baseMarket({ api: () => new Response("slow down", { status: 429, headers: { "Retry-After": "31536000" } }) }).fetcher);
  assert.match(limited.blockers[0], /HTTP 429: rate limited/);
  assert.ok(Date.parse(limited.retryAt) - before <= 60 * 60_000 + 1000);
  const short = await coinbaseListingGate(baseMarket({ api: () => new Response("slow down", { status: 429 }) }).fetcher);
  assert.ok(Date.parse(short.retryAt) - before >= 2 * 60_000 - 1000);
});

test("a gate on the recorded responses passes and names any blocker with its source", async () => {
  assert.deepEqual(await coinbaseListingGate(baseMarket().fetcher), { blockers: [], warnings: [], retryAt: null });
  const paused = await coinbaseListingGate(baseMarket({ list: edit("GOOGLc", (token) => ({ ...token, paused_features: ["mint", "burn"] })) }).fetcher);
  assert.deepEqual(paused.blockers, ["Coinbase Tokenized Stocks API: GOOGLc has paused features: mint, burn"]);
});
