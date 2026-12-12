import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { encodeFunctionResult, toFunctionSelector } from "viem";
import { INDEX_UNIVERSE } from "../lib/stocks/index-universe.ts";
import { COINBASE_STOCKS } from "../lib/stocks/constituents.ts";
import { WAD, fixBasket } from "../lib/stocks/basket.ts";
import { answerToMicros } from "../lib/stocks/chainlink-prices.ts";
import {
  FACTORY_ABI, INDEX_FEED_ABI, INDEX_LAUNCH_NAV, createIndexCall, equalSplit, labelProblem, previewIndex, readIndex, readIndexList, selectionProblem,
} from "../lib/stocks/index-builder.ts";
import { BASE_MAINNET_DEPLOYMENT, UNDEPLOYED_MAINNET, setTestMainnetDeployment } from "../lib/deployment.ts";
import { GENERATED_BASE_MAINNET } from "../lib/deployment-generated.ts";
import { clearReadCache } from "../lib/read-cache.ts";
import { withCorporateActions } from "./fixtures/base-market.mjs";
import { GET as listGET, OPTIONS as listOPTIONS } from "../app/api/v1/indexes/route.ts";
import { GET as detailGET } from "../app/api/v1/indexes/[address]/route.ts";
import { mag7Tools } from "../app/mcp/tools.ts";

const fixture = (name) => JSON.parse(readFileSync(new URL(`../fixtures/base-tokenized-stocks/${name}`, import.meta.url), "utf8"));
const NAV_FEEDS = fixture("nav-feeds.json").nav_feeds;
const LIST = new Map(withCorporateActions(fixture("list.json")).tokens.map((token) => [token.contract_address.toLowerCase(), token]));
const READ = fixture("index-universe-feeds-read.json");
const FACTORY = "0x" + "f".repeat(40);

/** The universe's feeds as read on 28 Nov 2026, in the shape readFeedPrices returns. */
function recordedRead(blockTime = "2026-11-28T11:55:00.000Z") {
  return {
    blockNumber: READ.roundsBlock, blockTime,
    prices: INDEX_UNIVERSE.map((stock) => {
      const round = READ.feeds.find((entry) => entry.feed.toLowerCase() === stock.feed).latestRound;
      return { symbol: stock.symbol, token: stock.token, feed: stock.feed, description: stock.description, roundId: round.roundId, answer: round.answer, priceMicros: answerToMicros(BigInt(round.answer)).toString(), updatedAt: round.updatedAt };
    }),
  };
}

test("the universe is every NAV-feed token the Coinbase API lists, pinned as recorded, and COIN is left out", () => {
  const listed = NAV_FEEDS.filter((entry) => LIST.has(entry.contract_address.toLowerCase()));
  assert.equal(listed.length, 13);
  assert.deepEqual(INDEX_UNIVERSE.map((stock) => stock.feed).sort(), listed.map((entry) => entry.nav_feed_address.toLowerCase()).sort());
  for (const stock of INDEX_UNIVERSE) {
    const token = LIST.get(stock.token);
    assert.equal(token.symbol, stock.symbol);
    assert.equal(token.name, stock.name);
    assert.equal(String(token.multiplier), stock.multiplier);
    assert.equal(NAV_FEEDS.find((entry) => entry.contract_address.toLowerCase() === stock.token).nav_feed_address.toLowerCase(), stock.feed);
    const onchain = READ.feeds.find((entry) => entry.feed.toLowerCase() === stock.feed);
    assert.deepEqual([onchain.feedDescription, onchain.feedDecimals, onchain.tokenSymbol, onchain.tokenDecimals], [stock.description, 8, stock.symbol, 8]);
    assert.equal(stock.token, stock.token.toLowerCase());
  }
  // The COIN feed answers, and its token says COINc on chain, but the API lists no such token.
  const coin = READ.feeds.find((entry) => entry.feedDescription === "Coinbase COIN");
  assert.equal(coin.tokenSymbol, "COINc");
  assert.equal(LIST.has(coin.token.toLowerCase()), false);
  assert.equal(INDEX_UNIVERSE.some((stock) => stock.description === "Coinbase COIN"), false);
  // The seven MAG7 stocks are pinned identically in both places.
  for (const stock of COINBASE_STOCKS) {
    const pinned = INDEX_UNIVERSE.find((entry) => entry.symbol === stock.symbol);
    assert.deepEqual([pinned.token, pinned.feed, pinned.description, pinned.multiplier], [stock.token, stock.feed, stock.description, stock.multiplier]);
  }
});

test("a selection needs 1 to 10 distinct universe stocks with positive weights summing to 100%", () => {
  assert.equal(selectionProblem([{ symbol: "NVDAc", weightBps: 10_000 }]), null);
  assert.match(selectionProblem([]), /at least one/);
  assert.match(selectionProblem(INDEX_UNIVERSE.slice(0, 11).map((stock) => ({ symbol: stock.symbol, weightBps: 909 }))), /at most 10/);
  assert.match(selectionProblem([{ symbol: "COINc", weightBps: 10_000 }]), /no NAV feed/);
  assert.match(selectionProblem([{ symbol: "NVDAc", weightBps: 5_000 }, { symbol: "NVDAc", weightBps: 5_000 }]), /twice/);
  assert.match(selectionProblem([{ symbol: "NVDAc", weightBps: 10_000 }, { symbol: "MSFTc", weightBps: 0 }]), /above 0%/);
  assert.match(selectionProblem([{ symbol: "NVDAc", weightBps: 6_000 }, { symbol: "MSFTc", weightBps: 3_000 }]), /add up to 90\.00%/);
  assert.equal(labelProblem("AI chips", "AICHIP"), null);
  assert.match(labelProblem(" ", ""), /Name/);
  assert.match(labelProblem("x".repeat(65), ""), /64 bytes/);
  assert.match(labelProblem("x", "S".repeat(17)), /16 bytes/);
  for (const count of [1, 3, 7, 10]) assert.equal(equalSplit(count).reduce((sum, weight) => sum + weight, 0), 10_000);
});

test("the preview fixes the app's units from the live answers and starts at 100 USD within the documented rounding", () => {
  const selection = [{ symbol: "NVDAc", weightBps: 5_000 }, { symbol: "MSFTc", weightBps: 2_000 }, { symbol: "GOOGLc", weightBps: 1_500 }, { symbol: "METAc", weightBps: 1_500 }];
  const read = recordedRead();
  const preview = previewIndex(selection, read);
  const prices = new Map(read.prices.map((price) => [price.symbol, BigInt(price.priceMicros)]));
  const basket = fixBasket(selection.map(({ symbol }) => ({ symbol, address: INDEX_UNIVERSE.find((stock) => stock.symbol === symbol).token })), prices, 100_000_000n, read.blockTime, "index", selection.map((entry) => entry.weightBps));
  assert.deepEqual(preview.holdings.map((holding) => holding.unitsWad), basket.holdings.map((holding) => holding.unitsWad));
  const nav = preview.holdings.reduce((sum, holding) => sum + holding.unitsWad * holding.answer / WAD, 0n);
  assert.equal(preview.nav, nav);
  assert.ok(preview.nav >= INDEX_LAUNCH_NAV - 4n && preview.nav - INDEX_LAUNCH_NAV < 1_000n, `${preview.nav}`);
  assert.deepEqual(preview.stale, []);
  // A day and a half later (the weekend) every feed is past 24 h 15 min and the factory would refuse.
  assert.equal(previewIndex(selection, recordedRead("2026-11-29T12:00:00.000Z")).stale.length, 4);
  assert.throws(() => previewIndex([{ symbol: "NVDAc", weightBps: 9_000 }], read), /100%/);
});

test("the create transaction waits for the factory, and is the factory's createIndex once it is pinned", () => {
  assert.equal(BASE_MAINNET_DEPLOYMENT.indexFactory, GENERATED_BASE_MAINNET?.indexFactory ?? null);
  try {
    setTestMainnetDeployment(UNDEPLOYED_MAINNET);
    assert.throws(() => createIndexCall("AI chips", "AICHIP", [{ symbol: "NVDAc", weightBps: 10_000 }]), /Not deployed on Base yet/);
    setTestMainnetDeployment({ indexFactory: FACTORY });
    const call = createIndexCall(" AI chips ", "AICHIP", [{ symbol: "NVDAc", weightBps: 6_000 }, { symbol: "MSFTc", weightBps: 4_000 }]);
    assert.equal(call.to, FACTORY);
    assert.equal(call.data.slice(0, 10), "0xb2fcb1f3");
    assert.ok(call.data.includes(INDEX_UNIVERSE.find((stock) => stock.symbol === "NVDAc").feed.slice(2)));
    assert.throws(() => createIndexCall("", "", [{ symbol: "NVDAc", weightBps: 10_000 }]), /Name/);
  } finally { setTestMainnetDeployment(null); }
});

test("while the factory is not deployed, the APIs and the MCP tool say so, and the list API names the universe", async () => {
  setTestMainnetDeployment({});
  try {
  clearReadCache();
  const list = await listGET();
  assert.equal(list.status, 503);
  assert.equal(list.headers.get("access-control-allow-origin"), "*");
  const body = await list.json();
  assert.equal(body.code, "not_deployed");
  assert.equal(body.error, "Not deployed on Base yet");
  assert.equal(body.chainId, 8453);
  assert.equal(body.universe.length, 13);
  assert.equal((await listOPTIONS()).status, 204);
  const detail = await detailGET(new Request("https://grabit.test/api/v1/indexes/0x" + "1".repeat(40)), { params: Promise.resolve({ address: "0x" + "1".repeat(40) }) });
  assert.equal(detail.status, 503);
  assert.equal((await detail.json()).code, "not_deployed");
  const invalid = await detailGET(new Request("https://grabit.test/api/v1/indexes/nope"), { params: Promise.resolve({ address: "nope" }) });
  assert.equal(invalid.status, 400);
  const tool = mag7Tools("https://grabit.test").find((entry) => entry.name === "get_index");
  await assert.rejects(tool.run({}), /GrabitIndexFactory: Not deployed on Base yet/);
  } finally { setTestMainnetDeployment(null); }
});

/** Base mainnet with a factory holding one index of NVDAc 60% and MSFTc 40%, answering eth_call by selector. */
function chain(index, units, answers, status = 0) {
  const feeds = ["NVDAc", "MSFTc"].map((symbol) => INDEX_UNIVERSE.find((stock) => stock.symbol === symbol).feed);
  const nav = units.reduce((sum, unitsWad, position) => sum + unitsWad * answers[position] / WAD, 0n);
  const info = { creator: "0x" + "c".repeat(40), createdAt: 1796029200n, name: "AI chips", symbol: "AICHIP", weightsBps: [6_000, 4_000] };
  const round = (position) => encodeFunctionResult({ abi: INDEX_FEED_ABI, functionName: "latestRoundData", result: [77n, answers[position], 1796029000n, 1796029000n, 77n] });
  const answer = (to, data) => {
    const selector = data.slice(0, 10);
    if (to === FACTORY && selector === "0x19a0bc4a") return encodeFunctionResult({ abi: FACTORY_ABI, functionName: "indexCount", result: 1n });
    if (to === FACTORY && selector === "0xa42bbccd") return encodeFunctionResult({ abi: FACTORY_ABI, functionName: "indexAt", result: index });
    if (to === FACTORY && selector === FACTORY_SELECTORS.isIndex) return encodeFunctionResult({ abi: FACTORY_ABI, functionName: "isIndex", result: data.slice(-40) === index.slice(2) });
    if (to === FACTORY && selector === FACTORY_SELECTORS.indexInfo) return encodeFunctionResult({ abi: FACTORY_ABI, functionName: "indexInfo", result: info });
    if (to === index && selector === "0xfe04f0f0") return encodeFunctionResult({ abi: INDEX_FEED_ABI, functionName: "navStatus", result: [status === 0 ? nav : 0n, status === 0 ? 1796029000n : 0n, status, 0n, status === 0 ? 154n : 0n] });
    if (to === index && selector === "0x7284e416") return encodeFunctionResult({ abi: INDEX_FEED_ABI, functionName: "description", result: "AI chips / USD" });
    if (to === index && data.startsWith(FEED_SELECTORS.constituentCount)) return encodeFunctionResult({ abi: INDEX_FEED_ABI, functionName: "constituentCount", result: 2n });
    if (to === index && data.startsWith(FEED_SELECTORS.constituent)) { const position = Number(BigInt("0x" + data.slice(10))); return encodeFunctionResult({ abi: INDEX_FEED_ABI, functionName: "constituent", result: [feeds[position], units[position]] }); }
    const feed = feeds.indexOf(to);
    if (feed >= 0 && selector === "0xfeaf968c") return round(feed);
    throw new Error(`unexpected call ${to} ${data.slice(0, 10)}`);
  };
  return async (_url, init) => {
    const calls = JSON.parse(init.body);
    return Response.json(calls.map(({ id, method, params }) => ({
      jsonrpc: "2.0", id,
      result: method === "eth_chainId" ? "0x2105" : method === "eth_getBlockByNumber" ? { number: "0x3c72440", timestamp: "0x6a4e5d50" } : answer(params[0].to.toLowerCase(), params[0].data),
    })));
  };
}

const FACTORY_SELECTORS = { isIndex: toFunctionSelector("isIndex(address)"), indexInfo: toFunctionSelector("indexInfo(address)") };
const FEED_SELECTORS = { constituentCount: toFunctionSelector("constituentCount()"), constituent: toFunctionSelector("constituent(uint256)") };

test("a pinned factory's indexes are listed from its views, and an index's NAV is recomputed from its feeds at the same block", async () => {
  const index = "0x" + "a".repeat(40);
  const answers = [14_961_143_864n, 49_490_000_000n];
  const units = [401_039_399_590_694_211n, 80_824_408_971_509_395n];
  try {
    setTestMainnetDeployment({ indexFactory: FACTORY });
    const list = await readIndexList(chain(index, units, answers));
    assert.equal(list.total, 1);
    assert.deepEqual(list.indexes.map((entry) => [entry.address, entry.name, entry.symbol, entry.constituents, entry.status]), [[index, "AI chips", "AICHIP", 2, "OK"]]);
    const detail = await readIndex(index, chain(index, units, answers));
    assert.equal(detail.description, "AI chips / USD");
    assert.deepEqual(detail.constituents.map((entry) => [entry.symbol, entry.weightBps, entry.unitsWad]), [["NVDAc", 6_000, units[0].toString()], ["MSFTc", 4_000, units[1].toString()]]);
    assert.equal(detail.onchain.nav, detail.recomputed);
    assert.equal(detail.matches, true);
    const stale = await readIndex(index, chain(index, units, answers, 6));
    assert.equal(stale.onchain.nav, null);
    assert.match(stale.onchain.status, /older than 24 h 15 min/);
    assert.equal(stale.matches, null);
    assert.equal(await readIndex("0x" + "b".repeat(40), chain(index, units, answers)), null, "an address the factory did not make");
  } finally { setTestMainnetDeployment(null); }
});
