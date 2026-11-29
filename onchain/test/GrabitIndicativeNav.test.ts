import { expect } from "chai";
import hre from "hardhat";
import { reset, time } from "@nomicfoundation/hardhat-network-helpers";
import { encodeFunctionData, getAddress, parseAbi, zeroAddress, type Address } from "viem";
import {
  INDICATIVE, INDICATIVE_STATUS, INDICATIVE_STATUS_SELECTOR, averageTick, decodeIndicativeStatus, decodeObserve, decodeSlot0, indicativeValue, observeData, sqrtPriceAtTick, tickPrice8,
} from "../../lib/stocks/indicative";
import { nextTradingWeeks, type TradingWeeks } from "../scripts/_calendar";
import { cardinalityPlan } from "../scripts/_indicative";

const HOUR = 3_600;
const WINDOW = INDICATIVE.windowSeconds;
const MAX_FEED_AGE = 87_300n;
/** GrabitIndicativeNav.Status and .Source, in declaration order. */
const STATUS = { ok: 0, pool: 1, window: 2, deviation: 3, feed: 4, answer: 5, band: 6 } as const;
const SOURCE = { official: 0, indicative: 1 } as const;
const STABLE = getAddress("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"); // USDC's address on Base; never called here
// Three stand-in tokens: two sort above the stablecoin (as the c-tokens do), one below it.
const TOKENS = [getAddress("0xb20000000000000000000078ee7ce2fe4908108c"), getAddress("0xb200000000000000000000c2e324d24d7eecd1fb"), getAddress("0x1111111111111111111111111111111111111111")] as const;
// Feed answers (8 decimals) and the ticks whose price is close to them, per pool orientation.
const ANSWERS = [14_961_143_864n, 35_832_871_417n, 49_490_000_000n];
const UNITS = [222_800_000_000_000_000n, 93_000_000_000_000_000n, 67_350_000_000_000_000n];
const seconds = (iso: string) => Math.floor(Date.parse(iso) / 1000);

/** The tick whose price is nearest below `price8` dollars for a pool with the stablecoin as token0 or token1. */
function tickFor(price8: bigint, stableIsToken0: boolean, tokenDecimals = 8, stableDecimals = 6): number {
  // The price falls as the tick rises when the stablecoin is token0, and rises with it otherwise: bisect on the mirror itself.
  let low = -600_000, high = 600_000;
  const below = (tick: number) => stableIsToken0 ? tickPrice8(tick, true, tokenDecimals, stableDecimals) >= price8 : tickPrice8(tick, false, tokenDecimals, stableDecimals) <= price8;
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (below(middle)) low = middle; else high = middle;
  }
  return low;
}

async function stack(options: { tokenDecimals?: number; stableDecimals?: number; window?: number; maxTicks?: number; bandBps?: bigint } = {}) {
  const feeds = await Promise.all(["Coinbase NVDA", "Coinbase AAPL", "Coinbase MSFT"].map(name => hre.viem.deployContract("MockAggregator", [8, name])));
  const fresh = async () => { for (const [index, feed] of feeds.entries()) await feed.write.push([ANSWERS[index]]); };
  await fresh();
  const nav = await hre.viem.deployContract("GrabitFeedNav", [feeds.map(feed => feed.address), UNITS, [], "Grabit MAG7 / USD", MAX_FEED_AGE, zeroAddress, []]);
  const guard = await hre.viem.deployContract("GrabitSessionGuard", [nav.address, 0]);
  const factory = await hre.viem.deployContract("MockSlipstreamFactory", []);
  const window = options.window ?? WINDOW;
  const deployPool = (token0: Address, token1: Address) => hre.viem.deployContract("MockSlipstreamPool", [token0, token1, 10]);
  const pools: Awaited<ReturnType<typeof deployPool>>[] = [];
  const stableIsToken0: boolean[] = [];
  for (const token of TOKENS) {
    const first = BigInt(STABLE) < BigInt(token);
    const pool = await deployPool(first ? STABLE : token, first ? token : STABLE);
    await factory.write.register([pool.address]);
    pools.push(pool);
    stableIsToken0.push(first);
  }
  const ticks = ANSWERS.map((answer, index) => tickFor(answer, stableIsToken0[index], options.tokenDecimals ?? 8, options.stableDecimals ?? 6));
  for (const [index, pool] of pools.entries()) await pool.write.setTicks([ticks[index], ticks[index], window]);
  const args = (overrides: Partial<{ nav: Address; guard: Address; factory: Address; pools: Address[]; tokens: Address[]; window: number; maxTicks: number; bandBps: bigint }> = {}) => [
    overrides.nav ?? nav.address, overrides.guard ?? guard.address, overrides.factory ?? factory.address, overrides.pools ?? pools.map(pool => pool.address), overrides.tokens ?? [...TOKENS],
    options.tokenDecimals ?? 8, STABLE, options.stableDecimals ?? 6, overrides.window ?? window, overrides.maxTicks ?? options.maxTicks ?? INDICATIVE.maxTickDeviation, overrides.bandBps ?? options.bandBps ?? BigInt(INDICATIVE.maxNavDeviationBps),
  ] as const;
  const indicative = await hre.viem.deployContract("GrabitIndicativeNav", args() as never);
  /** What the app computes from the same ticks and answers. */
  const app = (twapTicks: number[], spotTicks: number[] = twapTicks, answers: bigint[] = ANSWERS) =>
    indicativeValue(twapTicks.map((twapTick, index) => ({ unitsWad: UNITS[index], twapTick, spotTick: spotTicks[index], stableIsToken0: stableIsToken0[index], answer: answers[index] })),
      { maxTickDeviation: options.maxTicks ?? INDICATIVE.maxTickDeviation, maxNavDeviationBps: Number(options.bandBps ?? BigInt(INDICATIVE.maxNavDeviationBps)) }, { token: options.tokenDecimals ?? 8, stable: options.stableDecimals ?? 6 });
  return { feeds, fresh, nav, guard, factory, pools, stableIsToken0, ticks, indicative, args, app, window };
}

describe("GrabitIndicativeNav", () => {
  let week: TradingWeeks;
  before(async () => {
    await reset();
    week = nextTradingWeeks(Number(await time.latest()) + HOUR);
  });
  let snapshot: string;
  beforeEach(async () => { snapshot = await hre.network.provider.request({ method: "evm_snapshot", params: [] }) as string; });
  afterEach(async () => { await hre.network.provider.request({ method: "evm_revert", params: [snapshot] }); });

  describe("tick arithmetic, against the app's lib/stocks/indicative.ts", () => {
    it("the app's sqrtPriceAtTick is Uniswap's TickMath at its published ends and at zero", () => {
      expect(sqrtPriceAtTick(0)).to.equal(1n << 96n);
      expect(sqrtPriceAtTick(-887_272)).to.equal(4_295_128_739n);
      expect(sqrtPriceAtTick(887_272)).to.equal(1_461_446_703_485_210_103_287_273_052_203_988_822_378_723_970_342n);
      // 1.0001^1 = 1.0001: sqrt price squared over 2^192, to nine digits.
      expect(Number((sqrtPriceAtTick(1) ** 2n * 10n ** 12n) >> 192n) / 1e12).to.be.closeTo(1.0001, 1e-9);
      expect(() => sqrtPriceAtTick(887_273)).to.throw(/out of range/);
    });

    it("prices a pool at its average tick exactly as the app does, in both token orders, over 240 ticks", async () => {
      const { indicative, pools, stableIsToken0, window } = await stack();
      // A deterministic sample of the ticks a stock between $1 and $100,000 can sit at, in either order.
      let state = 20_261_129;
      const next = () => (state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0) / 2 ** 32;
      for (let round = 0; round < 80; round += 1) {
        const ticks = stableIsToken0.map(first => {
          const magnitude = Math.floor(next() * 115_130) - 46_052; // 1.0001^−46052 … 1.0001^69078: $1 to $100,000 against 6-decimal dollars
          return first ? -magnitude : magnitude;
        });
        for (const [index, pool] of pools.entries()) await pool.write.setTicks([ticks[index], ticks[index], window]);
        for (const [index] of pools.entries()) {
          const [status, twapTick, spotTick, price] = await indicative.read.poolStatus([BigInt(index)]);
          expect([status, twapTick, spotTick], `tick ${ticks[index]}`).to.deep.equal([STATUS.ok, ticks[index], ticks[index]]);
          expect(price, `tick ${ticks[index]}`).to.equal(tickPrice8(ticks[index], stableIsToken0[index]));
        }
      }
    });

    it("reads the real NVDAc pool's weekend tick as about $147.83, USDC being token0", async () => {
      // Tick −3909 was the NVDAc/USDC pool's on Sat 28 Nov 2026 15:00 UTC (fork-indicative records the run).
      // 1.0001^3909 = 1.47828… USDC base units per NVDAc base unit × 10^(8−6) = $147.828…
      expect(tickPrice8(-3_909, true)).to.equal(14_782_817_835n);
      expect(Number(tickPrice8(-3_909, true)) / 1e8).to.be.closeTo(1.0001 ** 3_909 * 100, 1e-6);
      // The mirrored pool (token first) at the opposite tick gives the same dollars to the last digit's rounding.
      const mirrored = tickPrice8(3_909, false);
      expect(mirrored >= 14_782_817_834n && mirrored <= 14_782_817_836n).to.equal(true);
      const { indicative, pools, window } = await stack();
      await pools[0].write.setTicks([-3_909, -3_909, window]);
      expect((await indicative.read.poolStatus([0n]))[3]).to.equal(14_782_817_835n);
    });

    it("handles other decimals: 18-decimal tokens, and a stablecoin with more than 8 decimals", async () => {
      for (const [tokenDecimals, stableDecimals] of [[18, 6], [18, 18], [8, 18], [6, 6], [0, 6], [8, 8], [8, 9]] as const) {
        const { indicative, pools, stableIsToken0, ticks, window, app } = await stack({ tokenDecimals, stableDecimals });
        // The pools start at the ticks nearest the feeds' answers for these decimals; then 2.5% and 40% away.
        for (const shift of [0, 250, -3_365]) {
          for (const [index, pool] of pools.entries()) {
            const tick = ticks[index] + shift;
            await pool.write.setTicks([tick, tick, window]);
            const [status, , , price] = await indicative.read.poolStatus([BigInt(index)]);
            expect(status, `${tokenDecimals}/${stableDecimals} at ${tick}`).to.equal(STATUS.ok);
            expect(price, `${tokenDecimals}/${stableDecimals} at ${tick}`).to.equal(tickPrice8(tick, stableIsToken0[index], tokenDecimals, stableDecimals));
          }
        }
        for (const [index, pool] of pools.entries()) await pool.write.setTicks([ticks[index], ticks[index], window]);
        // At the nearest ticks the prices are within a tick (0.01%) of the answers, and the value of the frozen NAV.
        const expected = app(ticks);
        expect((await indicative.read.indicativeStatus()).slice(0, 4)).to.deep.equal([expected.value8, expected.frozenNav8, expected.deviationBps, STATUS.ok]);
        expect(Number(expected.deviationBps)).to.be.within(-1, 1);
      }
      // A tick no stock price sits at: nothing, or more than 128 bits of dollars, is a pool that cannot be valued.
      const { indicative, pools, stableIsToken0, window } = await stack();
      for (const tick of [887_272, -887_272]) {
        await pools[0].write.setTicks([tick, tick, window]);
        const expected = tickPrice8(tick, stableIsToken0[0]);
        expect(expected === 0n || expected > (1n << 128n) - 1n, `tick ${tick}`).to.equal(true);
        expect(await indicative.read.poolStatus([0n])).to.deep.equal([STATUS.pool, tick, tick, 0n]);
      }
    });

    it("averages the tick cumulatives over the window, rounding toward negative infinity", async () => {
      const { indicative, pools, window } = await stack({ maxTicks: 1_000_000 });
      const w = BigInt(window);
      for (const [older, newer] of [[0n, -3_909n * w], [0n, -3_909n * w - 1n], [0n, -3_909n * w + 1n], [1_000_000n, 1_000_000n + 2_500n * w + 1_799n], [-(2n ** 50n), -(2n ** 50n) - 7n], [5n, 5n], [-9n, -10n]] as const) {
        await pools[0].write.setCumulatives([older, newer]);
        const [, twapTick] = await indicative.read.poolStatus([0n]);
        expect(twapTick, `${older} → ${newer}`).to.equal(averageTick(older, newer, window));
      }
      expect(averageTick(0n, -1n, 1_800)).to.equal(-1);
      expect(averageTick(0n, 1_799n, 1_800)).to.equal(0);
      expect(averageTick(0n, -1_800n, 1_800)).to.equal(-1);
      // A different window divides by its own length.
      const short = await stack({ window: 300, maxTicks: 1_000_000 });
      await short.pools[0].write.setCumulatives([0n, -3_909n * 300n - 1n]);
      expect((await short.indicative.read.poolStatus([0n]))[1]).to.equal(-3_910);
      expect(await short.indicative.read.twapWindow()).to.equal(300);
    });
  });

  describe("the indicative value", () => {
    it("is Σ floor(units × TWAP price / 1e18) with 8 decimals, beside the frozen NAV, as the app computes both", async () => {
      const { indicative, nav, pools, ticks, app, window } = await stack();
      await time.increaseTo(week.at(0, "10:00"));
      const expected = app(ticks);
      const [value, frozenNav, deviationBps, status, index] = await indicative.read.indicativeStatus();
      expect([value, frozenNav, deviationBps, status, index]).to.deep.equal([expected.value8, expected.frozenNav8, expected.deviationBps, STATUS.ok, 0n]);
      expect(expected.status).to.equal("ok");
      // The frozen NAV is GrabitFeedNav's arithmetic over the same answers.
      expect(frozenNav).to.equal(UNITS.reduce((sum, units, at) => sum + (units * ANSWERS[at]) / 10n ** 18n, 0n));
      // Pools 2% above the feeds: about +2%, each holding rounded down on its own.
      const up = ticks.map((tick, at) => tick + (BigInt(STABLE) < BigInt(TOKENS[at]) ? -198 : 198));
      for (const [at, pool] of pools.entries()) await pool.write.setTicks([up[at], up[at], window]);
      const moved = app(up);
      const read = await indicative.read.indicativeStatus();
      expect([read[0], read[2], read[3]]).to.deep.equal([moved.value8, moved.deviationBps, STATUS.ok]);
      expect(Number(read[2])).to.be.within(195, 202);
      expect(read[0]).to.equal(moved.prices8.reduce((sum, price, at) => sum + (UNITS[at] * price) / 10n ** 18n, 0n));
      expect(await nav.read.constituentCount()).to.equal(3n);
    });

    it("serves it in the AggregatorV3 shape, marked indicative in its description", async () => {
      const { indicative, ticks, app, nav, guard, pools, stableIsToken0, feeds } = await stack();
      await time.increaseTo(week.at(5, "10:00"));
      expect(await indicative.read.description()).to.equal("Grabit MAG7 / USD indicative (DEX TWAP)");
      expect(await indicative.read.decimals()).to.equal(8);
      expect(await indicative.read.version()).to.equal(1n);
      const now = BigInt(await time.latest());
      const round = await indicative.read.latestRoundData();
      expect(round).to.deep.equal([now, app(ticks).value8, now - BigInt(WINDOW), now, now]);
      expect(await indicative.read.getRoundData([now])).to.deep.equal(round);
      await expect(indicative.read.getRoundData([now - 1n])).to.be.rejectedWith("NoDataPresent");
      // What it was built from.
      expect(getAddress(await indicative.read.officialNav())).to.equal(getAddress(nav.address));
      expect(getAddress(await indicative.read.guard())).to.equal(getAddress(guard.address));
      expect(getAddress(await indicative.read.stable())).to.equal(STABLE);
      expect([await indicative.read.twapWindow(), await indicative.read.maxTickDeviation(), await indicative.read.maxNavDeviationBps()]).to.deep.equal([WINDOW, INDICATIVE.maxTickDeviation, BigInt(INDICATIVE.maxNavDeviationBps)]);
      expect(await indicative.read.constituentCount()).to.equal(3n);
      for (const [at, pool] of pools.entries()) {
        const [poolAddress, first, feed, units] = await indicative.read.constituent([BigInt(at)]);
        expect([getAddress(poolAddress), first, getAddress(feed), units]).to.deep.equal([getAddress(pool.address), stableIsToken0[at], getAddress(feeds[at].address), UNITS[at]]);
      }
      await expect(indicative.read.constituent([3n])).to.be.rejectedWith("IndexOutOfRange");
      await expect(indicative.read.poolStatus([3n])).to.be.rejectedWith("IndexOutOfRange");
    });

    it("reports WindowNotCovered when a pool's observations do not reach back over the window", async () => {
      const { indicative, pools } = await stack();
      const now = Number(await time.latest());
      // observe() reverts "OLD" and the oldest observation is ten minutes old: too few observations.
      await pools[1].write.setObservations([4, 5, now - 600, true]);
      await pools[1].write.setReverts([false, true, false]);
      expect((await indicative.read.indicativeStatus()).slice(3)).to.deep.equal([STATUS.window, 1n]);
      expect((await indicative.read.poolStatus([1n]))[0]).to.equal(STATUS.window);
      await expect(indicative.read.latestRoundData()).to.be.rejectedWith(new RegExp(`WindowNotCovered\\(1, "${getAddress(pools[1].address)}"\\)`));
      // A ring that is not yet full keeps its oldest observation in slot 0.
      await pools[1].write.setObservations([1, 5, now - 600, false]);
      expect((await indicative.read.poolStatus([1n]))[0]).to.equal(STATUS.window);
      // The same failure with observations old enough is some other fault of the pool.
      await pools[1].write.setObservations([4, 5, now - 7_200, true]);
      expect((await indicative.read.poolStatus([1n]))[0]).to.equal(STATUS.pool);
      await expect(indicative.read.latestRoundData()).to.be.rejectedWith("PoolCallFailed");
      await pools[1].write.setReverts([false, true, true]);
      expect((await indicative.read.poolStatus([1n]))[0]).to.equal(STATUS.pool);
      await pools[1].write.setReverts([true, false, false]);
      expect((await indicative.read.indicativeStatus()).slice(3)).to.deep.equal([STATUS.pool, 1n]);
      await pools[1].write.setReverts([false, false, false]);
      expect((await indicative.read.indicativeStatus())[3]).to.equal(STATUS.ok);
    });

    it("reports TwapSpotDeviation when the average tick is more than the bound from the spot tick", async () => {
      const { indicative, pools, ticks, app } = await stack();
      const bound = INDICATIVE.maxTickDeviation;
      for (const side of [1, -1]) {
        await pools[2].write.setSpot([ticks[2] + side * bound]);
        expect((await indicative.read.indicativeStatus())[3], "at the bound").to.equal(STATUS.ok);
        await pools[2].write.setSpot([ticks[2] + side * (bound + 1)]);
        expect((await indicative.read.indicativeStatus()).slice(3)).to.deep.equal([STATUS.deviation, 2n]);
        expect(app(ticks, [ticks[0], ticks[1], ticks[2] + side * (bound + 1)]).status).to.equal("twap_spot_deviation");
        const [status, twapTick, spotTick, price] = await indicative.read.poolStatus([2n]);
        expect([status, twapTick, spotTick]).to.deep.equal([STATUS.deviation, ticks[2], ticks[2] + side * (bound + 1)]);
        expect(price > 0n).to.equal(true);
      }
      await expect(indicative.read.latestRoundData()).to.be.rejectedWith(new RegExp(`TwapSpotDeviation\\(2, "${getAddress(pools[2].address)}"\\)`));
    });

    it("reports OutsideNavBand when the value is more than the band from the frozen NAV, with both numbers", async () => {
      const { indicative, pools, stableIsToken0, ticks, app, window } = await stack({ bandBps: 500n, maxTicks: 10_000 });
      // 480 ticks is +4.92%, inside a 5% band; 500 ticks is +5.13%, outside it. Then the same downward.
      for (const [shift, inside] of [[480, true], [500, false], [-500, true], [-530, false]] as const) {
        const moved = ticks.map((tick, at) => tick + (stableIsToken0[at] ? -shift : shift));
        for (const [at, pool] of pools.entries()) await pool.write.setTicks([moved[at], moved[at], window]);
        const expected = app(moved);
        const [value, frozenNav, deviationBps, status, index] = await indicative.read.indicativeStatus();
        expect([value, frozenNav, deviationBps, index]).to.deep.equal([expected.value8, expected.frozenNav8, expected.deviationBps, 0n]);
        expect(status, `${shift} ticks`).to.equal(inside ? STATUS.ok : STATUS.band);
        expect(expected.status).to.equal(inside ? "ok" : "outside_nav_band");
        if (!inside) await expect(indicative.read.latestRoundData()).to.be.rejectedWith(new RegExp(`OutsideNavBand\\(${value}, ${frozenNav}\\)`));
      }
    });

    it("reports a feed that cannot be read or holds no positive answer, and uses a frozen answer however old", async () => {
      const { feeds, indicative, ticks, app } = await stack();
      await feeds[1].write.setReverts([true]);
      expect((await indicative.read.indicativeStatus()).slice(3)).to.deep.equal([STATUS.feed, 1n]);
      await expect(indicative.read.latestRoundData()).to.be.rejectedWith("FeedCallFailed");
      await feeds[1].write.setReverts([false]);
      await feeds[1].write.setMalformed([true]);
      expect((await indicative.read.indicativeStatus())[3]).to.equal(STATUS.feed);
      await feeds[1].write.setMalformed([false]);
      await feeds[0].write.push([0n]);
      expect((await indicative.read.indicativeStatus()).slice(3)).to.deep.equal([STATUS.answer, 0n]);
      await expect(indicative.read.latestRoundData()).to.be.rejectedWith("NonPositiveAnswer");
      await feeds[0].write.push([-1n]);
      expect((await indicative.read.indicativeStatus())[3]).to.equal(STATUS.answer);
      await feeds[0].write.push([ANSWERS[0]]);
      // Four days on, every answer is far past GrabitFeedNav's limit; the frozen NAV is still those answers.
      await time.increase(4 * 24 * HOUR);
      const read = await indicative.read.indicativeStatus();
      expect([read[1], read[3]]).to.deep.equal([app(ticks).frozenNav8, STATUS.ok]);
    });
  });

  describe("sessionAwareValue: the official NAV in session, the indicative value outside it", () => {
    it("answers the official NAV while the guard says open, and never the indicative value in its place", async () => {
      const { feeds, fresh, indicative, nav, pools, ticks, window } = await stack();
      await time.increaseTo(week.at(0, "10:00"));
      await fresh();
      // The pools sit 3% away: in session that changes nothing.
      for (const [at, pool] of pools.entries()) await pool.write.setTicks([ticks[at] + 300, ticks[at] + 300, window]);
      const [, official, , officialUpdatedAt] = await nav.read.latestRoundData();
      expect(await indicative.read.sessionAwareValue()).to.deep.equal([official, SOURCE.official, officialUpdatedAt]);
      expect(await indicative.read.sessionAwareStatus()).to.deep.equal([official, SOURCE.official, officialUpdatedAt, 0, STATUS.ok, 0n]);
      // A stale feed in session: GrabitFeedNav's StaleFeed (6) for that constituent, and a revert.
      await time.increaseTo(week.at(1, "10:30"));
      await feeds[0].write.push([ANSWERS[0]]);
      await feeds[2].write.push([ANSWERS[2]]);
      expect(await indicative.read.sessionAwareStatus()).to.deep.equal([0n, SOURCE.official, 0n, 6, STATUS.ok, 1n]);
      await expect(indicative.read.sessionAwareValue()).to.be.rejectedWith(/OfficialNavUnavailable\(6, 1\)/);
    });

    it("answers the indicative value while the guard says closed, however old the feeds are", async () => {
      const { fresh, indicative, nav, pools, stableIsToken0, ticks, app, window } = await stack();
      await time.increaseTo(week.at(4, "19:30"));
      await fresh();
      const [, friday] = await nav.read.latestRoundData();
      // Saturday afternoon: the pools have drifted 1.5% below Friday's NAV.
      const drifted = ticks.map((tick, at) => tick + (stableIsToken0[at] ? 150 : -150));
      for (const [at, pool] of pools.entries()) await pool.write.setTicks([drifted[at], drifted[at], window]);
      await time.increaseTo(week.at(5, "15:00"));
      const expected = app(drifted);
      const now = BigInt(await time.latest());
      expect(await indicative.read.sessionAwareValue()).to.deep.equal([expected.value8, SOURCE.indicative, now]);
      expect(expected.frozenNav8).to.equal(friday);
      expect(Number(expected.deviationBps)).to.be.within(-152, -147);
      // Sunday evening the feeds are 48 hours old: the official NAV refuses them, the indicative value does not need them fresh.
      await time.increaseTo(week.at(6, "19:30"));
      expect((await nav.read.navStatus())[2]).to.equal(6);
      expect((await indicative.read.sessionAwareValue()).slice(0, 2)).to.deep.equal([expected.value8, SOURCE.indicative]);
      expect((await indicative.read.sessionAwareStatus()).slice(3)).to.deep.equal([0, STATUS.ok, 0n]);
      // Closed and not usable: its own error, never a stale official number.
      await pools[0].write.setSpot([drifted[0] + 500]);
      expect((await indicative.read.sessionAwareStatus()).slice(1, 2)).to.deep.equal([SOURCE.indicative]);
      expect((await indicative.read.sessionAwareStatus()).slice(3)).to.deep.equal([0, STATUS.deviation, 0n]);
      await expect(indicative.read.sessionAwareValue()).to.be.rejectedWith("TwapSpotDeviation");
      // Monday 04:00 New York: the session is open again and the official NAV is back once the feeds update.
      await pools[0].write.setSpot([drifted[0]]);
      await time.increaseTo(week.at(7, "04:00"));
      await expect(indicative.read.sessionAwareValue()).to.be.rejectedWith(/OfficialNavUnavailable\(6, 0\)/);
      await fresh();
      expect((await indicative.read.sessionAwareValue())[1]).to.equal(SOURCE.official);
    });
  });

  describe("deployment", () => {
    it("refuses a pool of other tokens, a pool the factory does not name, and mismatched inputs", async () => {
      const { args, factory, guard, nav, pools } = await stack();
      const deploy = (overrides: Parameters<typeof args>[0]) => hre.viem.deployContract("GrabitIndicativeNav", args(overrides) as never);
      // The second pool is not the first token's.
      await expect(deploy({ pools: [pools[1].address, pools[0].address, pools[2].address] })).to.be.rejectedWith(/WrongPool\(0, /);
      await expect(deploy({ pools: [pools[0].address, pools[0].address, pools[2].address] })).to.be.rejectedWith("DuplicatePool");
      await expect(deploy({ pools: [pools[0].address, pools[1].address] })).to.be.rejectedWith("LengthMismatch");
      await expect(deploy({ tokens: [TOKENS[0], TOKENS[1]] })).to.be.rejectedWith("LengthMismatch");
      await expect(deploy({ tokens: [TOKENS[0], TOKENS[1], STABLE] })).to.be.rejectedWith("InvalidAddress");
      // A pool with the right tokens that the factory never registered (any contract can claim two tokens).
      const rogue = await hre.viem.deployContract("MockSlipstreamPool", [STABLE, TOKENS[0], 10]);
      await expect(deploy({ pools: [rogue.address, pools[1].address, pools[2].address] })).to.be.rejectedWith(/WrongPool\(0, /);
      const emptyFactory = await hre.viem.deployContract("MockSlipstreamFactory", []);
      await expect(deploy({ factory: emptyFactory.address })).to.be.rejectedWith(/WrongPool\(0, /);
      await expect(deploy({ factory: zeroAddress })).to.be.rejectedWith("InvalidAddress");
      await expect(deploy({ nav: zeroAddress })).to.be.rejectedWith("InvalidOfficialNav");
      // A guard around something else than this GrabitFeedNav.
      const otherFeed = await hre.viem.deployContract("MockAggregator", [8, "Coinbase NVDA"]);
      const otherGuard = await hre.viem.deployContract("GrabitSessionGuard", [otherFeed.address, 0]);
      await expect(deploy({ guard: otherGuard.address })).to.be.rejectedWith("InvalidGuard");
      await expect(deploy({ guard: zeroAddress })).to.be.rejectedWith("InvalidGuard");
      await expect(deploy({ window: 59 })).to.be.rejectedWith("InvalidWindow");
      await expect(deploy({ window: 7 * 24 * HOUR + 1 })).to.be.rejectedWith("InvalidWindow");
      await expect(deploy({ maxTicks: 0 })).to.be.rejectedWith("InvalidBounds");
      await expect(deploy({ bandBps: 0n })).to.be.rejectedWith("InvalidBounds");
      await expect(deploy({ bandBps: 10_000n })).to.be.rejectedWith("InvalidBounds");
      expect(getAddress(await (await deploy({})).read.officialNav())).to.equal(getAddress(nav.address));
      expect(guard.address).to.not.equal(factory.address);
    });

    it("refuses a pool whose observations cannot cover the window on the day it is deployed", async () => {
      const { args, pools } = await stack();
      const now = Number(await time.latest());
      await pools[2].write.setObservations([0, 1, now - 30, true]);
      await pools[2].write.setReverts([false, true, false]);
      await expect(hre.viem.deployContract("GrabitIndicativeNav", args() as never)).to.be.rejectedWith(new RegExp(`WindowNotCovered\\(2, "${getAddress(pools[2].address)}"\\)`));
      await pools[2].write.setReverts([true, false, false]);
      await expect(hre.viem.deployContract("GrabitIndicativeNav", args() as never)).to.be.rejectedWith("PoolCallFailed");
    });

    it("plans the observation slots a pool would need, without sending anything", () => {
      // The pinned pools: 5,401 slots each, far more than 1,801 (one observation a second for 30 minutes).
      expect(cardinalityPlan({ cardinality: 5_401, cardinalityNext: 5_401, windowSeconds: 1_800, coversNow: true })).to.deep.equal({ ok: true, needed: 1_801, target: null, newSlots: 0, gas: 0n, note: "5,401 observation slots: enough for one observation a second over 30 minutes (1,801)." });
      // A fresh pool has one slot: 1,800 more, about 22,100 gas each plus the call.
      const fresh = cardinalityPlan({ cardinality: 1, cardinalityNext: 1, windowSeconds: 1_800, coversNow: false });
      expect([fresh.ok, fresh.needed, fresh.target, fresh.newSlots]).to.deep.equal([false, 1_801, 1_801, 1_800]);
      expect(fresh.gas).to.equal(1_800n * 22_100n + 50_000n);
      expect(fresh.note).to.match(/increaseObservationCardinalityNext\(1801\)/);
      // Already asked for but not yet grown into: nothing to send, only to wait for trades.
      const pending = cardinalityPlan({ cardinality: 300, cardinalityNext: 2_000, windowSeconds: 1_800, coversNow: false });
      expect([pending.ok, pending.target, pending.newSlots, pending.gas]).to.deep.equal([false, null, 0, 0n]);
      expect(pending.note).to.match(/already asked for 2,000/);
      // Enough slots on paper but not covering the window right now: the pool has not traded enough since they were added.
      const quiet = cardinalityPlan({ cardinality: 2_000, cardinalityNext: 2_000, windowSeconds: 1_800, coversNow: false });
      expect([quiet.ok, quiet.target]).to.deep.equal([false, null]);
      expect(quiet.note).to.match(/does not answer for the window yet/);
      // A sparse pool that covers the window with few slots is fine as it is, and is told what a busy day would need.
      const sparse = cardinalityPlan({ cardinality: 120, cardinalityNext: 120, windowSeconds: 1_800, coversNow: true });
      expect([sparse.ok, sparse.target, sparse.newSlots]).to.deep.equal([true, 1_801, 1_681]);
    });
  });

  describe("the app's reader (lib/stocks/indicative.ts)", () => {
    it("uses the compiled selectors and decodes the contract's and the pool's own answers", async () => {
      const { indicative, pools, ticks, app } = await stack();
      expect(INDICATIVE_STATUS_SELECTOR).to.equal(encodeFunctionData({ abi: indicative.abi, functionName: "indicativeStatus" }));
      expect(INDICATIVE_STATUS.length).to.equal(Object.keys(STATUS).length);
      const publicClient = await hre.viem.getPublicClient();
      const { data } = await publicClient.call({ to: indicative.address, data: INDICATIVE_STATUS_SELECTOR });
      const expected = app(ticks);
      expect(decodeIndicativeStatus(data)).to.deep.equal({ status: "ok", index: 0, value8: expected.value8.toString(), frozenNav8: expected.frozenNav8.toString(), deviationBps: Number(expected.deviationBps) });
      await pools[1].write.setSpot([ticks[1] + 5_000]);
      expect(decodeIndicativeStatus((await publicClient.call({ to: indicative.address, data: INDICATIVE_STATUS_SELECTOR })).data)).to.deep.include({ status: "twap_spot_deviation", index: 1, value8: "0" });
      // The pool reads: observe([1800, 0]) and Slipstream's six-field slot0.
      const poolAbi = parseAbi(["function observe(uint32[] secondsAgos) view returns (int56[], uint160[])", "function slot0() view returns (uint160, int24, uint16, uint16, uint16, bool)"]);
      expect(observeData(1_800)).to.equal(encodeFunctionData({ abi: poolAbi, functionName: "observe", args: [[1_800, 0]] }));
      await pools[0].write.setCumulatives([-123_456_789n, -123_456_789n - 3_909n * 1_800n - 7n]);
      await pools[0].write.setSpot([-3_911]);
      await pools[0].write.setObservations([4_746, 5_401, 1_795_000_000, true]);
      const observed = decodeObserve((await publicClient.call({ to: pools[0].address, data: observeData(1_800) as `0x${string}` })).data);
      expect(observed).to.deep.equal({ older: -123_456_789n, newer: -123_456_789n - 3_909n * 1_800n - 7n });
      expect(averageTick(observed.older, observed.newer, 1_800)).to.equal(-3_910);
      expect(decodeSlot0((await publicClient.call({ to: pools[0].address, data: encodeFunctionData({ abi: poolAbi, functionName: "slot0" }) })).data)).to.deep.equal({ spotTick: -3_911, observationIndex: 4_746, observationCardinality: 5_401, observationCardinalityNext: 5_401 });
    });

    it("costs a view's gas: one slot0 and one observe per pool, one round per feed", async () => {
      const { indicative } = await stack();
      await time.increaseTo(week.at(5, "10:00"));
      const publicClient = await hre.viem.getPublicClient();
      const gasOf = (functionName: "indicativeStatus" | "latestRoundData" | "sessionAwareValue") => publicClient.estimateGas({ to: indicative.address, data: encodeFunctionData({ abi: indicative.abi, functionName }) });
      const report = { indicativeStatus: await gasOf("indicativeStatus"), latestRoundData: await gasOf("latestRoundData"), sessionAwareValueClosed: await gasOf("sessionAwareValue") };
      console.log("      gas with three mock pools (incl. 21,000 base):", Object.entries(report).map(([name, gas]) => `${name} ${gas}`).join(", "));
      for (const gas of Object.values(report)) expect(gas < 250_000n).to.equal(true);
      expect(seconds("2026-11-28T15:00:00Z")).to.equal(1_795_878_000);
    });
  });
});
