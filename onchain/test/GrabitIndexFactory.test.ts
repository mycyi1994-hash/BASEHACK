import { expect } from "chai";
import hre from "hardhat";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import { getAddress, parseEventLogs, zeroAddress, type Address } from "viem";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { WAD, fixBasket } from "../../lib/stocks/basket";
import { answerToMicros } from "../../lib/stocks/chainlink-prices";
import { INDEX_UNIVERSE } from "../../lib/stocks/index-universe";
import { FACTORY_ABI, INDEX_LAUNCH_NAV, INDEX_LAUNCH_NAV_MICROS, createIndexCall, equalSplit } from "../../lib/stocks/index-builder";
import { setTestMainnetDeployment } from "../../lib/deployment";

const PHASE = 1n << 64n;
const MAX_AGE = 87_300n;
/** The answers the 13 universe feeds held on Base mainnet on 28 Nov 2026 (index-universe-feeds-read.json). */
const RECORDED = (JSON.parse(readFileSync(join(__dirname, "../../fixtures/base-tokenized-stocks/index-universe-feeds-read.json"), "utf8")) as {
  feeds: { feed: string; latestRound: { answer: string } }[];
}).feeds;
const answerOf = (feed: string) => BigInt(RECORDED.find(entry => entry.feed.toLowerCase() === feed)!.latestRound.answer);

async function universe() {
  const feeds = await Promise.all(INDEX_UNIVERSE.map(stock => hre.viem.deployContract("MockAggregator", [8, stock.description])));
  const now = BigInt(await time.latest());
  for (const [index, feed] of feeds.entries()) {
    await feed.write.setRound([PHASE + 100n + BigInt(index), answerOf(INDEX_UNIVERSE[index].feed), now, PHASE + 100n + BigInt(index)]);
  }
  const factory = await hre.viem.deployContract("GrabitIndexFactory", [feeds.map(feed => feed.address), INDEX_UNIVERSE.map(stock => stock.description)]);
  const publicClient = await hre.viem.getPublicClient();
  const [creator, other] = await hre.viem.getWalletClients();
  return { feeds, factory, publicClient, creator, other };
}

type Universe = Awaited<ReturnType<typeof universe>>;

/** The app's units for these constituents and weights at the mocks' answers (fixBasket at $100). */
async function appUnits(u: Universe, positions: number[], weights: number[]) {
  const answers = await Promise.all(positions.map(async position => (await u.feeds[position].read.latestRoundData())[1]));
  const basket = fixBasket(
    positions.map(position => ({ symbol: INDEX_UNIVERSE[position].symbol, address: INDEX_UNIVERSE[position].token })),
    new Map(positions.map((position, index) => [INDEX_UNIVERSE[position].symbol, answerToMicros(answers[index])])),
    INDEX_LAUNCH_NAV_MICROS, "2026-11-28T00:00:00.000Z", "index", weights,
  );
  const units = basket.holdings.map(holding => holding.unitsWad);
  const nav = units.reduce((sum, unitsWad, index) => sum + unitsWad * answers[index] / WAD, 0n);
  // The documented bound: at most n below, and at most Σ ceil(launch × weight / 10,000 / priceMicros) above.
  const above = weights.reduce((sum, weight, index) => sum + (INDEX_LAUNCH_NAV * BigInt(weight) + 10_000n * answerToMicros(answers[index]) - 1n) / (10_000n * answerToMicros(answers[index])), 0n);
  return { units, nav, answers, above };
}

async function create(u: Universe, positions: number[], weights: number[], name = "Test index", symbol = "TEST") {
  const hash = await u.factory.write.createIndex([name, symbol, positions.map(position => u.feeds[position].address), weights]);
  const receipt = await u.publicClient.waitForTransactionReceipt({ hash });
  const [event] = parseEventLogs({ abi: FACTORY_ABI, logs: receipt.logs, eventName: "IndexCreated" });
  return { receipt, event, index: await hre.viem.getContractAt("GrabitFeedNav", event.args.index as Address) };
}

describe("GrabitIndexFactory", () => {
  describe("the allowlist", () => {
    it("holds the 13 universe feeds, checked for 8 decimals and their description, and nothing can change it", async () => {
      const u = await universe();
      expect((await u.factory.read.allowedFeeds()).map(a => getAddress(a))).to.deep.equal(u.feeds.map(feed => getAddress(feed.address)));
      expect(await u.factory.read.feedDescription([u.feeds[7].address])).to.equal("Coinbase ANT / USD");
      expect(await u.factory.read.isAllowedFeed([u.feeds[0].address])).to.equal(true);
      expect(await u.factory.read.isAllowedFeed([u.factory.address])).to.equal(false);
      const writes = (await hre.artifacts.readArtifact("GrabitIndexFactory")).abi.filter((item: { type: string; stateMutability?: string }) => item.type === "function" && item.stateMutability !== "view" && item.stateMutability !== "pure");
      expect(writes.map(item => ("name" in item ? item.name : undefined))).to.deep.equal(["createIndex"]);
    });

    it("refuses a feed with other decimals or another description, a duplicate, an address with no code and a bad list", async () => {
      const good = await hre.viem.deployContract("MockAggregator", [8, "Coinbase AAPL"]);
      const six = await hre.viem.deployContract("MockAggregator", [6, "Coinbase MSFT"]);
      await expect(hre.viem.deployContract("GrabitIndexFactory", [[good.address, six.address], ["Coinbase AAPL", "Coinbase MSFT"]])).to.be.rejectedWith("WrongFeedDecimals");
      await expect(hre.viem.deployContract("GrabitIndexFactory", [[good.address], ["Coinbase NVDA"]])).to.be.rejectedWith("WrongFeedDescription");
      await expect(hre.viem.deployContract("GrabitIndexFactory", [[good.address, good.address], ["Coinbase AAPL", "Coinbase AAPL"]])).to.be.rejectedWith("DuplicateFeed");
      await expect(hre.viem.deployContract("GrabitIndexFactory", [[zeroAddress], ["Coinbase AAPL"]])).to.be.rejectedWith("InvalidAllowlist");
      await expect(hre.viem.deployContract("GrabitIndexFactory", [[], []])).to.be.rejectedWith("InvalidAllowlist");
      await expect(hre.viem.deployContract("GrabitIndexFactory", [[good.address], []])).to.be.rejectedWith("InvalidAllowlist");
    });
  });

  describe("creating an index", () => {
    it("fixes exactly the app's units on chain and starts the index at 100 USD within the documented rounding", async () => {
      const u = await universe();
      const cases: [number[], number[]][] = [
        [[2, 1, 6, 4], [5_000, 2_000, 1_500, 1_500]], // NVDAc, MSFTc, GOOGLc, METAc
        [[10, 8, 7], [4_000, 3_500, 2_500]], // MSTRc, CRCLc, ANTc
        [[11], [10_000]], // SNDKc alone (multiplier 8)
        [[0, 1, 2, 3, 4, 5, 6], equalSplit(7)], // the MAG7 stocks at equal weight
        [[12, 9, 3, 5, 0, 2, 7, 8, 10, 11], [1, 2, 3, 4, 5, 6, 7, 8, 9, 9_955]], // ten, one of them almost all
      ];
      for (const [positions, weights] of cases) {
        const { units, nav, above } = await appUnits(u, positions, weights);
        const { event, index } = await create(u, positions, weights);
        expect(event.args.unitsWad).to.deep.equal(units, positions.join(","));
        expect(event.args.launchNav).to.equal(nav);
        expect(nav >= INDEX_LAUNCH_NAV - BigInt(positions.length) && nav <= INDEX_LAUNCH_NAV + above, `${nav} within the bound`).to.equal(true);
        const [, answer, , , ] = await index.read.latestRoundData();
        expect(answer).to.equal(nav);
        for (const [position, unitsWad] of units.entries()) expect((await index.read.constituent([BigInt(position)]))[1]).to.equal(unitsWad);
      }
    });

    it("serves the index as a Chainlink feed named after it, and records who made it and its weights", async () => {
      const u = await universe();
      const { event, index, receipt } = await create(u, [2, 6], [7_000, 3_000], "AI chips", "AICHIP");
      expect(await index.read.description()).to.equal("AI chips / USD");
      expect(await index.read.decimals()).to.equal(8);
      expect(await index.read.maxFeedAge()).to.equal(MAX_AGE);
      expect(getAddress(event.args.creator!)).to.equal(getAddress(u.creator.account.address));
      expect(event.args.name).to.equal("AI chips");
      expect(event.args.symbol).to.equal("AICHIP");
      expect(event.args.feeds!.map(a => getAddress(a))).to.deep.equal([u.feeds[2].address, u.feeds[6].address].map(a => getAddress(a)));
      expect(event.args.weightsBps).to.deep.equal([7_000, 3_000]);
      const info = await u.factory.read.indexInfo([index.address]);
      expect(info.name).to.equal("AI chips");
      expect(info.weightsBps).to.deep.equal([7_000, 3_000]);
      expect(BigInt(info.createdAt)).to.equal((await u.publicClient.getBlock({ blockNumber: receipt.blockNumber })).timestamp);
      expect(await u.factory.read.isIndex([index.address])).to.equal(true);
      expect(await u.factory.read.isIndex([u.feeds[0].address])).to.equal(false);
    });

    it("lists indexes in order, by creator and in bounded pages", async () => {
      const u = await universe();
      const made: string[] = [];
      for (let i = 0; i < 3; i += 1) made.push(getAddress((await create(u, [i], [10_000])).index.address));
      const asOther = await hre.viem.getContractAt("GrabitIndexFactory", u.factory.address, { client: { wallet: u.other } });
      await asOther.write.createIndex(["Other", "", [u.feeds[5].address], [10_000]]);
      expect(await u.factory.read.indexCount()).to.equal(4n);
      expect(getAddress(await u.factory.read.indexAt([1n]))).to.equal(made[1]);
      await expect(u.factory.read.indexAt([4n])).to.be.rejectedWith("IndexOutOfRange");
      expect(await u.factory.read.indexCountBy([u.creator.account.address])).to.equal(3n);
      expect((await u.factory.read.indexesBy([u.creator.account.address, 1n, 10n])).map(a => getAddress(a))).to.deep.equal(made.slice(1));
      expect(await u.factory.read.indexesBy([u.creator.account.address, 5n, 10n])).to.deep.equal([]);
      await expect(u.factory.read.indexesBy([u.creator.account.address, 0n, 101n])).to.be.rejectedWith("PageTooLarge");
      expect(await u.factory.read.creatorNonce([u.other.account.address])).to.equal(1n);
    });

    it("deploys at the CREATE2 address anyone can compute from the creator, its nonce and the event", async () => {
      const u = await universe();
      for (let nonce = 0n; nonce < 2n; nonce += 1n) {
        const { event } = await create(u, [3, 4], [5_000, 5_000], `Index ${nonce}`);
        const predicted = await u.factory.read.computeIndexAddress([u.creator.account.address, nonce, event.args.feeds!, event.args.unitsWad!, `Index ${nonce}`]);
        expect(getAddress(predicted)).to.equal(getAddress(event.args.index!));
      }
    });

    it("takes the app's createIndex call as the builder encodes it", async () => {
      const u = await universe();
      try {
        setTestMainnetDeployment({ indexFactory: u.factory.address.toLowerCase() });
        // The app encodes the pinned mainnet feeds; here the universe is mocks, so check the selector and arguments' layout.
        const call = createIndexCall("AI chips", "AICHIP", [{ symbol: "NVDAc", weightBps: 6_000 }, { symbol: "MSFTc", weightBps: 4_000 }]);
        expect(call.to).to.equal(u.factory.address.toLowerCase());
        expect(call.data.slice(0, 10)).to.equal("0xb2fcb1f3");
        await expect(u.creator.sendTransaction({ to: u.factory.address, data: call.data as `0x${string}` })).to.be.rejectedWith("FeedNotAllowed");
      } finally { setTestMainnetDeployment(null); }
    });
  });

  describe("refusals", () => {
    it("checks the weights, the count, the feeds and the labels", async () => {
      const u = await universe();
      const f = (positions: number[]) => positions.map(position => u.feeds[position].address);
      await expect(u.factory.write.createIndex(["x", "", f([0, 1]), [5_000, 4_999]])).to.be.rejectedWith("WeightsDoNotSum(9999)");
      await expect(u.factory.write.createIndex(["x", "", f([0, 1]), [10_000, 0]])).to.be.rejectedWith("ZeroWeight(1)");
      await expect(u.factory.write.createIndex(["x", "", f([0, 1]), [10_000]])).to.be.rejectedWith("LengthMismatch");
      await expect(u.factory.write.createIndex(["x", "", [], []])).to.be.rejectedWith("InvalidConstituentCount");
      await expect(u.factory.write.createIndex(["x", "", f([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), [...Array(10).fill(909), 910]])).to.be.rejectedWith("InvalidConstituentCount");
      await expect(u.factory.write.createIndex(["x", "", f([0, 0]), [5_000, 5_000]])).to.be.rejectedWith("DuplicateFeed");
      const stranger = await hre.viem.deployContract("MockAggregator", [8, "Coinbase AAPL"]);
      await expect(u.factory.write.createIndex(["x", "", [stranger.address], [10_000]])).to.be.rejectedWith("FeedNotAllowed");
      await expect(u.factory.write.createIndex(["", "", f([0]), [10_000]])).to.be.rejectedWith("InvalidName");
      await expect(u.factory.write.createIndex(["x".repeat(65), "", f([0]), [10_000]])).to.be.rejectedWith("InvalidName");
      await expect(u.factory.write.createIndex(["x", "S".repeat(17), f([0]), [10_000]])).to.be.rejectedWith("InvalidSymbol");
      expect(await u.factory.read.indexCount()).to.equal(0n);
    });

    it("refuses a stale, zero, unreadable or incomplete feed at creation, with GrabitFeedNav's own checks", async () => {
      const u = await universe();
      const now = BigInt(await time.latest());
      // Stale: one second past 24 h 15 min. FeedNotUsable(feed, StaleFeed = 6).
      await u.feeds[0].write.setRound([PHASE + 1n, 25_000_000_000n, now - MAX_AGE - 10n, PHASE + 1n]);
      await expect(u.factory.write.createIndex(["x", "", [u.feeds[1].address, u.feeds[0].address], [5_000, 5_000]])).to.be.rejectedWith(new RegExp(`FeedNotUsable\\("${getAddress(u.feeds[0].address)}", 6\\)`));
      // Incomplete round: answeredInRound below the round ID (IncompleteRound = 7).
      await u.feeds[0].write.setRound([PHASE + 2n, 25_000_000_000n, now, PHASE + 1n]);
      await expect(u.factory.write.createIndex(["x", "", [u.feeds[0].address], [10_000]])).to.be.rejectedWith(/FeedNotUsable\(".*", 7\)/);
      await u.feeds[0].write.setRound([PHASE + 3n, 0n, now, PHASE + 3n]);
      await expect(u.factory.write.createIndex(["x", "", [u.feeds[0].address], [10_000]])).to.be.rejectedWith("NonPositiveAnswer");
      await u.feeds[0].write.setRound([PHASE + 4n, 99n, now, PHASE + 4n]);
      await expect(u.factory.write.createIndex(["x", "", [u.feeds[0].address], [10_000]])).to.be.rejectedWith("PriceTooSmall");
      await u.feeds[0].write.setReverts([true]);
      await expect(u.factory.write.createIndex(["x", "", [u.feeds[0].address], [10_000]])).to.be.rejectedWith("FeedUnreadable");
      expect(await u.factory.read.indexCount()).to.equal(0n);
      expect(await u.factory.read.creatorNonce([u.creator.account.address])).to.equal(0n, "a refused creation leaves nothing behind");
    });
  });

  it("costs this much gas to create an index of ten", async () => {
    const u = await universe();
    const positions = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
    const weights = equalSplit(10);
    const gas = await u.factory.estimateGas.createIndex(["Ten stocks", "TEN", positions.map(position => u.feeds[position].address), weights]);
    const { receipt } = await create(u, positions, weights, "Ten stocks", "TEN");
    const one = (await create(u, [0], [10_000], "One", "ONE")).receipt.gasUsed;
    console.log(`      createIndex gas used: 10 constituents ${receipt.gasUsed} (estimate ${gas}), 1 constituent ${one}`);
    expect(receipt.gasUsed < 3_000_000n).to.equal(true);
  });
});
