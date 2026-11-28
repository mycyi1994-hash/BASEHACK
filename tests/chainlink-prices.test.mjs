import "./fixtures/deployment.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { answerToMicros, CHAINLINK_CHAIN, CHAINLINK_FEEDS, compareChainlink, decodeRound, readChainlinkPrices } from "../lib/xstocks/chainlink-prices.ts";
import { XSTOCK_TOKENS } from "../lib/xstocks/mainnet.ts";
import { COINBASE_STOCKS } from "../lib/xstocks/constituents.ts";
import { abiString, ANSWERS, baseMarket, FEEDS_READ, NAV_FEEDS, UPDATED_AT, word } from "./fixtures/base-market.mjs";

const BLOCK_TIME = "2026-11-28T05:32:07.000Z";

test("the pinned feeds are Coinbase's mapping for the pinned tokens, with the recorded descriptions", () => {
  assert.equal(CHAINLINK_CHAIN.chainId, 8453);
  assert.equal(CHAINLINK_CHAIN.rpcUrl, "https://mainnet.base.org");
  assert.deepEqual(CHAINLINK_FEEDS.map((feed) => feed.symbol), ["AAPLc", "MSFTc", "NVDAc", "AMZNc", "METAc", "TSLAc", "GOOGLc"]);
  for (const entry of CHAINLINK_FEEDS) {
    const mapping = NAV_FEEDS.nav_feeds.find((row) => row.contract_address.toLowerCase() === entry.token);
    assert.equal(mapping?.nav_feed_address.toLowerCase(), entry.feed, `${entry.symbol} feed`);
    const recorded = FEEDS_READ.feeds.find((row) => row.symbol === entry.symbol);
    assert.equal(recorded.feed.toLowerCase(), entry.feed);
    assert.equal(recorded.description, entry.description);
    assert.equal(recorded.decimals, 8);
    assert.equal(XSTOCK_TOKENS.find((token) => token.symbol === entry.symbol)?.address, entry.token);
  }
});

test("decodes a recorded latestRoundData answer: roundId, 8-decimal answer, updatedAt", () => {
  // The AAPL feed's latestRoundData() as Base mainnet returned it in one batch (fixture).
  const batch = JSON.parse(readFileSync(new URL("../fixtures/base-tokenized-stocks/b20-balance-and-feed-batch.json", import.meta.url), "utf8"));
  const round = decodeRound(batch.response.find((item) => item.id === 4).result, "AAPLc");
  assert.equal(round.answer, 35832871417n);
  assert.equal(new Date(round.updatedAt * 1000).toISOString(), "2026-11-27T15:17:49.000Z");
  assert.equal(round.roundId, (2n << 64n) + 0x287n);
  assert.equal(answerToMicros(round.answer), 358_328_714n);
  assert.throws(() => decodeRound("0x" + word(1), "AAPLc"), /no round/);
  assert.throws(() => decodeRound("0x" + word(1) + word(1) + word(1) + word(0) + word(1), "AAPLc"), /no update time/);
});

test("reads each pinned feed at one block on Base mainnet, in dollar micros", async () => {
  const { fetcher } = baseMarket({ blockTime: BLOCK_TIME, updatedAt: UPDATED_AT });
  const read = await readChainlinkPrices(fetcher);
  assert.equal(read.blockNumber, 0x3c5a692);
  assert.equal(read.blockTime, BLOCK_TIME);
  assert.deepEqual(read.prices.map((price) => [price.symbol, price.priceMicros]), COINBASE_STOCKS.map((stock) => [stock.symbol, (ANSWERS[stock.symbol] / 100n).toString()]));
  assert.equal(read.prices.find((price) => price.symbol === "MSFTc").priceMicros, "494900000");
  assert.equal(read.prices[0].updatedAt, "2026-11-27T15:17:49.000Z");
  assert.equal(read.prices[0].answer, "35832871417");
});

test("refuses another chain, another description, other decimals or no price", async () => {
  const feed = CHAINLINK_FEEDS[2];
  const on = (data, value) => ({ params, method }) => method === "eth_call" && params[0].to === feed.feed && params[0].data === data ? value : undefined;
  await assert.rejects(readChainlinkPrices(baseMarket({ rpc: ({ method }) => method === "eth_chainId" ? "0xa" : undefined }).fetcher), /not Base mainnet \(8453\)/);
  await assert.rejects(readChainlinkPrices(baseMarket({ rpc: on("0x7284e416", abiString("NVDA / USD")) }).fetcher), /NVDAc feed no longer describes itself as Coinbase NVDA/);
  await assert.rejects(readChainlinkPrices(baseMarket({ rpc: on("0x7284e416", abiString("Coinbase TSLA")) }).fetcher), /NVDAc feed no longer describes itself/);
  await assert.rejects(readChainlinkPrices(baseMarket({ rpc: on("0x313ce567", "0x" + word(18)) }).fetcher), /8 decimals/);
  await assert.rejects(readChainlinkPrices(baseMarket({ rpc: on("0xfeaf968c", "0x" + word(1) + word(0) + word(1) + word(1) + word(1)) }).fetcher), /no price/);
  await assert.rejects(readChainlinkPrices(baseMarket({ rpc: on("0xfeaf968c", "0x" + word(1) + "f".repeat(64) + word(1) + word(1) + word(1)) }).fetcher), /no price/);
});

test("a batch refused by the RPC's per-second limit is sent again after a pause", async () => {
  let refused = 0;
  const { fetcher } = baseMarket({ blockTime: BLOCK_TIME });
  const limited = async (url, init) => {
    if (refused < 1) {
      refused += 1;
      return Response.json(JSON.parse(init.body).map((call) => ({ jsonrpc: "2.0", id: call.id, error: { code: -32007, message: "25/second request limit reached" } })));
    }
    return fetcher(url, init);
  };
  const read = await readChainlinkPrices(limited);
  assert.equal(read.prices.length, 7);
  assert.equal(refused, 1);
});

const holding = (symbol, priceMicros, unitsWad) => ({ symbol, address: XSTOCK_TOKENS.find((token) => token.symbol === symbol)?.address ?? `0x${"9".repeat(40)}`, priceMicros, unitsWad });

test("compares a record with the feeds as they are now and names holdings without a feed", async () => {
  const prices = await readChainlinkPrices(baseMarket({ blockTime: BLOCK_TIME }).fetcher);
  // One share of each: AAPL recorded $1 above its feed, one holding with no pinned feed.
  const composition = { navPerShareMicros: "1000000000", holdings: [holding("AAPLc", "359328714", 10n ** 18n), holding("NVDAc", "149611438", 10n ** 18n), holding("ORCLc", "145000000", 10n ** 18n)] };
  const result = compareChainlink(composition, prices);
  assert.deepEqual(result.uncovered, ["ORCLc"]);
  assert.equal(result.recordedMicros, "508940152");
  assert.equal(result.chainlinkMicros, "507940152");
  assert.equal(result.coveredWeightBps, 5089);
  assert.equal(result.rows[0].differenceBps, -27.82);
  assert.equal(result.differenceBps, -19.64);
  assert.equal(result.agrees, true);
  // A record taken from the feeds matches them exactly until a feed moves.
  const same = compareChainlink({ ...composition, holdings: [holding("TSLAc", "398777000", 10n ** 18n)] }, prices);
  assert.equal(same.differenceBps, 0);
  const apart = compareChainlink({ ...composition, holdings: [holding("TSLAc", "390000000", 10n ** 18n)] }, prices);
  assert.equal(apart.differenceBps, 225.05);
  assert.equal(apart.agrees, false);
  assert.equal(compareChainlink({ ...composition, holdings: [composition.holdings[2]] }, prices), null);
  assert.equal(compareChainlink({ ...composition, holdings: [{ ...composition.holdings[0], address: "0x" + "1".repeat(40) }] }, prices), null);
  assert.equal(compareChainlink({ ...composition, navPerShareMicros: "0" }, prices), null);
});
