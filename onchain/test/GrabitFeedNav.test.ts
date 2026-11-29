import { expect } from "chai";
import hre from "hardhat";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import { getAddress, parseAbi, zeroAddress, type AbiItem, type Address } from "viem";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { STOCKS_PRODUCT, WAD, basketNavMicros, fixBasket } from "../../lib/stocks/basket";
import { COINBASE_STOCKS } from "../../lib/stocks/constituents";
import { FEED_MAX_AGE_MS, answerToMicros } from "../../lib/stocks/chainlink-prices";

// Chainlink's interface, written out independently of the contract.
const AGGREGATOR_V3 = parseAbi([
  "function decimals() view returns (uint8)",
  "function description() view returns (string)",
  "function version() view returns (uint256)",
  "function getRoundData(uint80 _roundId) view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
  "function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
]);

/** GrabitFeedNav.Status, in declaration order. */
const STATUS = {
  Ok: 0, FeedCallFailed: 1, WrongDecimals: 2, NonPositiveAnswer: 3, NoUpdateTime: 4, UpdateInFuture: 5,
  StaleFeed: 6, IncompleteRound: 7, AnswerTooLarge: 8, RoundIdOverflow: 9, ConstituentPaused: 10, RegistryCallFailed: 11,
} as const;

const MAX_AGE = BigInt(FEED_MAX_AGE_MS / 1000);
const PHASE = 1n << 64n; // Chainlink proxies put the phase in the high bits of the round ID.

/** The eight-decimal answers recorded from the Base mainnet feeds on 28 Nov 2026. */
const RECORDED = (JSON.parse(readFileSync(join(__dirname, "../../fixtures/base-tokenized-stocks/chainlink-feeds-read.json"), "utf8")) as {
  feeds: { symbol: string; answer: number }[];
}).feeds;
const answerOf = (symbol: string) => {
  const value = RECORDED.find(feed => feed.symbol === symbol)!.answer;
  // Written as JSON numbers with up to eight decimals; parse the text to avoid float error.
  const [whole, fraction = ""] = value.toString().split(".");
  return BigInt(whole) * 10n ** 8n + BigInt((fraction + "00000000").slice(0, 8));
};

async function mocks(descriptions: string[], decimals = 8) {
  return Promise.all(descriptions.map(description => hre.viem.deployContract("MockAggregator", [decimals, description])));
}

type Mock = Awaited<ReturnType<typeof mocks>>[number];

async function setAll(feeds: Mock[], answers: bigint[], round = PHASE + 10n) {
  const now = BigInt(await time.latest());
  for (const [index, feed] of feeds.entries()) await feed.write.setRound([round + BigInt(index), answers[index], now, round + BigInt(index)]);
}

/** The MAG7 basket on mocks: the seven recorded answers and the app's own fixing at $100. */
async function mag7() {
  const feeds = await mocks(COINBASE_STOCKS.map(stock => stock.description));
  const answers = COINBASE_STOCKS.map(stock => answerOf(stock.symbol));
  await setAll(feeds, answers);
  const priceMicros = new Map(COINBASE_STOCKS.map((stock, index) => [stock.symbol, answerToMicros(answers[index])]));
  const basket = fixBasket(COINBASE_STOCKS.map(stock => ({ symbol: stock.symbol, address: stock.token })), priceMicros, STOCKS_PRODUCT.inceptionNavMicros, "2026-11-28T00:00:00.000Z");
  const units = basket.holdings.map(holding => holding.unitsWad);
  const nav = await hre.viem.deployContract("GrabitFeedNav", [
    feeds.map(feed => feed.address), units, COINBASE_STOCKS.map(stock => stock.description), "Grabit MAG7 / USD", MAX_AGE, zeroAddress, [],
  ]);
  return { feeds, answers, basket, units, priceMicros, nav };
}

/** A small basket for the failure cases: two feeds, one whole token each. */
async function pair() {
  const feeds = await mocks(["Coinbase AAPL", "Coinbase MSFT"]);
  await setAll(feeds, [100n * 10n ** 8n, 200n * 10n ** 8n]);
  const nav = await hre.viem.deployContract("GrabitFeedNav", [feeds.map(feed => feed.address), [WAD, WAD], [], "Pair / USD", MAX_AGE, zeroAddress, []]);
  return { feeds, nav };
}

describe("GrabitFeedNav", () => {
  it("prices MAG7 exactly as the app's basket arithmetic does", async () => {
    const { answers, basket, units, priceMicros, nav } = await mag7();
    const [, answer] = await nav.read.latestRoundData();

    // By hand: each holding's units × answer / 1e18, rounded down, then summed.
    let byHand = 0n;
    for (const [index, unitsWad] of units.entries()) byHand += (unitsWad * answers[index]) / WAD;
    expect(answer).to.equal(byHand);

    // The app's own NAV function over the same units and the eight-decimal answers.
    const answerMap = new Map(COINBASE_STOCKS.map((stock, index) => [stock.symbol, answers[index]]));
    expect(answer).to.equal(basketNavMicros(basket, answerMap));

    // The app's published NAV is in micro-dollars, priced from answers truncated to micros. Per
    // holding it falls short of the contract's by the value of the two dropped answer digits (under
    // units × 100 / 1e18 base units) plus its own rounding to a micro (under 100 base units).
    const appMicros = basketNavMicros(basket, priceMicros);
    expect(appMicros).to.equal(99_999_993n);
    const gap = answer - appMicros * 100n;
    const bound = units.reduce((sum, unitsWad) => sum + 100n + (unitsWad * 100n) / WAD + 1n, 0n);
    expect(gap).to.equal(705n);
    expect(gap >= 0n && gap < bound).to.equal(true);
    // Units were fixed at the truncated micro prices, so at the full answers the NAV is $100 plus
    // what the dropped digits are worth: five hundred-millionths of a dollar here.
    expect(answer).to.equal(10_000_000_005n);
  });

  it("rounds down each holding, not the total", async () => {
    const feeds = await mocks(["A", "B"]);
    await setAll(feeds, [3n, 3n]);
    const nav = await hre.viem.deployContract("GrabitFeedNav", [feeds.map(feed => feed.address), [WAD / 2n, WAD / 2n], [], "Half / USD", MAX_AGE, zeroAddress, []]);
    // 1.5 + 1.5 base units: each rounds down to 1, so 2, not 3.
    expect((await nav.read.latestRoundData())[1]).to.equal(2n);
    // A holding worth less than one base unit counts as zero.
    await feeds[0].write.setRound([PHASE + 20n, 1n, BigInt(await time.latest()), PHASE + 20n]);
    expect((await nav.read.latestRoundData())[1]).to.equal(1n);
  });

  it("reads through the standard AggregatorV3Interface ABI", async () => {
    const { feeds, nav } = await pair();
    const publicClient = await hre.viem.getPublicClient();
    const read = <F extends "decimals" | "description" | "version" | "latestRoundData">(functionName: F) =>
      publicClient.readContract({ address: nav.address, abi: AGGREGATOR_V3, functionName });
    expect(await read("decimals")).to.equal(8);
    expect(await read("description")).to.equal("Pair / USD");
    expect(await read("version")).to.equal(1n);
    const [roundId, answer, startedAt, updatedAt, answeredInRound] = await read("latestRoundData");
    expect(roundId).to.equal(2n * PHASE + 21n); // the sum of (phase 1, round 10) and (phase 1, round 11)
    expect(answer).to.equal(300n * 10n ** 8n);
    expect(answeredInRound).to.equal(roundId);
    expect(startedAt).to.equal(updatedAt);
    expect(await publicClient.readContract({ address: nav.address, abi: AGGREGATOR_V3, functionName: "getRoundData", args: [roundId] }))
      .to.deep.equal([roundId, answer, startedAt, updatedAt, answeredInRound]);
    await expect(nav.read.getRoundData([roundId - 1n])).to.be.rejectedWith("NoDataPresent");
    expect(await nav.read.latestAnswer()).to.equal(answer);
    expect(await nav.read.latestTimestamp()).to.equal(updatedAt);
    expect(await nav.read.latestRound()).to.equal(roundId);

    // A new round on one feed is a new round here; the old ID is gone.
    await time.increase(600);
    await feeds[1].write.push([201n * 10n ** 8n]);
    const [nextRound, nextAnswer, , nextUpdatedAt] = await nav.read.latestRoundData();
    expect(nextRound).to.equal(roundId + 1n);
    expect(nextAnswer).to.equal(301n * 10n ** 8n);
    // updatedAt is the oldest feed's update, which has not moved.
    expect(nextUpdatedAt).to.equal(updatedAt);
    await expect(nav.read.getRoundData([roundId])).to.be.rejectedWith("NoDataPresent");
    // Once both have updated, the oldest is the second feed's update above.
    const secondUpdate = BigInt(await time.latest());
    await feeds[0].write.push([101n * 10n ** 8n]);
    expect((await nav.read.latestRoundData())[3]).to.equal(secondUpdate);
  });

  it("refuses a feed past its maximum age, counted from the oldest update", async () => {
    const { feeds, nav } = await pair();
    expect(await nav.read.maxFeedAge()).to.equal(87_300n); // 24 h 15 min, the app's FEED_MAX_AGE_MS
    const updatedAt = (await nav.read.latestRoundData())[3];
    await time.increase(60);
    await feeds[1].write.push([200n * 10n ** 8n]);
    // Exactly at the limit is accepted; one second later is not.
    await time.setNextBlockTimestamp(updatedAt + MAX_AGE);
    await hre.network.provider.request({ method: "evm_mine", params: [] });
    expect((await nav.read.navStatus())[2]).to.equal(STATUS.Ok);
    await time.increase(1);
    await expect(nav.read.latestRoundData()).to.be.rejectedWith("StaleFeed");
    expect(await nav.read.navStatus()).to.deep.equal([0n, 0n, STATUS.StaleFeed, 0n, 0n]);
  });

  it("refuses a zero or negative answer, a missing or future time and an incomplete round", async () => {
    const { feeds, nav } = await pair();
    const now = BigInt(await time.latest());
    const cases: [bigint, bigint, bigint, bigint, keyof typeof STATUS][] = [
      [PHASE + 30n, 0n, now, PHASE + 30n, "NonPositiveAnswer"],
      [PHASE + 30n, -1n, now, PHASE + 30n, "NonPositiveAnswer"],
      [PHASE + 30n, 100n, 0n, PHASE + 30n, "NoUpdateTime"],
      [PHASE + 30n, 100n, now + 3600n, PHASE + 30n, "UpdateInFuture"],
      [PHASE + 30n, 100n, now, PHASE + 29n, "IncompleteRound"],
    ];
    for (const [round, answer, updated, answeredIn, reason] of cases) {
      await feeds[1].write.setRound([round, answer, updated, answeredIn]);
      await expect(nav.read.latestRoundData(), reason).to.be.rejectedWith(reason);
      await expect(nav.read.latestAnswer(), reason).to.be.rejectedWith(reason);
      expect(await nav.read.navStatus(), reason).to.deep.equal([0n, 0n, STATUS[reason], 1n, 0n]);
    }
  });

  it("reports a reverting, malformed or re-scaled feed without reverting the status view", async () => {
    const { feeds, nav } = await pair();
    await feeds[0].write.setReverts([true]);
    await expect(nav.read.latestRoundData()).to.be.rejectedWith("FeedCallFailed");
    expect((await nav.read.navStatus())[2]).to.equal(STATUS.FeedCallFailed);
    await feeds[0].write.setReverts([false]);
    await feeds[0].write.setMalformed([true]);
    await expect(nav.read.latestRoundData()).to.be.rejectedWith("FeedCallFailed");
    expect((await nav.read.navStatus())[2]).to.equal(STATUS.FeedCallFailed);
    await feeds[0].write.setMalformed([false]);
    await feeds[0].write.setDecimals([18]);
    await expect(nav.read.latestRoundData()).to.be.rejectedWith("WrongDecimals");
    expect(await nav.read.navStatus()).to.deep.equal([0n, 0n, STATUS.WrongDecimals, 0n, 0n]);
    await feeds[0].write.setDecimals([8]);
    expect((await nav.read.navStatus())[2]).to.equal(STATUS.Ok);
  });

  it("reports the NAV, the oldest update and the round through the status view", async () => {
    const { feeds, nav } = await pair();
    const first = (await nav.read.latestRoundData())[3];
    await time.increase(120);
    await feeds[0].write.push([150n * 10n ** 8n]);
    const [value, oldest, status, index, round] = await nav.read.navStatus();
    expect([value, oldest, status, index]).to.deep.equal([350n * 10n ** 8n, first, STATUS.Ok, 0n]);
    expect(round).to.equal((await nav.read.latestRoundData())[0]);
  });

  it("refuses an answer that would overflow, and a round ID beyond uint80", async () => {
    const feeds = await mocks(["A", "B"]);
    const max96 = (1n << 96n) - 1n;
    await setAll(feeds, [1n, 1n]);
    const nav = await hre.viem.deployContract("GrabitFeedNav", [feeds.map(feed => feed.address), [max96, max96], [], "Big / USD", MAX_AGE, zeroAddress, []]);
    const now = BigInt(await time.latest());
    await feeds[1].write.setRound([1n, (1n << 255n) - 1n, now, 1n]);
    await expect(nav.read.latestRoundData()).to.be.rejectedWith("AnswerTooLarge");
    expect((await nav.read.navStatus())[2]).to.equal(STATUS.AnswerTooLarge);
    const maxRound = (1n << 80n) - 1n;
    await feeds[0].write.setRound([maxRound, 1n, now, maxRound]);
    await feeds[1].write.setRound([maxRound, 1n, now, maxRound]);
    await expect(nav.read.latestRoundData()).to.be.rejectedWith("RoundIdOverflow");
    expect(await nav.read.navStatus()).to.deep.equal([0n, 0n, STATUS.RoundIdOverflow, 0n, 0n]);
  });

  it("checks each feed's decimals and description at deployment", async () => {
    const [right, wrongScale] = [...await mocks(["Coinbase AAPL"]), ...await mocks(["Coinbase MSFT"], 18)];
    await setAll([right, wrongScale], [1n, 1n]);
    const deploy = (feeds: Address[], units: bigint[], descriptions: string[], maxAge = MAX_AGE) =>
      hre.viem.deployContract("GrabitFeedNav", [feeds, units, descriptions, "Test / USD", maxAge, zeroAddress, []]);
    await expect(deploy([right.address, wrongScale.address], [WAD, WAD], [])).to.be.rejectedWith("WrongDecimals");
    await expect(deploy([right.address], [WAD], ["Coinbase MSFT"])).to.be.rejectedWith("WrongDescription");
    const deployed = await deploy([right.address], [WAD], ["Coinbase AAPL"]);
    expect(await deployed.read.constituent([0n])).to.deep.equal([getAddress(right.address), WAD]);
  });

  it("refuses malformed constituents", async () => {
    const feeds = await mocks(["A", "B"]);
    const [account] = await hre.viem.getWalletClients();
    const addresses = feeds.map(feed => feed.address);
    const deploy = (list: Address[], units: bigint[], descriptions: string[] = [], maxAge = MAX_AGE) =>
      hre.viem.deployContract("GrabitFeedNav", [list, units, descriptions, "Test / USD", maxAge, zeroAddress, []]);
    await expect(deploy([], [])).to.be.rejectedWith("InvalidConstituentCount");
    await expect(deploy(addresses, [WAD])).to.be.rejectedWith("LengthMismatch");
    await expect(deploy(addresses, [WAD, WAD], ["A"])).to.be.rejectedWith("LengthMismatch");
    await expect(deploy(addresses, [WAD, WAD], [], 0n)).to.be.rejectedWith("InvalidMaxFeedAge");
    await expect(deploy([addresses[0], zeroAddress], [WAD, WAD])).to.be.rejectedWith("InvalidAddress");
    await expect(deploy([addresses[0], account.account.address], [WAD, WAD])).to.be.rejectedWith("InvalidAddress");
    await expect(deploy([addresses[0], addresses[0]], [WAD, WAD])).to.be.rejectedWith("DuplicateFeed");
    await expect(deploy(addresses, [WAD, 0n])).to.be.rejectedWith("InvalidUnits");
    await expect(deploy(addresses, [WAD, 1n << 96n])).to.be.rejectedWith("InvalidUnits");
  });

  it("takes at most 32 constituents", async () => {
    const feeds = await Promise.all(Array.from({ length: 33 }, () => hre.viem.deployContract("MockAggregator", [8, "X"])));
    await setAll(feeds, feeds.map(() => 10n ** 8n), 1n);
    const addresses = feeds.map(feed => feed.address);
    const units = feeds.map(() => WAD);
    await expect(hre.viem.deployContract("GrabitFeedNav", [addresses, units, [], "Wide / USD", MAX_AGE, zeroAddress, []])).to.be.rejectedWith("InvalidConstituentCount");
    const nav = await hre.viem.deployContract("GrabitFeedNav", [addresses.slice(0, 32), units.slice(0, 32), [], "Wide / USD", MAX_AGE, zeroAddress, []]);
    expect(await nav.read.constituentCount()).to.equal(32n);
    expect((await nav.read.latestRoundData())[1]).to.equal(32n * 10n ** 8n);
    expect(await nav.read.MAX_CONSTITUENTS()).to.equal(32n);
  });

  it("exposes its constituents and nothing that changes state", async () => {
    const { feeds, units, nav } = await mag7();
    expect(await nav.read.constituentCount()).to.equal(7n);
    for (const [index, feed] of feeds.entries()) expect(await nav.read.constituent([BigInt(index)])).to.deep.equal([getAddress(feed.address), units[index]]);
    await expect(nav.read.constituent([7n])).to.be.rejectedWith("IndexOutOfRange");
    const abi = (await hre.artifacts.readArtifact("GrabitFeedNav")).abi as readonly AbiItem[];
    const functions = abi.filter(item => item.type === "function") as unknown as { name: string; stateMutability: string }[];
    expect(functions.length).to.be.greaterThan(10);
    for (const item of functions) expect(["view", "pure"], item.name).to.include(item.stateMutability);
    expect(abi.some(item => item.type === "receive" || item.type === "fallback" || item.type === "event")).to.equal(false);
  });
});

/** What Coinbase's OracleRegistry returned for the seven tokens on Base mainnet (getOracleParams, read live). */
const REGISTRY_READ = JSON.parse(readFileSync(join(__dirname, "../../fixtures/base-tokenized-stocks/oracle-registry-read.json"), "utf8")) as {
  registry: string; calls: { label: string; decoded?: { multiplierWad: string; paused?: boolean } }[];
};
const recordedParams = (symbol: string) => REGISTRY_READ.calls.find(call => call.label === `${symbol} registry.getOracleParams(token)`)!.decoded!;

describe("GrabitFeedNav with Coinbase's OracleRegistry", () => {
  /** MAG7 on mocks, its tokens registered in a mock registry with the multipliers recorded on Base. */
  async function guarded() {
    const { feeds, answers, units, nav: plain } = await mag7();
    const registry = await hre.viem.deployContract("MockOracleRegistry", []);
    const tokens = COINBASE_STOCKS.map(stock => getAddress(stock.token));
    for (const [index, stock] of COINBASE_STOCKS.entries()) {
      const recorded = recordedParams(stock.symbol);
      expect(recorded.paused, stock.symbol).to.equal(false);
      await registry.write.setParams([tokens[index], BigInt(recorded.multiplierWad), false]);
    }
    const nav = await hre.viem.deployContract("GrabitFeedNav", [
      feeds.map(feed => feed.address), units, COINBASE_STOCKS.map(stock => stock.description), "Grabit MAG7 / USD", MAX_AGE, registry.address, tokens,
    ]);
    return { feeds, answers, units, plain, registry, tokens, nav };
  }

  it("answers exactly as without the registry while no constituent is paused", async () => {
    const { plain, registry, tokens, nav } = await guarded();
    expect(getAddress(await nav.read.oracleRegistry())).to.equal(getAddress(registry.address));
    for (const [index, token] of tokens.entries()) expect(getAddress(await nav.read.constituentToken([BigInt(index)]))).to.equal(token);
    await expect(nav.read.constituentToken([7n])).to.be.rejectedWith("IndexOutOfRange");
    expect(await nav.read.latestRoundData()).to.deep.equal(await plain.read.latestRoundData());
    expect((await nav.read.navStatus())[2]).to.equal(STATUS.Ok);
    // Without a registry nothing is asked and every token reads as zero.
    expect(await plain.read.oracleRegistry()).to.equal(zeroAddress);
    expect(await plain.read.constituentToken([0n])).to.equal(zeroAddress);
  });

  it("reports a paused constituent and reverts the strict reads, until the flag is lifted", async () => {
    const { registry, tokens, nav } = await guarded();
    const nvda = COINBASE_STOCKS.findIndex(stock => stock.symbol === "NVDAc");
    await registry.write.setOraclePaused([tokens[nvda], true]);
    expect(await nav.read.navStatus()).to.deep.equal([0n, 0n, STATUS.ConstituentPaused, BigInt(nvda), 0n]);
    for (const read of [nav.read.latestRoundData(), nav.read.latestAnswer(), nav.read.latestTimestamp(), nav.read.latestRound()]) {
      await expect(read).to.be.rejectedWith("ConstituentPaused");
    }
    await expect(nav.read.getRoundData([1n])).to.be.rejectedWith("ConstituentPaused");
    // The first paused constituent is the one reported.
    await registry.write.setOraclePaused([tokens[0], true]);
    expect((await nav.read.navStatus()).slice(2, 4)).to.deep.equal([STATUS.ConstituentPaused, 0n]);
    await registry.write.setOraclePaused([tokens[0], false]);
    await registry.write.setOraclePaused([tokens[nvda], false]);
    expect((await nav.read.navStatus())[2]).to.equal(STATUS.Ok);
  });

  it("reads the pause flag before the feed, so a frozen feed of a paused token reads as paused", async () => {
    const { registry, tokens, nav } = await guarded();
    await time.increase(MAX_AGE + 1n);
    expect((await nav.read.navStatus())[2]).to.equal(STATUS.StaleFeed);
    await registry.write.setOraclePaused([tokens[0], true]);
    expect((await nav.read.navStatus()).slice(2, 4)).to.deep.equal([STATUS.ConstituentPaused, 0n]);
  });

  it("fails closed when the registry reverts or answers malformed data", async () => {
    const { registry, nav } = await guarded();
    for (const [mode, label] of [[1, "reverts"], [2, "a short answer"], [3, "a flag that is not a bool"]] as const) {
      await registry.write.setMode([mode]);
      expect(await nav.read.navStatus(), label).to.deep.equal([0n, 0n, STATUS.RegistryCallFailed, 0n, 0n]);
      await expect(nav.read.latestRoundData(), label).to.be.rejectedWith("RegistryCallFailed");
    }
    await registry.write.setMode([0]);
    expect((await nav.read.navStatus())[2]).to.equal(STATUS.Ok);
  });

  it("refuses a registry or tokens that do not fit at deployment", async () => {
    const { feeds, units, registry, tokens } = await guarded();
    const [account] = await hre.viem.getWalletClients();
    const deploy = (registryAddress: Address, list: Address[]) => hre.viem.deployContract("GrabitFeedNav", [
      feeds.map(feed => feed.address), units, [], "Test / USD", MAX_AGE, registryAddress, list,
    ]);
    await expect(deploy(zeroAddress, tokens)).to.be.rejectedWith("LengthMismatch");
    await expect(deploy(registry.address, tokens.slice(1))).to.be.rejectedWith("LengthMismatch");
    await expect(deploy(registry.address, [])).to.be.rejectedWith("LengthMismatch");
    await expect(deploy(account.account.address, tokens)).to.be.rejectedWith("InvalidRegistry");
    await expect(deploy(registry.address, [zeroAddress, ...tokens.slice(1)])).to.be.rejectedWith("InvalidAddress");
    await expect(deploy(registry.address, [tokens[1], ...tokens.slice(1)])).to.be.rejectedWith("InvalidAddress");
    // A token the registry has never heard of: it reverts, as Base's does for USDC.
    await expect(deploy(registry.address, [account.account.address, ...tokens.slice(1)])).to.be.rejectedWith("RegistryCallFailed");
    // A paused token can still be deployed with; it reads as paused.
    await registry.write.setOraclePaused([tokens[2], true]);
    const nav = await deploy(registry.address, tokens);
    expect((await nav.read.navStatus()).slice(2, 4)).to.deep.equal([STATUS.ConstituentPaused, 2n]);
  });

  it("costs one registry read per constituent", async () => {
    const { plain, nav } = await guarded();
    const publicClient = await hre.viem.getPublicClient();
    const abi = parseAbi(["function latestRoundData() view returns (uint80, int256, uint256, uint256, uint80)"]);
    const [without, withRegistry] = await Promise.all([plain, nav].map(feed => publicClient.estimateContractGas({ address: feed.address, abi, functionName: "latestRoundData" })));
    expect(withRegistry > without).to.equal(true);
    // Seven cold reads of a mapping slot and a token through the mock, well under 100k gas in all.
    expect(withRegistry - without < 100_000n).to.equal(true);
  });
});
