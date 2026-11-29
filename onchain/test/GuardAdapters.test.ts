import { expect } from "chai";
import hre from "hardhat";
import { reset, time } from "@nomicfoundation/hardhat-network-helpers";
import { encodeFunctionData, zeroAddress } from "viem";
import { morphoMaxBorrow, morphoOraclePrice, morphoScaleFactor } from "../../lib/stocks/morpho-oracle";
import { nextEarlyClose, nextTradingWeeks, nextWeekdayHoliday, nyAt, type TradingWeeks } from "../scripts/_calendar";

const HOUR = 3_600;
/** 24 h 15 min, the app's FEED_MAX_AGE_MS: the feeds' heartbeat with a margin. */
const MAX_AGE = 87_300n;
const NVDA = 14_961_143_864n; // $149.61143864, the Coinbase NVDA feed's answer over the weekend of 28 Nov 2026
const USDC_USD = 99_995_586n; // Chainlink USDC / USD on Base on 29 Nov 2026
const seconds = (iso: string) => Math.floor(Date.parse(iso) / 1000);

async function stack() {
  const feed = await hre.viem.deployContract("MockAggregator", [8, "Coinbase NVDA"]);
  const guard = await hre.viem.deployContract("GrabitSessionGuard", [feed.address, 0]);
  const quote = await hre.viem.deployContract("MockAggregator", [8, "USDC / USD"]);
  /** A new round of the collateral feed and of the loan token's feed, answered now. */
  const fresh = async (answer = NVDA) => {
    await feed.write.push([answer]);
    await quote.write.push([USDC_USD]);
  };
  const morpho = (quoteFeed: `0x${string}`, lastPrice = false, decimals: [number, number] = [8, 6], ages: [bigint, bigint] = [MAX_AGE, MAX_AGE]) =>
    hre.viem.deployContract("GrabitMorphoOracle", [guard.address, quoteFeed, decimals[0], decimals[1], ages[0], ages[1], lastPrice]);
  const aggregator = (lastPrice = false, maxAge = MAX_AGE) => hre.viem.deployContract("GrabitGuardedAggregator", [guard.address, maxAge, lastPrice]);
  return { feed, guard, quote, fresh, morpho, aggregator };
}

describe("Session guard adapters (contracts/adapters)", () => {
  // As in GrabitSessionGuard.test.ts: a fresh chain at today's time, then travel to chosen moments of
  // the next whole trading week, the next weekday holiday and the next NYSE early close.
  let week: TradingWeeks;
  before(async () => {
    await reset();
    week = nextTradingWeeks(Number(await time.latest()) + HOUR);
  });
  let snapshot: string;
  beforeEach(async () => { snapshot = await hre.network.provider.request({ method: "evm_snapshot", params: [] }) as string; });
  afterEach(async () => { await hre.network.provider.request({ method: "evm_revert", params: [snapshot] }); });

  describe("GrabitMorphoOracle", () => {
    it("scales the feed answer as Morpho's own Chainlink oracle does, for NVDAc against USDC", async () => {
      const { fresh, morpho } = await stack();
      const oracle = await morpho(zeroAddress);
      await time.increaseTo(week.at(0, "10:00"));
      await fresh();
      // 36 + 6 (USDC) + 0 (no quote feed) − 8 (NVDAc) − 8 (feed) = 26.
      expect(await oracle.read.SCALE_FACTOR()).to.equal(10n ** 26n);
      expect(await oracle.read.SCALE_FACTOR()).to.equal(morphoScaleFactor({ baseFeedDecimals: 8, baseTokenDecimals: 8, quoteTokenDecimals: 6 }));
      const price = await oracle.read.price();
      expect(price).to.equal(NVDA * 10n ** 26n);
      expect(price).to.equal(morphoOraclePrice({ baseAnswer: NVDA, baseFeedDecimals: 8, baseTokenDecimals: 8, quoteTokenDecimals: 6 }));
      // Morpho's meaning: 1e8 base units (one NVDAc) × price / 1e36 = base units of USDC = $149.611438.
      expect((10n ** 8n * price) / 10n ** 36n).to.equal(149_611_438n);
      expect(await oracle.read.isSessionOpen()).to.equal(true);
    });

    it("divides by the loan token's own feed when given one, and fits other decimals", async () => {
      const { fresh, morpho, quote } = await stack();
      await time.increaseTo(week.at(0, "10:00"));
      await fresh();
      const withQuote = await morpho(quote.address);
      // 36 + 6 + 8 (USDC / USD feed) − 8 − 8 = 34.
      expect(await withQuote.read.SCALE_FACTOR()).to.equal(10n ** 34n);
      const expected = morphoOraclePrice({ baseAnswer: NVDA, baseFeedDecimals: 8, baseTokenDecimals: 8, quoteTokenDecimals: 6, quote: { answer: USDC_USD, feedDecimals: 8 } });
      expect(await withQuote.read.price()).to.equal(expected);
      expect(expected).to.equal((NVDA * 10n ** 34n) / USDC_USD);
      // USDC a little under $1 makes the collateral worth a little more USDC.
      expect(expected > NVDA * 10n ** 26n).to.equal(true);
      // An 18-decimal collateral (a basket share) against an 18-decimal loan token, and against USDC.
      for (const [base, loan] of [[18, 18], [18, 6], [0, 6], [8, 18]] as const) {
        const oracle = await morpho(zeroAddress, false, [base, loan]);
        expect(await oracle.read.price(), `${base}/${loan}`).to.equal(morphoOraclePrice({ baseAnswer: NVDA, baseFeedDecimals: 8, baseTokenDecimals: base, quoteTokenDecimals: loan }));
        expect(await oracle.read.baseTokenDecimals()).to.equal(base);
        expect(await oracle.read.quoteTokenDecimals()).to.equal(loan);
      }
    });

    it("reverts MarketClosed while the US session is closed, with the state and the next open", async () => {
      const { fresh, guard, morpho } = await stack();
      const oracle = await morpho(zeroAddress);
      await time.increaseTo(week.at(4, "19:55"));
      await fresh();
      expect(await oracle.read.price()).to.equal(NVDA * 10n ** 26n);
      // Friday 20:00 New York: AfterClose (4) until Monday 04:00.
      await time.increaseTo(week.at(4, "20:00"));
      await expect(oracle.read.price()).to.be.rejectedWith(new RegExp(`MarketClosed\\(4, ${week.at(7, "04:00")}\\)`));
      // Saturday: Weekend (1). The guard's own unchecked read still answers; the oracle does not.
      await time.increaseTo(week.at(5, "12:00"));
      await expect(oracle.read.price()).to.be.rejectedWith(new RegExp(`MarketClosed\\(1, ${week.at(7, "04:00")}\\)`));
      expect((await guard.read.latestRoundDataUnchecked())[1]).to.equal(NVDA);
      expect(await oracle.read.isSessionOpen()).to.equal(false);
      // Monday before the open: BeforeOpen (3); from 04:00 it prices again once the feed has a new round.
      await time.increaseTo(week.at(7, "03:59"));
      await expect(oracle.read.price()).to.be.rejectedWith(/MarketClosed\(3, /);
      await time.increaseTo(week.at(7, "04:00"));
      await fresh(15_000_000_000n);
      expect(await oracle.read.price()).to.equal(15_000_000_000n * 10n ** 26n);
    });

    it("reverts on an NYSE holiday and from 17:00 on an early-close day", async () => {
      const { fresh, morpho } = await stack();
      const oracle = await morpho(zeroAddress);
      const early = nextEarlyClose(Number(await time.latest()) + HOUR);
      await time.increaseTo(nyAt(early.date, "16:59"));
      await fresh();
      expect(await oracle.read.price()).to.equal(NVDA * 10n ** 26n);
      await time.increaseTo(nyAt(early.date, "17:00"));
      await expect(oracle.read.price()).to.be.rejectedWith(new RegExp(`MarketClosed\\(6, ${seconds(early.nextOpenAt)}\\)`));
      const holiday = nextWeekdayHoliday(Number(await time.latest()) + HOUR);
      await time.increaseTo(nyAt(holiday.date, "11:00"));
      await expect(oracle.read.price()).to.be.rejectedWith(new RegExp(`MarketClosed\\(2, ${seconds(holiday.nextOpenAt)}\\)`));
    });

    it("refuses a stale, future-dated or non-positive answer while open, from either feed", async () => {
      const { feed, fresh, morpho, quote } = await stack();
      const oracle = await morpho(quote.address, false, [8, 6], [BigInt(2 * HOUR), BigInt(26 * HOUR)]);
      await time.increaseTo(week.at(0, "10:00"));
      await fresh();
      await time.increaseTo(week.at(0, "12:00") + 30);
      await expect(oracle.read.price()).to.be.rejectedWith(/StalePrice\(\d+, 7200\)/);
      await feed.write.push([NVDA]);
      expect(await oracle.read.price()).to.equal((NVDA * 10n ** 34n) / USDC_USD);
      await feed.write.push([0n]);
      await expect(oracle.read.price()).to.be.rejectedWith(/InvalidPrice\(0\)/);
      await feed.write.push([-5n]);
      await expect(oracle.read.price()).to.be.rejectedWith(/InvalidPrice\(-5\)/);
      const now = BigInt(await time.latest());
      await feed.write.setRound([9n, NVDA, now + 600n, 9n]);
      await expect(oracle.read.price()).to.be.rejectedWith(/StalePrice/);
      await feed.write.push([NVDA]);
      // The loan token's feed: non-positive, then past its own limit (26 hours) on the next day.
      await quote.write.push([0n]);
      await expect(oracle.read.price()).to.be.rejectedWith(/InvalidPrice\(0\)/);
      await quote.write.push([USDC_USD]);
      expect(await oracle.read.price()).to.equal((NVDA * 10n ** 34n) / USDC_USD);
      await time.increaseTo(week.at(1, "14:30"));
      await feed.write.push([NVDA]);
      await expect(oracle.read.price()).to.be.rejectedWith(/StalePrice\(\d+, 93600\)/);
      // A feed that stops answering makes price() revert, never answer something else.
      await quote.write.push([USDC_USD]);
      await feed.write.setReverts([true]);
      await expect(oracle.read.price()).to.be.rejectedWith("MockAggregator: reverts");
    });

    it("in last-price mode serves the frozen answer while closed, and keeps the checks while open", async () => {
      const { feed, fresh, morpho } = await stack();
      const strict = await morpho(zeroAddress);
      const lastPrice = await morpho(zeroAddress, true);
      expect(await strict.read.serveLastPriceWhileClosed()).to.equal(false);
      expect(await lastPrice.read.serveLastPriceWhileClosed()).to.equal(true);
      await time.increaseTo(week.at(4, "19:00"));
      await fresh();
      expect(await lastPrice.read.price()).to.equal(await strict.read.price());
      // Sunday: the answer is 41 hours old, past the 24 h 15 min limit; closed, so it is served as it stands.
      await time.increaseTo(week.at(6, "12:00"));
      await expect(strict.read.price()).to.be.rejectedWith(/MarketClosed\(1, /);
      expect(await lastPrice.read.price()).to.equal(NVDA * 10n ** 26n);
      // Still never a non-positive price.
      await feed.write.push([0n]);
      await expect(lastPrice.read.price()).to.be.rejectedWith(/InvalidPrice\(0\)/);
      // Monday 04:00, open again: Friday's answer is now too old for both, until the feed's next round.
      await feed.write.setRound([7n, NVDA, BigInt(week.at(4, "19:00")), 7n]);
      await time.increaseTo(week.at(7, "04:00"));
      await expect(lastPrice.read.price()).to.be.rejectedWith(/StalePrice/);
      await expect(strict.read.price()).to.be.rejectedWith(/StalePrice/);
      await feed.write.push([NVDA]);
      expect(await lastPrice.read.price()).to.equal(NVDA * 10n ** 26n);
    });

    it("stops a Morpho market's borrow, collateral withdrawal and liquidation checks off-hours, not its debt-free accounts", async () => {
      const { fresh, morpho } = await stack();
      const oracle = await morpho(zeroAddress);
      const lltv = 625n * 10n ** 15n; // 62.5%
      const market = await hre.viem.deployContract("MorphoMarketProbe", [oracle.address, lltv]);
      await time.increaseTo(week.at(0, "10:00"));
      await fresh();
      // 10 NVDAc backs at most 10 × $149.61143864 × 62.5% = $935.071491 of USDC.
      const collateral = 10n * 10n ** 8n;
      const max = morphoMaxBorrow(collateral, await oracle.read.price(), lltv);
      expect(max).to.equal(935_071_491n);
      expect(await market.read.isHealthy([collateral, max])).to.equal(true);
      expect(await market.read.isHealthy([collateral, max + 1n])).to.equal(false);
      expect(await market.read.canLiquidate([collateral, max + 1n])).to.equal(true);
      await time.increaseTo(week.at(5, "10:00"));
      await expect(market.read.isHealthy([collateral, max])).to.be.rejectedWith(/MarketClosed\(1, /);
      await expect(market.read.canLiquidate([collateral, max + 1n])).to.be.rejectedWith(/MarketClosed\(1, /);
      // Morpho does not read the oracle for an account with no debt: it can always take its collateral out.
      expect(await market.read.isHealthy([collateral, 0n])).to.equal(true);
    });

    it("refuses a wrong guard, feed, age or decimals at deployment", async () => {
      const { feed, guard, morpho, quote } = await stack();
      const deploy = (args: [`0x${string}`, `0x${string}`, number, number, bigint, bigint, boolean]) => hre.viem.deployContract("GrabitMorphoOracle", args);
      await expect(deploy([zeroAddress, zeroAddress, 8, 6, MAX_AGE, MAX_AGE, false])).to.be.rejectedWith("InvalidGuard");
      // A bare feed is not a guard: it has no isSessionOpen().
      await expect(deploy([feed.address, zeroAddress, 8, 6, MAX_AGE, MAX_AGE, false])).to.be.rejected;
      await expect(deploy([guard.address, "0x00000000000000000000000000000000000000aa", 8, 6, MAX_AGE, MAX_AGE, false])).to.be.rejectedWith("InvalidQuoteFeed");
      await expect(deploy([guard.address, zeroAddress, 8, 6, 0n, MAX_AGE, false])).to.be.rejectedWith("InvalidMaxAge");
      await expect(deploy([guard.address, quote.address, 8, 6, MAX_AGE, 0n, false])).to.be.rejectedWith("InvalidMaxAge");
      // 36 + 6 − 60 − 8 < 0, and 36 + 255 − 0 − 8 > 77.
      await expect(deploy([guard.address, zeroAddress, 60, 6, MAX_AGE, MAX_AGE, false])).to.be.rejectedWith("InvalidDecimals");
      await expect(deploy([guard.address, zeroAddress, 0, 255, MAX_AGE, MAX_AGE, false])).to.be.rejectedWith("InvalidDecimals");
      expect(() => morphoScaleFactor({ baseFeedDecimals: 8, baseTokenDecimals: 60, quoteTokenDecimals: 6 })).to.throw(/do not fit/);
      // No quote feed: the quote age is not needed.
      const oracle = await deploy([guard.address, zeroAddress, 8, 6, MAX_AGE, 0n, false]);
      expect(await oracle.read.maxBaseAge()).to.equal(MAX_AGE);
      expect((await morpho(quote.address)).address).to.not.equal(oracle.address);
    });

    it("costs little gas to read", async () => {
      const { fresh, morpho, quote } = await stack();
      const publicClient = await hre.viem.getPublicClient();
      const plain = await morpho(zeroAddress);
      const quoted = await morpho(quote.address);
      const lastPrice = await morpho(zeroAddress, true);
      await time.increaseTo(week.at(0, "10:00"));
      await fresh();
      const gasOf = (oracle: { address: `0x${string}`; abi: typeof plain.abi }) => publicClient.estimateGas({ to: oracle.address, data: encodeFunctionData({ abi: oracle.abi, functionName: "price" }) });
      const report = { strict: await gasOf(plain), withQuoteFeed: await gasOf(quoted), lastPriceMode: await gasOf(lastPrice) };
      console.log("      price() gas (incl. 21,000 base):", Object.entries(report).map(([name, gas]) => `${name} ${gas}`).join(", "));
      for (const gas of Object.values(report)) expect(gas < 90_000n).to.equal(true);
    });
  });

  describe("GrabitGuardedAggregator (Aave-style latestAnswer)", () => {
    it("the guard alone serves AggregatorV3Interface but has no latestAnswer(), which an Aave-style oracle reads", async () => {
      const { guard } = await stack();
      const names = guard.abi.filter(item => item.type === "function").map(item => item.name);
      for (const name of ["decimals", "description", "version", "getRoundData", "latestRoundData"]) expect(names, name).to.include(name);
      for (const name of ["latestAnswer", "latestTimestamp", "latestRound", "getAnswer", "getTimestamp"]) expect(names, name).to.not.include(name);
      const aggregator = (await stack()).aggregator;
      const adapterNames = (await aggregator()).abi.filter(item => item.type === "function").map(item => item.name);
      for (const name of ["decimals", "description", "version", "getRoundData", "latestRoundData", "latestAnswer", "latestTimestamp", "latestRound", "getAnswer", "getTimestamp"]) expect(adapterNames, name).to.include(name);
    });

    it("gives an Aave-style oracle the price in session and a MarketClosed revert outside it, never the fallback", async () => {
      const { aggregator, fresh } = await stack();
      const source = await aggregator();
      const FALLBACK = 123n;
      const aave = await hre.viem.deployContract("AaveOracleProbe", [source.address, FALLBACK]);
      await time.increaseTo(week.at(0, "10:00"));
      await fresh();
      expect(await aave.read.getAssetPrice()).to.equal(NVDA);
      expect(await source.read.latestAnswer()).to.equal(NVDA);
      await time.increaseTo(week.at(0, "20:00"));
      await expect(aave.read.getAssetPrice()).to.be.rejectedWith(new RegExp(`MarketClosed\\(4, ${week.at(1, "04:00")}\\)`));
      await time.increaseTo(week.at(5, "10:00"));
      await expect(aave.read.getAssetPrice()).to.be.rejectedWith(/MarketClosed\(1, /);
      await expect(source.read.latestAnswer()).to.be.rejectedWith(/MarketClosed\(1, /);
      await expect(source.read.latestRoundData()).to.be.rejectedWith(/MarketClosed\(1, /);
      await expect(source.read.latestTimestamp()).to.be.rejectedWith(/MarketClosed\(1, /);
      await expect(source.read.latestRound()).to.be.rejectedWith(/MarketClosed\(1, /);
    });

    it("reverts on a zero or negative answer instead of handing the asset to the fallback oracle", async () => {
      const { aggregator, feed, fresh } = await stack();
      const source = await aggregator();
      const aave = await hre.viem.deployContract("AaveOracleProbe", [source.address, 123n]);
      await time.increaseTo(week.at(0, "10:00"));
      await fresh();
      await feed.write.push([0n]);
      await expect(aave.read.getAssetPrice()).to.be.rejectedWith(/InvalidPrice\(0\)/);
      await feed.write.push([-1n]);
      await expect(aave.read.getAssetPrice()).to.be.rejectedWith(/InvalidPrice\(-1\)/);
      // What the same oracle does with an unguarded source that answers zero: the fallback's price.
      const bare = await hre.viem.deployContract("LatestAnswerFeed", []);
      const unguarded = await hre.viem.deployContract("AaveOracleProbe", [bare.address, 123n]);
      expect(await unguarded.read.getAssetPrice()).to.equal(123n);
      await bare.write.set([NVDA]);
      expect(await unguarded.read.getAssetPrice()).to.equal(NVDA);
    });

    it("adds the staleness limit an Aave-style oracle lacks, while the session is open", async () => {
      const { aggregator, feed, fresh } = await stack();
      const source = await aggregator(false, BigInt(HOUR));
      await time.increaseTo(week.at(0, "10:00"));
      await fresh();
      await time.increaseTo(week.at(0, "11:00"));
      expect(await source.read.latestAnswer()).to.equal(NVDA);
      await time.increaseTo(week.at(0, "11:00") + 30);
      await expect(source.read.latestAnswer()).to.be.rejectedWith(/StalePrice\(\d+, 3600\)/);
      await feed.write.push([NVDA + 1n]);
      expect(await source.read.latestAnswer()).to.equal(NVDA + 1n);
      expect(await source.read.maxAge()).to.equal(3_600n);
    });

    it("passes the round, decimals, description and history through, and answers 0 for a round that does not exist", async () => {
      const { aggregator, feed, fresh, guard } = await stack();
      const source = await aggregator();
      await time.increaseTo(week.at(0, "10:00"));
      await fresh();
      const round = await feed.read.latestRoundData();
      expect(await source.read.latestRoundData()).to.deep.equal(round);
      expect(await source.read.latestTimestamp()).to.equal(round[3]);
      expect(await source.read.latestRound()).to.equal(BigInt(round[0]));
      expect(await source.read.decimals()).to.equal(8);
      expect(await source.read.description()).to.equal("Coinbase NVDA");
      expect(await source.read.version()).to.equal(1n);
      expect((await source.read.guard()).toLowerCase()).to.equal(guard.address.toLowerCase());
      // History is not gated: on a Saturday the last round can still be read by its ID.
      await time.increaseTo(week.at(5, "10:00"));
      expect(await source.read.getRoundData([round[0]])).to.deep.equal(round);
      expect(await source.read.getAnswer([BigInt(round[0])])).to.equal(NVDA);
      expect(await source.read.getTimestamp([BigInt(round[0])])).to.equal(round[3]);
      expect(await source.read.getAnswer([BigInt(round[0]) + 1n])).to.equal(0n);
      expect(await source.read.getTimestamp([BigInt(round[0]) + 1n])).to.equal(0n);
      expect(await source.read.getAnswer([2n ** 80n])).to.equal(0n);
      expect(await source.read.getTimestamp([2n ** 80n])).to.equal(0n);
      await expect(source.read.getRoundData([round[0] + 1n])).to.be.rejectedWith("no data");
    });

    it("in last-price mode answers the frozen price while closed", async () => {
      const { aggregator, fresh } = await stack();
      const strict = await aggregator();
      const lastPrice = await aggregator(true);
      const aave = await hre.viem.deployContract("AaveOracleProbe", [lastPrice.address, 123n]);
      await time.increaseTo(week.at(4, "19:00"));
      await fresh();
      await time.increaseTo(week.at(6, "12:00"));
      await expect(strict.read.latestAnswer()).to.be.rejectedWith(/MarketClosed\(1, /);
      expect(await lastPrice.read.latestAnswer()).to.equal(NVDA);
      expect(await aave.read.getAssetPrice()).to.equal(NVDA);
      expect(await lastPrice.read.latestTimestamp()).to.equal(BigInt(week.at(4, "19:00")) + 1n);
    });

    it("refuses a wrong guard or a zero age at deployment, and reads cheaply", async () => {
      const { aggregator, feed, fresh, guard } = await stack();
      await expect(hre.viem.deployContract("GrabitGuardedAggregator", [zeroAddress, MAX_AGE, false])).to.be.rejectedWith("InvalidGuard");
      await expect(hre.viem.deployContract("GrabitGuardedAggregator", [feed.address, MAX_AGE, false])).to.be.rejected;
      await expect(hre.viem.deployContract("GrabitGuardedAggregator", [guard.address, 0n, false])).to.be.rejectedWith("InvalidMaxAge");
      const source = await aggregator();
      await time.increaseTo(week.at(0, "10:00"));
      await fresh();
      const publicClient = await hre.viem.getPublicClient();
      const gas = await publicClient.estimateGas({ to: source.address, data: encodeFunctionData({ abi: source.abi, functionName: "latestAnswer" }) });
      console.log(`      latestAnswer() gas (incl. 21,000 base): ${gas}`);
      expect(gas < 80_000n).to.equal(true);
    });
  });
});
