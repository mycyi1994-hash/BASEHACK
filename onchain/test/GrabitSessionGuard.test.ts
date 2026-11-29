import { expect } from "chai";
import hre from "hardhat";
import { reset, time } from "@nomicfoundation/hardhat-network-helpers";
import { encodeFunctionData, getAddress, zeroAddress } from "viem";
import { marketSession, newYorkInstant, NYSE_EARLY_CLOSES, NYSE_HOLIDAYS, type ClosedReason } from "../../lib/stocks/market-session";
import { decodeSessionStatus, GUARD_STATES, SESSION_STATUS_SELECTOR } from "../../lib/stocks/session-guard";
import { nextEarlyClose, nextTradingWeeks, nextWeekdayHoliday, nyAt, type TradingWeeks } from "../scripts/_calendar";

/** GrabitSessionGuard.SessionState, in declaration order, keyed by the app's reasons. */
const STATE: Record<"open" | ClosedReason, number> = { open: 0, weekend: 1, holiday: 2, before_open: 3, after_close: 4, calendar: 5, early_close: 6 };
const NAMES = ["Open", "Weekend", "Holiday", "BeforeOpen", "AfterClose", "CalendarExpired", "EarlyClose"];
const HOUR = 3_600;
const DAY = 86_400;
const seconds = (iso: string) => Math.floor(Date.parse(iso) / 1000);
const iso = (unix: number) => new Date(unix * 1000).toISOString();

/** The app's answer for a unix time, in the contract's shape. */
function expected(unix: number): [number, bigint, bigint] {
  const session = marketSession(unix * 1000);
  return [
    STATE[session.reason ?? "open"],
    session.nextOpenAt ? BigInt(seconds(session.nextOpenAt)) : 0n,
    session.closesAt ? BigInt(seconds(session.closesAt)) : 0n,
  ];
}

/** Every New York date of 2026, 2027 and 2028. */
function calendarDates(): string[] {
  const dates: string[] = [];
  for (let day = Date.UTC(2026, 0, 1); day <= Date.UTC(2028, 11, 31); day += DAY * 1000) dates.push(new Date(day).toISOString().slice(0, 10));
  return dates;
}

/** A small deterministic generator, so the random sample is the same on every run. */
function lcg(seed: number) {
  let state = seed >>> 0;
  return () => (state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0) / 2 ** 32;
}

async function deploy() {
  const feed = await hre.viem.deployContract("MockAggregator", [8, "Coinbase NVDA"]);
  await feed.write.setRound([(1n << 64n) + 7n, 18_000_000_000n, BigInt(await time.latest()), (1n << 64n) + 7n]);
  const guard = await hre.viem.deployContract("GrabitSessionGuard", [feed.address]);
  const probe = await hre.viem.deployContract("SessionGuardProbe", []);
  return { feed, guard, probe };
}

type Deployed = Awaited<ReturnType<typeof deploy>>;

/**
 * Moments asked in one call. Hardhat keeps the trace of every nested call of an eth_call in memory:
 * 400 to a call peaked at 8.4 GB for this file, 25 at 2.8 GB, and ran faster.
 */
const BATCH = 25;
/** Compares the contract with the app over `timestamps`, BATCH to a call; returns how many were checked. */
async function compare({ guard, probe }: Deployed, timestamps: number[]): Promise<number> {
  for (let start = 0; start < timestamps.length; start += BATCH) {
    const batch = timestamps.slice(start, start + BATCH);
    const [states, nextOpens, closes] = await probe.read.statusMany([guard.address, batch.map(BigInt)]);
    batch.forEach((unix, index) => {
      const [state, nextOpen, closesAt] = expected(unix);
      const got = [states[index], nextOpens[index], closes[index]];
      if (got[0] !== state || got[1] !== nextOpen || got[2] !== closesAt) {
        throw new Error(`${iso(unix)}: contract ${NAMES[Number(got[0])]} next ${got[1]} closes ${got[2]}; app ${NAMES[state]} next ${nextOpen} closes ${closesAt}`);
      }
    });
  }
  return timestamps.length;
}

describe("GrabitSessionGuard", () => {
  // Other test files move the shared chain's clock far ahead (past 2028); start from a fresh chain at
  // today's time, so the on-chain tests can travel to chosen moments of 2026 to 2028. reset() also
  // clears the fixture snapshots of the files before this one.
  // The tests that travel go to the next whole trading week after today (scripts/_calendar.ts), so they
  // keep working on any date the calendar covers; the views compare fixed moments without travelling.
  let week: TradingWeeks;
  before(async () => {
    await reset();
    week = nextTradingWeeks(Number(await time.latest()) + 3_600);
  });
  let snapshot: string;
  beforeEach(async () => { snapshot = await hre.network.provider.request({ method: "evm_snapshot", params: [] }) as string; });
  // Time travel in these tests must not leak into the other test files.
  afterEach(async () => { await hre.network.provider.request({ method: "evm_revert", params: [snapshot] }); });

  describe("calendar, against the app's lib/stocks/market-session.ts", () => {
    it("agrees at every hour boundary from 30 Dec 2025 to 2 Jan 2029", async function () {
      // 26,377 moments in 1,056 calls: about 30 seconds alone, longer on a busy machine.
      this.timeout(240_000);
      const deployed = await deploy();
      const hours: number[] = [];
      for (let unix = seconds("2025-12-30T00:00:00Z"); unix <= seconds("2029-01-02T00:00:00Z"); unix += HOUR) hours.push(unix);
      expect(await compare(deployed, hours)).to.equal(1_099 * 24 + 1);
    });

    it("agrees one second either side of 04:00, 17:00 and 20:00 New York time on every day of 2026, 2027 and 2028", async function () {
      this.timeout(120_000);
      const deployed = await deploy();
      const edges = calendarDates().flatMap(date => {
        const open = newYorkInstant(date, 4 * 60).getTime() / 1000;
        const early = newYorkInstant(date, 17 * 60).getTime() / 1000;
        const close = newYorkInstant(date, 20 * 60).getTime() / 1000;
        return [open - 1, open, early - 1, early, close - 1, close];
      });
      expect(await compare(deployed, edges)).to.equal((365 + 365 + 366) * 6);
    });

    it("agrees across every daylight-saving change, the calendar's ends, every holiday and a random sample", async function () {
      this.timeout(120_000);
      const deployed = await deploy();
      // Changes at 02:00 local: 07:00Z in March, 06:00Z in November.
      const changes = ["2025-03-09T07:00:00Z", "2025-11-02T06:00:00Z", "2026-03-08T07:00:00Z", "2026-11-01T06:00:00Z", "2027-03-14T07:00:00Z", "2027-11-07T06:00:00Z", "2028-03-12T07:00:00Z", "2028-11-05T06:00:00Z", "2029-03-11T07:00:00Z"];
      // The calendar is New York's 2026 to 2028: from 2026-01-01 00:00 EST to 2029-01-01 00:00 EST.
      // 2028-01-01T05:00:00Z, the old calendar's end, is now an ordinary Saturday.
      const ends = ["2026-01-01T05:00:00Z", "2028-01-01T05:00:00Z", "2029-01-01T05:00:00Z"];
      const around = [...changes, ...ends].map(seconds).flatMap(unix => [unix - 3_601, unix - 1, unix, unix + 1, unix + 3_600]);
      const special = [...Object.keys(NYSE_HOLIDAYS), ...Object.keys(NYSE_EARLY_CLOSES)];
      const holidays = special.flatMap(date => [0, 4 * 60, 12 * 60, 17 * 60 - 1, 17 * 60, 18 * 60 + 30, 20 * 60 - 1, 20 * 60, 23 * 60 + 59].map(minute => newYorkInstant(date, minute).getTime() / 1000));
      const random = lcg(20261128);
      const from = seconds("2025-06-01T00:00:00Z");
      const to = seconds("2029-06-01T00:00:00Z");
      const sample = Array.from({ length: 6_000 }, () => from + Math.floor(random() * (to - from)));
      expect(await compare(deployed, [...around, ...holidays, ...sample])).to.equal(around.length + (29 + 5) * 9 + 6_000);
    });

    it("names the session's state at the edges in New York time, in EST and EDT", async () => {
      const { guard } = await deploy();
      const at = async (when: string) => (await guard.read.sessionStatusAt([BigInt(seconds(when))]))[0];
      // Monday 30 Nov 2026, EST: 04:00 is 09:00Z, 20:00 is 01:00Z on Tuesday.
      expect(await at("2026-11-30T08:59:59Z")).to.equal(STATE.before_open);
      expect(await at("2026-11-30T09:00:00Z")).to.equal(STATE.open);
      expect(await at("2026-12-01T00:59:59Z")).to.equal(STATE.open);
      expect(await at("2026-12-01T01:00:00Z")).to.equal(STATE.after_close);
      // Thursday 24 Sep 2026, EDT: 04:00 is 08:00Z, 20:00 is 00:00Z on Friday.
      expect(await at("2026-09-24T07:59:59Z")).to.equal(STATE.before_open);
      expect(await at("2026-09-24T08:00:00Z")).to.equal(STATE.open);
      expect(await at("2026-09-24T23:59:59Z")).to.equal(STATE.open);
      expect(await at("2026-09-25T00:00:00Z")).to.equal(STATE.after_close);
      expect(await at("2026-11-28T15:00:00Z")).to.equal(STATE.weekend);
      expect(await at("2026-11-26T15:00:00Z")).to.equal(STATE.holiday);
      expect(await at("2027-12-24T15:00:00Z")).to.equal(STATE.holiday, "Christmas Day (observed)");
      // Thursday 24 Dec 2026, an NYSE early close (EST): open to 17:00 (22:00Z), EarlyClose to midnight.
      expect(await at("2026-12-24T20:00:00Z")).to.equal(STATE.open, "15:00 on an early-close day");
      expect(await at("2026-12-24T21:59:59Z")).to.equal(STATE.open);
      expect(await at("2026-12-24T22:00:00Z")).to.equal(STATE.early_close);
      expect(await at("2026-12-25T04:59:59Z")).to.equal(STATE.early_close, "23:59:59");
      expect(await at("2026-12-25T05:00:00Z")).to.equal(STATE.holiday);
      // Monday 3 July 2028 (EDT): 17:00 is 21:00Z; the ordinary Friday before stays open to 20:00.
      expect(await at("2028-07-03T20:59:59Z")).to.equal(STATE.open);
      expect(await at("2028-07-03T21:00:00Z")).to.equal(STATE.early_close);
      expect(await at("2028-06-30T23:59:59Z")).to.equal(STATE.open);
      // 2028: no New Year's Day holiday; Monday 3 January is a session, Monday 17 January is MLK Day.
      expect(await at("2027-12-31T15:00:00Z")).to.equal(STATE.open);
      expect(await at("2028-01-03T15:00:00Z")).to.equal(STATE.open);
      expect(await at("2028-01-17T15:00:00Z")).to.equal(STATE.holiday);
      expect(await at("2028-12-25T15:00:00Z")).to.equal(STATE.holiday);
    });

    it("reports the next open across weekends, holidays and the spring change, and none past the calendar", async () => {
      const { guard } = await deploy();
      const status = async (when: string) => guard.read.sessionStatusAt([BigInt(seconds(when))]);
      // Friday 6 March 2026 after the close (EST) reopens Monday 9 March at 04:00 EDT, 08:00Z.
      expect(await status("2026-03-07T01:00:00Z")).to.deep.equal([STATE.after_close, BigInt(seconds("2026-03-09T08:00:00Z")), 0n]);
      // Christmas Day 2026 (a Friday) reopens Monday 28 December.
      expect((await status("2026-12-25T02:00:00Z"))[1]).to.equal(BigInt(seconds("2026-12-28T09:00:00Z")));
      // While open: today's open and close.
      expect(await status("2026-11-30T12:00:00Z")).to.deep.equal([STATE.open, BigInt(seconds("2026-11-30T09:00:00Z")), BigInt(seconds("2026-12-01T01:00:00Z"))]);
      // An early close: open until 17:00 (22:00Z), then closed until Monday; Christmas Eve 2026 reopens 83 hours later.
      expect(await status("2026-11-27T15:00:00Z")).to.deep.equal([STATE.open, BigInt(seconds("2026-11-27T09:00:00Z")), BigInt(seconds("2026-11-27T22:00:00Z"))]);
      expect(await status("2026-11-27T22:00:00Z")).to.deep.equal([STATE.early_close, BigInt(seconds("2026-11-30T09:00:00Z")), 0n]);
      expect(await status("2026-12-24T22:00:00Z")).to.deep.equal([STATE.early_close, BigInt(seconds("2026-12-28T09:00:00Z")), 0n]);
      expect(await status("2028-07-03T21:00:00Z")).to.deep.equal([STATE.early_close, BigInt(seconds("2028-07-05T08:00:00Z")), 0n]);
      // Friday 31 Dec 2027 after the close: Monday 3 Jan 2028 (1 Jan 2028 is a Saturday, no holiday observed).
      expect(await status("2028-01-01T02:00:00Z")).to.deep.equal([STATE.after_close, BigInt(seconds("2028-01-03T09:00:00Z")), 0n]);
      expect(await status("2028-01-01T05:00:00Z")).to.deep.equal([STATE.weekend, BigInt(seconds("2028-01-03T09:00:00Z")), 0n]);
      // Friday 29 Dec 2028 after the close: the next trading day is in 2029, outside the calendar.
      expect(await status("2028-12-30T02:00:00Z")).to.deep.equal([STATE.after_close, 0n, 0n]);
      expect(await status("2028-12-31T15:00:00Z")).to.deep.equal([STATE.weekend, 0n, 0n]);
      expect(await status("2029-01-01T05:00:00Z")).to.deep.equal([STATE.calendar, 0n, 0n]);
      expect(await status("2025-12-31T15:00:00Z")).to.deep.equal([STATE.calendar, 0n, 0n]);
      expect(await guard.read.CALENDAR_END()).to.equal(BigInt(seconds("2029-01-01T05:00:00Z")));
      expect(await guard.read.LAST_CALENDAR_DAY()).to.equal(BigInt(Date.parse("2028-12-31T00:00:00Z") / 1000 / DAY));
    });

    it("carries the app's holiday table, day by day", async () => {
      const { guard } = await deploy();
      const holidayDays = new Set(Object.keys(NYSE_HOLIDAYS).map(date => Date.parse(`${date}T00:00:00Z`) / 1000 / DAY));
      for (let day = Number(await guard.read.FIRST_CALENDAR_DAY()) - 3; day <= Number(await guard.read.LAST_CALENDAR_DAY()) + 3; day += 1) {
        expect(await guard.read.isHoliday([BigInt(day)])).to.equal(holidayDays.has(day), iso(day * DAY));
      }
      expect(holidayDays.size).to.equal(29);
    });

    it("carries the app's early-close table, day by day, closing those days at 17:00", async () => {
      const { guard } = await deploy();
      const earlyDays = new Set(Object.keys(NYSE_EARLY_CLOSES).map(date => Date.parse(`${date}T00:00:00Z`) / 1000 / DAY));
      expect(earlyDays.size).to.equal(5);
      for (let day = Number(await guard.read.FIRST_CALENDAR_DAY()) - 3; day <= Number(await guard.read.LAST_CALENDAR_DAY()) + 3; day += 1) {
        expect(await guard.read.isEarlyCloseDay([BigInt(day)])).to.equal(earlyDays.has(day), iso(day * DAY));
      }
      expect(await guard.read.EARLY_CLOSE_MINUTE()).to.equal(17n * 60n);
      for (const date of Object.keys(NYSE_EARLY_CLOSES)) {
        const close = BigInt(newYorkInstant(date, 17 * 60).getTime() / 1000);
        expect((await guard.read.sessionStatusAt([close - 1n]))[2], date).to.equal(close);
        expect((await guard.read.sessionStatusAt([close]))[0], date).to.equal(STATE.early_close);
        expect(await guard.read.isHoliday([BigInt(Date.parse(`${date}T00:00:00Z`) / 1000 / DAY)]), date).to.equal(false);
      }
    });
  });

  describe("on chain now", () => {
    it("is open, and passes the feed's round through, only while the session is open", async () => {
      const { feed, guard } = await deploy();
      // Monday at 10:00 New York.
      await time.increaseTo(week.at(0, "10:00"));
      expect(await guard.read.isSessionOpen()).to.equal(true);
      const round = await feed.read.latestRoundData();
      expect(await guard.read.latestRoundData()).to.deep.equal(round);
      expect(await guard.read.latestRoundDataUnchecked()).to.deep.equal(round);
      const [state, nextOpen, closesAt] = await guard.read.sessionStatus();
      expect([state, nextOpen, closesAt]).to.deep.equal(expected(await time.latest()));
      expect(closesAt).to.equal(BigInt(week.at(0, "20:00")));
    });

    it("reverts the strict read with MarketClosed and the next open while closed, and the unchecked read still answers", async () => {
      const { feed, guard } = await deploy();
      // Monday at 20:00:00 New York: the session has just closed.
      await time.increaseTo(week.at(0, "20:00"));
      expect(await guard.read.isSessionOpen()).to.equal(false);
      // AfterClose (4), reopening Tuesday at 04:00 New York.
      await expect(guard.read.latestRoundData()).to.be.rejectedWith(new RegExp(`MarketClosed\\(4, ${week.at(1, "04:00")}\\)`));
      expect(await guard.read.latestRoundDataUnchecked()).to.deep.equal(await feed.read.latestRoundData());
      // A Saturday gives Weekend (1).
      await time.increaseTo(week.at(5, "10:00"));
      await expect(guard.read.latestRoundData()).to.be.rejectedWith(/MarketClosed\(1, /);
    });

    it("is closed for good past the calendar", async () => {
      const { guard } = await deploy();
      await time.increaseTo(seconds("2029-01-02T15:00:00Z"));
      expect(await guard.read.sessionStatus()).to.deep.equal([STATE.calendar, 0n, 0n]);
      await expect(guard.read.latestRoundData()).to.be.rejectedWith(/MarketClosed\(5, 0\)/);
    });

    it("closes at 17:00 New York on the next NYSE early-close day, and reverts the strict read from then", async () => {
      const { feed, guard } = await deploy();
      const early = nextEarlyClose(Number(await time.latest()) + 3_600);
      await time.increaseTo(nyAt(early.date, "16:59"));
      expect(await guard.read.isSessionOpen()).to.equal(true);
      expect(await guard.read.sessionStatus()).to.deep.equal([STATE.open, BigInt(nyAt(early.date, "04:00")), BigInt(nyAt(early.date, "17:00"))]);
      expect(await guard.read.latestRoundData()).to.deep.equal(await feed.read.latestRoundData());
      await time.increaseTo(nyAt(early.date, "17:00"));
      expect(await guard.read.isSessionOpen()).to.equal(false);
      expect(await guard.read.sessionStatus()).to.deep.equal(expected(await time.latest()));
      await expect(guard.read.latestRoundData()).to.be.rejectedWith(new RegExp(`MarketClosed\\(6, ${seconds(early.nextOpenAt)}\\)`));
      expect(await guard.read.latestRoundDataUnchecked()).to.deep.equal(await feed.read.latestRoundData());
    });

    it("passes decimals, the description and past rounds through unchanged", async () => {
      const { feed, guard } = await deploy();
      expect(await guard.read.decimals()).to.equal(8);
      expect(await guard.read.description()).to.equal("Coinbase NVDA");
      expect(await guard.read.version()).to.equal(2n);
      expect(getAddress(await guard.read.feed())).to.equal(getAddress(feed.address));
      const [roundId] = await feed.read.latestRoundData();
      expect(await guard.read.getRoundData([roundId])).to.deep.equal(await feed.read.getRoundData([roundId]));
      await expect(guard.read.getRoundData([roundId + 1n])).to.be.rejectedWith("no data");
      // A feed that stops answering makes the reads revert, never answer something else.
      await time.increaseTo(week.at(0, "10:00"));
      await feed.write.setReverts([true]);
      await expect(guard.read.latestRoundData()).to.be.rejectedWith("MockAggregator: reverts");
    });

    it("refuses an address that is not a feed", async () => {
      await expect(hre.viem.deployContract("GrabitSessionGuard", [zeroAddress])).to.be.rejectedWith("InvalidFeed");
      const notAFeed = await hre.viem.deployContract("SessionGuardProbe", []);
      await expect(hre.viem.deployContract("GrabitSessionGuard", [notAFeed.address])).to.be.rejected;
    });

    it("answers isSessionOpen() from the same state as sessionStatus(), hour by hour through a week and a holiday", async () => {
      const { guard } = await deploy();
      const moments: number[] = [];
      // Sunday 19:30 New York before the week to the next Monday at 07:30, then the next weekday holiday after it and its reopening.
      for (let unix = week.at(-1, "19:30"); unix <= week.at(7, "07:30"); unix += HOUR) moments.push(unix);
      const holiday = nextWeekdayHoliday(week.at(7, "08:00"));
      moments.push(nyAt(holiday.date, "10:00"), seconds(holiday.nextOpenAt));
      let open = 0;
      for (const unix of moments) {
        await time.increaseTo(unix);
        const [state] = await guard.read.sessionStatus();
        expect(await guard.read.isSessionOpen(), iso(unix)).to.equal(state === STATE.open);
        expect(state, iso(unix)).to.equal(expected(unix)[0]);
        if (state === STATE.open) open++;
      }
      expect(open).to.equal(5 * 16 + 4 + 1, "16 open hours each weekday, four on the next Monday to 07:30, and the open after the holiday");
    });

    it("costs little gas to read, even on the slowest next-open search", async () => {
      const { guard } = await deploy();
      const publicClient = await hre.viem.getPublicClient();
      const gasOf = async (functionName: "isSessionOpen" | "sessionStatus" | "latestRoundData") =>
        publicClient.estimateGas({ to: guard.address, data: encodeFunctionData({ abi: guard.abi, functionName }) });
      const report: Record<string, bigint> = {};
      // Open on a Monday morning; and the Thursday before the next Friday holiday at 21:00 New York,
      // after the close, whose next-open search passes the holiday and the weekend to Monday.
      await time.increaseTo(week.at(0, "10:00"));
      report.isSessionOpenOpen = await gasOf("isSessionOpen");
      report.latestRoundDataOpen = await gasOf("latestRoundData");
      report.sessionStatusOpen = await gasOf("sessionStatus");
      // From 17:00 the state also asks whether the day is an early close.
      await time.increaseTo(week.at(0, "18:00"));
      report.isSessionOpenEvening = await gasOf("isSessionOpen");
      await time.increaseTo(nyAt(nextWeekdayHoliday(week.at(0, "19:00"), { friday: true }).eve, "21:00"));
      report.sessionStatusThursdayNight = await gasOf("sessionStatus");
      console.log("      gas (incl. 21,000 base):", Object.entries(report).map(([name, gas]) => `${name} ${gas}`).join(", "));
      for (const gas of Object.values(report)) expect(gas < 80_000n).to.equal(true);
    });
  });

  describe("the app's reader (lib/stocks/session-guard.ts)", () => {
    it("uses the compiled selector and decodes the contract's own answer", async () => {
      const { guard } = await deploy();
      expect(SESSION_STATUS_SELECTOR).to.equal(encodeFunctionData({ abi: guard.abi, functionName: "sessionStatus" }));
      expect(GUARD_STATES.length).to.equal(NAMES.length);
      await time.increaseTo(week.at(5, "10:00"));
      const publicClient = await hre.viem.getPublicClient();
      const { data } = await publicClient.call({ to: guard.address, data: SESSION_STATUS_SELECTOR });
      expect(decodeSessionStatus(data)).to.deep.equal({ state: "weekend", nextOpenAt: week.iso(7, "04:00"), closesAt: null });
    });
  });

  describe("SessionAwareConsumer (example)", () => {
    it("values a position only while the session is open, and passes MarketClosed on to its caller", async () => {
      const { feed, guard } = await deploy();
      const consumer = await hre.viem.deployContract("SessionAwareConsumer", [guard.address, 25n * 3600n]);
      await time.increaseTo(week.at(0, "10:00"));
      await feed.write.push([18_000_000_000n]); // $180.00000000, answered now
      // 2.5 tokens at $180 = $450, in 18 decimals.
      expect(await consumer.read.settlementValue([25n * 10n ** 17n])).to.equal(450n * 10n ** 18n);
      expect(await consumer.read.canSettle()).to.deep.equal([true, 0, BigInt(week.at(0, "04:00"))]);
      await time.increaseTo(week.at(0, "20:00") + 1);
      await expect(consumer.read.settlementValue([10n ** 18n])).to.be.rejectedWith(/MarketClosed\(4, /);
      expect(await consumer.read.canSettle()).to.deep.equal([false, STATE.after_close, BigInt(week.at(1, "04:00"))]);
    });

    it("still applies its own staleness limit while the session is open", async () => {
      const { feed, guard } = await deploy();
      const consumer = await hre.viem.deployContract("SessionAwareConsumer", [guard.address, 3600n]);
      await time.increaseTo(week.at(0, "10:00"));
      await feed.write.push([18_000_000_000n]);
      await time.increaseTo(week.at(0, "11:00") + 30);
      await expect(consumer.read.settlementValue([10n ** 18n])).to.be.rejectedWith("StalePrice");
      await feed.write.push([0n]);
      await expect(consumer.read.settlementValue([10n ** 18n])).to.be.rejectedWith("InvalidPrice");
    });
  });
});
