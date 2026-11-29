import { TEST_DEPLOYMENT } from "./_deployment";
import { setTestDeployment } from "../../lib/deployment";
import { expect } from "chai";
import hre from "hardhat";
import { loadFixture, reset, time } from "@nomicfoundation/hardhat-network-helpers";
import { keccak256, maxUint256, toBytes, toEventSelector, toFunctionSelector, type AbiItem, type Address } from "viem";
import { productKey, toBytes32 } from "../../relayer/src/ids";
import { putPrice, YEAR_SECONDS } from "../../lib/calls/black-scholes";
import { checkSettlement, firstRecordAtOrAfter, withPremiumSlippage } from "../../lib/calls/desk";
import {
  PUT_DESK_ERRORS, PUT_DESK_EVENTS, PUT_DESK_RULES, PUT_DESK_SELECTORS, PUT_DESK_TERMS, PUT_PREMIUM_TOLERANCE_MICROS, capacityFor, checkPutPremium,
  putDeskCalls, putDeskFilled, putPayoutFor, putPremiumCost, putPremiumPerShareMicros, putReserveFor, putStrikeFor, readPutDesk,
} from "../../lib/puts/desk";
import { marketSession } from "../../lib/stocks/market-session";
import { nextTradingWeeks } from "../scripts/_calendar";
import type { FundReceipt } from "../../lib/stocks/fund";

const MAG7 = productKey("mag7");
const USD = 1_000_000n;
const SHARE = 1_000_000n;
const WAD = 10n ** 18n;
const DAY = 86_400;
const HOUR = 3_600;
const STRIKE_BPS = 200n;
const VOL = 300_000_000_000_000_000n; // 30%
const RATE = 40_000_000_000_000_000n; // 4%
const NAV = 100n * USD;
const STRIKE = 98n * USD;

/** The revert reasons in a viem error and its causes. */
function errorNames(error: unknown): string {
  const parts: string[] = [];
  let current = error as Record<string, unknown> | undefined;
  for (let depth = 0; current && depth < 10; depth++) {
    const data = current.data as Record<string, unknown> | undefined;
    if (data && typeof data.errorName === "string") parts.push(data.errorName);
    if (typeof current.details === "string") parts.push(current.details);
    if (typeof current.shortMessage === "string") parts.push(current.shortMessage);
    current = current.cause as Record<string, unknown> | undefined;
  }
  return parts.join(" ");
}

async function reverts(promise: Promise<unknown>, name: string) {
  try {
    await promise;
  } catch (error) {
    expect(errorNames(error)).to.contain(name);
    return;
  }
  throw new Error(`expected ${name}`);
}

/** A small deterministic generator, so the random cases are the same on every run. */
function lcg(seed: number) {
  let state = seed >>> 0;
  return () => (state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0) / 2 ** 32;
}

async function deployDesk() {
  const [admin, relayer, alice, bob, carol, dave, erin] = await hre.viem.getWalletClients();
  const publicClient = await hre.viem.getPublicClient();
  const registry = await hre.viem.deployContract("GrabitNavRegistry", [admin.account.address, relayer.account.address]);
  const dollar = await hre.viem.deployContract("GrabitDemoDollar", [admin.account.address]);
  const fund = await hre.viem.deployContract("GrabitBasketFund", ["Grabit MAG7 Basket", "MAG7", dollar.address, registry.address, MAG7, admin.account.address]);
  await dollar.write.setMinter([fund.address]);
  const desk = await hre.viem.deployContract("GrabitPutDesk", [fund.address, STRIKE_BPS, VOL, RATE]);
  const probe = await hre.viem.deployContract("BlackScholesProbe", []);
  let holdings = 1;
  /** Publishes a NAV record effective at `at` (default: now), mined at `at` or later. */
  async function publish(nav: bigint, at?: number) {
    const now = await time.latest();
    const effectiveAt = at ?? now + 1;
    if (effectiveAt > now) await time.setNextBlockTimestamp(effectiveAt);
    const hash = toBytes32((holdings++).toString(16).padStart(64, "0"));
    await registry.write.publishNav([MAG7, nav, 0n, hash, BigInt(effectiveAt)], { account: relayer.account });
    return { navMicros: nav, sharesOutstandingMicros: 0n, holdingsHash: hash, effectiveAt };
  }
  /** Writers deposit dUSD collateral with an exact approval. */
  async function depositFor(wallet: typeof admin, dollars: bigint) {
    await dollar.write.approve([desk.address, dollars], { account: wallet.account });
    await desk.write.deposit([dollars], { account: wallet.account });
  }
  /** Buys puts with an exact approval of the quote; returns the premium paid (a block later, it can be a little lower). */
  async function buy(wallet: typeof admin, shares: bigint) {
    const [, cost] = await desk.read.quote([shares]);
    const id = await desk.read.lastStartedEpoch();
    const before = await desk.read.premiumPaidOf([id, wallet.account.address]);
    await dollar.write.approve([desk.address, cost], { account: wallet.account });
    await desk.write.buyPuts([shares, cost], { account: wallet.account });
    return (await desk.read.premiumPaidOf([id, wallet.account.address])) - before;
  }
  async function gasOf(hash: `0x${string}`) {
    return (await publicClient.waitForTransactionReceipt({ hash })).gasUsed;
  }
  await publish(NAV);
  // Every wallet claims its 10,000 demo dollars (the demo dollar's daily claim).
  for (const wallet of [alice, bob, carol, dave, erin]) await dollar.write.claim({ account: wallet.account });
  return { registry, dollar, fund, desk, probe, admin, relayer, alice, bob, carol, dave, erin, publicClient, publish, depositFor, buy, gasOf };
}

/** An epoch started at a NAV of $100 (strike $98), with alice's $3,000 and bob's $1,000 of collateral. */
async function liveEpoch() {
  const context = await deployDesk();
  const { alice, bob, depositFor, desk, publish } = context;
  await depositFor(alice, 3_000n * USD);
  await depositFor(bob, 1_000n * USD);
  await publish(NAV);
  await desk.write.startEpoch();
  const epoch = await desk.read.epoch([1n]);
  return { ...context, epoch };
}

async function expireAt(context: Awaited<ReturnType<typeof liveEpoch>>, nav: bigint) {
  await time.increaseTo(Number(context.epoch.expiry) + 60);
  return context.publish(nav);
}

async function settleAt(context: Awaited<ReturnType<typeof liveEpoch>>, nav: bigint) {
  await expireAt(context, nav);
  await context.desk.write.submitLatestSettlement([1n]);
  await time.increase(PUT_DESK_RULES.challengeSeconds);
  await context.desk.write.settle([1n]);
  return context.desk.read.epoch([1n]);
}

describe("GrabitPutDesk", () => {
  // Other test files move the shared chain's clock far ahead (past 2028); start from a fresh chain at
  // today's time, so the weekend-expiry test finds whole trading weeks in the calendar (2026–2028).
  // reset() also clears the fixture snapshots of the files before this one.
  before(async () => { await reset(); });

  describe("Black–Scholes puts on chain", () => {
    it("prices puts within a micro of the app's double-precision function over 1,620 inputs", async () => {
      const { probe } = await loadFixture(deployDesk);
      const spots = [5n * USD, 100n * USD, 437_250_000n, 2_500n * USD];
      const moneyness = [0.5, 0.8, 0.95, 0.98, 1, 1.02, 1.1, 1.3, 1.5];
      const times = [3_600, DAY, 7 * DAY, 30 * DAY, YEAR_SECONDS];
      const vols = [0.05, 0.3, 1.2];
      const rates = [0, 0.04, 0.15];
      const cases: Array<[bigint, bigint, number, number, number]> = [];
      for (const spot of spots) for (const m of moneyness) for (const t of times) for (const vol of vols) for (const rate of rates) {
        cases.push([spot, BigInt(Math.round(Number(spot) * m)), t, vol, rate]);
      }
      expect(cases.length).to.equal(1_620);
      let worst = 0;
      let worstRelative = 0;
      let worstParity = 0;
      const wad = (value: number) => BigInt(Math.round(value * 1e6)) * 10n ** 12n;
      // Twenty prices a call: Hardhat keeps a trace of every call, and a call that prices hundreds takes
      // gigabytes of it (4.6 GB for this test at 180 a call, 1.7 GB at 20).
      for (let start = 0; start < cases.length; start += 20) {
        const batch = cases.slice(start, start + 20);
        const args = [batch.map(c => c[0]), batch.map(c => c[1]), batch.map(c => BigInt(c[2])), batch.map(c => wad(c[3])), batch.map(c => wad(c[4]))] as const;
        const [puts, calls] = await Promise.all([probe.read.putPrices([...args]), probe.read.callPrices([...args])]);
        batch.forEach(([spot, strike, t, vol, rate], index) => {
          const app = putPrice(Number(spot) / 1e6, Number(strike) / 1e6, t / YEAR_SECONDS, vol, rate) * 1e6;
          const difference = Math.abs(Number(puts[index]) - app);
          worst = Math.max(worst, difference);
          if (app > 1_000_000) worstRelative = Math.max(worstRelative, difference / app);
          // The contract rounds down to the micro; the rest is fixed-point error far below it.
          expect(difference, `S=${spot} K=${strike} t=${t} σ=${vol} r=${rate}: chain ${puts[index]} app ${app}`).to.be.lessThan(1.001);
          const rounded = putPremiumPerShareMicros(spot, strike, t, { volatility: vol, rate }) - puts[index];
          expect(rounded >= -1n && rounded <= 1n, `the app's rounded figure is ${rounded} micros off`).to.equal(true);
          // Put–call parity on chain: C − P = S − K·e^(−rT), to the two roundings down.
          const forward = Number(spot) - Number(strike) * Math.exp(-rate * t / YEAR_SECONDS);
          const parity = Math.abs(Number(calls[index]) - Number(puts[index]) - forward);
          worstParity = Math.max(worstParity, parity);
          expect(parity, `parity S=${spot} K=${strike} t=${t}`).to.be.lessThan(2.01);
        });
      }
      console.log(`      largest put difference from the app: ${worst.toFixed(6)} micros; relative, above $1: ${worstRelative.toExponential(2)}; put–call parity within ${worstParity.toFixed(6)} micros`);
      expect(BigInt(Math.ceil(worst)) <= PUT_PREMIUM_TOLERANCE_MICROS).to.equal(true);
    });

    it("matches the textbook put and the limits a put has", async () => {
      const { probe } = await loadFixture(deployDesk);
      // S = K = 100, one year, 20% volatility, 5% rate: 5.5735 (Hull's example, by put–call parity from 10.4506).
      const textbook = await probe.read.putPrice([100n * USD, 100n * USD, BigInt(YEAR_SECONDS), 2n * 10n ** 17n, 5n * 10n ** 16n]);
      expect(Number(textbook) / 1e6).to.be.closeTo(5.5735, 1e-4);
      // At expiry, or with no volatility, it is worth what it pays.
      expect(await probe.read.putPrice([90n * USD, 100n * USD, 0n, VOL, RATE])).to.equal(10n * USD);
      expect(await probe.read.putPrice([110n * USD, 100n * USD, 0n, VOL, RATE])).to.equal(0n);
      expect(await probe.read.putPrice([110n * USD, 100n * USD, BigInt(DAY), 0n, RATE])).to.equal(0n);
      // Never more than the strike, never below what it pays now less the strike's interest.
      const deep = await probe.read.putPrice([1n * USD, 100n * USD, BigInt(30 * DAY), VOL, RATE]);
      const discounted = 100 * Math.exp(-0.04 * 30 / 365) - 1;
      expect(deep <= 100n * USD).to.equal(true);
      expect(Number(deep) / 1e6).to.be.closeTo(discounted, 1e-5);
      // Far out of the money a short put is worth nothing.
      expect(await probe.read.putPrice([400n * USD, 100n * USD, BigInt(DAY), VOL, RATE])).to.equal(0n);
      await reverts(probe.read.putPrice([0n, 100n * USD, BigInt(DAY), VOL, RATE]), "InvalidInput");
      await reverts(probe.read.putPrice([100n * USD, 0n, BigInt(DAY), VOL, RATE]), "InvalidInput");
      await reverts(probe.read.putPrice([100n * USD, 100n * USD, BigInt(11 * YEAR_SECONDS), VOL, RATE]), "InvalidInput");
    });

    it("costs under 60k gas for one put price", async () => {
      const { probe } = await loadFixture(deployDesk);
      const [, gas] = await probe.read.putPriceGas([100n * USD, 98n * USD, BigInt(7 * DAY), VOL, RATE]);
      console.log(`      one on-chain Black–Scholes put price: ${gas} gas`);
      expect(gas < 60_000n).to.equal(true);
    });
  });

  describe("terms", () => {
    it("takes its fund, dollar and registry from the fund, and has no owner or setter", async () => {
      const { desk, fund, dollar, registry } = await loadFixture(deployDesk);
      expect((await desk.read.fund()).toLowerCase()).to.equal(fund.address.toLowerCase());
      expect((await desk.read.dollar()).toLowerCase()).to.equal(dollar.address.toLowerCase());
      expect((await desk.read.registry()).toLowerCase()).to.equal(registry.address.toLowerCase());
      expect(await desk.read.productId()).to.equal(MAG7);
      expect([await desk.read.strikeBps(), await desk.read.volatilityWad(), await desk.read.rateWad()]).to.deep.equal([STRIKE_BPS, VOL, RATE]);
      expect([await desk.read.EPOCH_DURATION(), await desk.read.SALES_CLOSE(), await desk.read.CHALLENGE_WINDOW(), await desk.read.VOID_AFTER()])
        .to.deep.equal([BigInt(PUT_DESK_RULES.epochSeconds), BigInt(PUT_DESK_RULES.salesCloseSeconds), BigInt(PUT_DESK_RULES.challengeSeconds), BigInt(PUT_DESK_RULES.voidAfterSeconds)]);
      const abi = (await hre.artifacts.readArtifact("GrabitPutDesk")).abi as readonly AbiItem[];
      const names = abi.filter(item => item.type === "function").map(item => (item as { name: string }).name);
      for (const word of [/owner/i, /admin/i, /pause/i, /^set[A-Z]/, /rescue/i, /sweep/i, /upgrade/i]) {
        expect(names.filter(name => word.test(name)), String(word)).to.deep.equal([]);
      }
      expect([Number(STRIKE_BPS), Number(VOL) / 1e18, Number(RATE) / 1e18]).to.deep.equal([PUT_DESK_TERMS.strikeBps, PUT_DESK_TERMS.volatility, PUT_DESK_TERMS.rate]);
    });

    it("refuses terms outside its limits and an address with no code", async () => {
      const { fund, alice } = await loadFixture(deployDesk);
      await reverts(hre.viem.deployContract("GrabitPutDesk", [alice.account.address, STRIKE_BPS, VOL, RATE]), "InvalidAddress");
      await reverts(hre.viem.deployContract("GrabitPutDesk", [fund.address, 5_001n, VOL, RATE]), "InvalidTerms");
      await reverts(hre.viem.deployContract("GrabitPutDesk", [fund.address, STRIKE_BPS, 10n ** 15n, RATE]), "InvalidTerms");
      await reverts(hre.viem.deployContract("GrabitPutDesk", [fund.address, STRIKE_BPS, 3n * WAD, RATE]), "InvalidTerms");
      await reverts(hre.viem.deployContract("GrabitPutDesk", [fund.address, STRIKE_BPS, VOL, 3n * 10n ** 17n]), "InvalidTerms");
    });
  });

  describe("epochs", () => {
    it("takes dUSD collateral for the pending epoch, which can be withdrawn until it starts", async () => {
      const { desk, dollar, alice, depositFor } = await loadFixture(deployDesk);
      await reverts(desk.write.startEpoch(), "NothingDeposited");
      await depositFor(alice, 1_200n * USD);
      expect(await desk.read.depositOf([1n, alice.account.address])).to.equal(1_200n * USD);
      // An exact approval: nothing is left approved after the deposit.
      expect(await dollar.read.allowance([alice.account.address, desk.address])).to.equal(0n);
      await desk.write.withdrawDeposit([200n * USD], { account: alice.account });
      await reverts(desk.write.withdrawDeposit([1_001n * USD], { account: alice.account }), "InsufficientDeposit");
      await reverts(desk.write.withdrawDeposit([0n], { account: alice.account }), "InvalidAmount");
      await reverts(desk.write.deposit([0n], { account: alice.account }), "InvalidAmount");
      expect((await desk.read.epoch([1n])).collateralMicros).to.equal(1_000n * USD);
      expect(await dollar.read.balanceOf([desk.address])).to.equal(1_000n * USD);
      expect(await dollar.read.balanceOf([alice.account.address])).to.equal(9_000n * USD);
    });

    it("starts at the latest NAV: strike 2% below it, capacity = collateral / strike, expiry in a week", async () => {
      const { desk, epoch, alice, depositFor } = await loadFixture(liveEpoch);
      expect(epoch.status).to.equal(1);
      expect(epoch.startNavMicros).to.equal(NAV);
      expect(epoch.strikeMicros).to.equal(STRIKE);
      expect(epoch.strikeMicros).to.equal(putStrikeFor(NAV, PUT_DESK_TERMS.strikeBps));
      expect(Number(epoch.expiry - epoch.startedAt)).to.equal(7 * DAY);
      expect(epoch.collateralMicros).to.equal(4_000n * USD);
      // $4,000 secures puts on 40.816326 MAG7 at $98: the most they can pay is $3,999.999948.
      expect(epoch.capacityShares).to.equal(40_816_326n);
      expect(epoch.capacityShares).to.equal(capacityFor(4_000n * USD, STRIKE));
      expect(epoch.capacityShares * STRIKE <= epoch.collateralMicros * SHARE).to.equal(true);
      expect(epoch.startPremiumMicros).to.equal(await desk.read.premiumPerShare([NAV, STRIKE, BigInt(7 * DAY)]));
      const check = checkPutPremium(epoch.startPremiumMicros, NAV, epoch.strikeMicros, 7 * DAY, PUT_DESK_TERMS);
      expect(check.matches, `${check.recomputedMicros} vs ${epoch.startPremiumMicros}`).to.equal(true);
      // About 0.75% of the strike for a week at 30% volatility.
      expect(Number(epoch.startPremiumMicros) / 1e6).to.be.within(0.4, 1.2);
      expect([await desk.read.pendingEpoch(), await desk.read.lastStartedEpoch()]).to.deep.equal([2n, 1n]);
      // Deposits now wait for epoch 2; a live deposit cannot be withdrawn.
      await depositFor(alice, 100n * USD);
      expect(await desk.read.depositOf([2n, alice.account.address])).to.equal(100n * USD);
      await desk.write.withdrawDeposit([100n * USD], { account: alice.account });
      await reverts(desk.write.withdrawDeposit([USD], { account: alice.account }), "InsufficientDeposit");
      await depositFor(alice, 100n * USD);
      await reverts(desk.write.startEpoch(), "PreviousEpochOpen");
    });

    it("refuses to start or sell on a NAV record over an hour old", async () => {
      const { desk, alice, depositFor } = await loadFixture(deployDesk);
      await depositFor(alice, 100n * USD);
      await time.increase(HOUR + 1);
      await reverts(desk.write.startEpoch(), "NavTooOld");
      const live = await loadFixture(liveEpoch);
      await time.increase(HOUR + 1);
      await reverts(live.desk.read.quote([SHARE]), "NavTooOld");
      await reverts(live.desk.write.buyPuts([SHARE, maxUint256], { account: live.carol.account }), "NavTooOld");
      // The next record reopens sales.
      await live.publish(NAV);
      await live.buy(live.carol, SHARE);
    });

    it("refuses to start an epoch whose collateral secures nothing at the strike", async () => {
      const { desk, alice, depositFor, publish } = await loadFixture(deployDesk);
      // 97 micros of dUSD secure 0.98 of a micro of MAG7 at $98: nothing.
      await depositFor(alice, 97n);
      await publish(NAV);
      await reverts(desk.write.startEpoch(), "CollateralTooSmall");
      await depositFor(alice, 1n);
      await desk.write.startEpoch();
      expect((await desk.read.epoch([1n])).capacityShares).to.equal(1n);
    });
  });

  describe("buying puts", () => {
    it("charges the Black–Scholes put price at the latest NAV and the time left, rounded up", async () => {
      const { desk, dollar, carol, buy, publish, epoch } = await loadFixture(liveEpoch);
      await time.increase(2 * DAY);
      const record = await publish(99n * USD);
      const shares = 3_333_333n;
      const [perShare, cost, nav, effectiveAt] = await desk.read.quote([shares]);
      expect([nav, Number(effectiveAt)]).to.deep.equal([99n * USD, record.effectiveAt]);
      const now = await time.latest();
      expect(perShare).to.equal(await desk.read.premiumPerShare([99n * USD, epoch.strikeMicros, epoch.expiry - BigInt(now)]));
      expect(cost).to.equal(putPremiumCost(shares, perShare));
      expect(cost * SHARE >= shares * perShare).to.equal(true);
      const before = await dollar.read.balanceOf([carol.account.address]);
      const paid = await buy(carol, shares);
      expect(before - (await dollar.read.balanceOf([carol.account.address]))).to.equal(paid);
      expect(paid <= cost).to.equal(true);
      expect((await desk.read.epoch([1n])).soldShares).to.equal(shares);
      expect(await desk.read.putsOf([1n, carol.account.address])).to.equal(shares);
      expect(await dollar.read.allowance([carol.account.address, desk.address])).to.equal(cost - paid);
    });

    it("sells no more than the collateral secures, within the buyer's limit, until a day before expiry", async () => {
      const { desk, dollar, carol, dave, buy, publish, epoch } = await loadFixture(liveEpoch);
      await buy(carol, 25n * SHARE);
      const left = epoch.capacityShares - 25n * SHARE;
      await reverts(desk.read.quote([left + 1n]), "CapacityExceeded");
      await reverts(desk.read.quote([0n]), "InvalidAmount");
      const [, cost] = await desk.read.quote([10n * SHARE]);
      await dollar.write.approve([desk.address, cost], { account: dave.account });
      await reverts(desk.write.buyPuts([10n * SHARE, cost / 2n], { account: dave.account }), "SlippageExceeded");
      await buy(dave, left);
      expect((await desk.read.epoch([1n])).soldShares).to.equal(epoch.capacityShares);
      await time.increaseTo(Number(epoch.expiry) - DAY + 1);
      await publish(NAV);
      await reverts(desk.read.quote([SHARE]), "SalesClosed");
    });

    it("refuses a sale too small to cost a micro rather than give it away", async () => {
      const { fund, alice, dollar, publish } = await loadFixture(deployDesk);
      const far = await hre.viem.deployContract("GrabitPutDesk", [fund.address, 5_000n, VOL, RATE]);
      await dollar.write.approve([far.address, 100n * USD], { account: alice.account });
      await far.write.deposit([100n * USD], { account: alice.account });
      await publish(NAV);
      await far.write.startEpoch();
      // 50% below the NAV for a week at 30% volatility is worth nothing to the micro.
      expect((await far.read.epoch([1n])).startPremiumMicros).to.equal(0n);
      await reverts(far.read.quote([SHARE]), "PremiumTooSmall");
    });
  });

  describe("settlement", () => {
    it("settles out of the money: buyers get nothing, writers their collateral and every premium", async () => {
      const context = await loadFixture(liveEpoch);
      const { desk, dollar, alice, bob, carol, buy } = context;
      const premium = await buy(carol, 20n * SHARE);
      const epoch = await settleAt(context, 101n * USD);
      expect(epoch.status).to.equal(2);
      expect(epoch.payoutMicros).to.equal(0n);
      expect(await desk.read.claimable([1n, carol.account.address])).to.deep.equal([0n, 0n]);
      await reverts(desk.write.claim([1n], { account: carol.account }), "NothingToClaim");
      expect(await desk.read.claimable([1n, alice.account.address])).to.deep.equal([3_000n * USD, premium * 3n / 4n]);
      const before = await dollar.read.balanceOf([alice.account.address]);
      await desk.write.claim([1n], { account: alice.account });
      await desk.write.claim([1n], { account: bob.account });
      expect((await dollar.read.balanceOf([alice.account.address])) - before).to.equal(3_000n * USD + premium * 3n / 4n);
      await reverts(desk.write.claim([1n], { account: alice.account }), "AlreadyClaimed");
      expect((await dollar.read.balanceOf([desk.address])) <= 1n).to.equal(true);
    });

    it("settles at the money with no payout", async () => {
      const context = await loadFixture(liveEpoch);
      await context.buy(context.carol, 40n * SHARE);
      const epoch = await settleAt(context, STRIKE);
      expect(epoch.settlementNavMicros).to.equal(epoch.strikeMicros);
      expect(epoch.payoutMicros).to.equal(0n);
    });

    it("settles in the money: buyers get size × (strike − NAV) in dUSD, writers the rest and the premiums", async () => {
      const context = await loadFixture(liveEpoch);
      const { desk, dollar, alice, bob, carol, dave, buy } = context;
      const carolPremium = await buy(carol, 7_777_777n);
      await buy(dave, 12n * SHARE);
      const epoch = await settleAt(context, 90n * USD);
      const sold = 7_777_777n + 12n * SHARE;
      expect(epoch.payoutMicros).to.equal(sold * 8n);
      expect(epoch.payoutMicros).to.equal(putReserveFor(sold, epoch.strikeMicros, epoch.settlementNavMicros, epoch.collateralMicros));
      const [, carolDollars] = await desk.read.claimable([1n, carol.account.address]);
      expect(carolDollars).to.equal(putPayoutFor(7_777_777n, STRIKE, 90n * USD));
      expect(carolDollars).to.equal(7_777_777n * 8n);
      const [aliceCollateral, alicePremiums] = await desk.read.claimable([1n, alice.account.address]);
      const [bobCollateral, bobPremiums] = await desk.read.claimable([1n, bob.account.address]);
      const [, daveDollars] = await desk.read.claimable([1n, dave.account.address]);
      expect(aliceCollateral).to.equal((4_000n * USD - epoch.payoutMicros) * 3n / 4n);
      expect(aliceCollateral + bobCollateral + carolDollars + daveDollars <= 4_000n * USD).to.equal(true);
      expect(alicePremiums + bobPremiums <= epoch.premiumsMicros).to.equal(true);
      const carolBefore = await dollar.read.balanceOf([carol.account.address]);
      for (const wallet of [alice, bob, carol, dave]) await desk.write.claim([1n], { account: wallet.account });
      expect((await dollar.read.balanceOf([carol.account.address])) - carolBefore).to.equal(carolDollars);
      expect(carolDollars > carolPremium).to.equal(true);
      expect((await dollar.read.balanceOf([desk.address])) <= 3n).to.equal(true);
    });

    it("pays a deep in-the-money epoch from its collateral alone, and never more", async () => {
      const context = await loadFixture(liveEpoch);
      const { desk, dollar, alice, bob, carol, buy, epoch } = context;
      // Every put the collateral secures is sold, then MAG7 settles at a micro.
      const premium = await buy(carol, epoch.capacityShares);
      const settled = await settleAt(context, 1n);
      const owed = putPayoutFor(epoch.capacityShares, STRIKE, 1n);
      expect(settled.payoutMicros).to.equal(owed);
      expect(owed <= settled.collateralMicros).to.equal(true);
      // The buyer takes almost all of the collateral; the writers keep the premium and the dust.
      const [, carolDollars] = await desk.read.claimable([1n, carol.account.address]);
      expect(carolDollars).to.equal(owed);
      const [aliceCollateral, alicePremium] = await desk.read.claimable([1n, alice.account.address]);
      const [bobCollateral, bobPremium] = await desk.read.claimable([1n, bob.account.address]);
      expect(aliceCollateral + bobCollateral <= settled.collateralMicros - owed).to.equal(true);
      expect(alicePremium + bobPremium <= premium).to.equal(true);
      for (const wallet of [alice, bob, carol]) await desk.write.claim([1n], { account: wallet.account });
      const dust = await dollar.read.balanceOf([desk.address]);
      expect(dust <= 3n, `dust ${dust}`).to.equal(true);
      // The cap holds by construction: the most a full desk can pay at any NAV is under its collateral.
      expect(putReserveFor(epoch.capacityShares, STRIKE, 0n, settled.collateralMicros) <= settled.collateralMicros).to.equal(true);
      expect(putReserveFor(epoch.capacityShares * 2n, STRIKE, 0n, settled.collateralMicros)).to.equal(settled.collateralMicros);
    });

    it("settles on the first record at or after expiry, which the registry proves, and on no later one", async () => {
      const context = await loadFixture(liveEpoch);
      const { desk, publish, registry, epoch, erin } = context;
      await context.buy(context.carol, 10n * SHARE);
      await reverts(desk.write.submitLatestSettlement([1n]), "NotExpired");
      await time.increaseTo(Number(epoch.expiry) - 120);
      const before = await publish(80n * USD);
      const first = await publish(95n * USD, Number(epoch.expiry) + 30);
      await time.increase(300);
      const later = await publish(70n * USD);
      await reverts(desk.write.submitSettlement([1n, before.navMicros, 0n, before.holdingsHash, BigInt(before.effectiveAt)]), "RecordBeforeExpiry");
      await reverts(desk.write.submitSettlement([1n, 1n * USD, 0n, first.holdingsHash, BigInt(first.effectiveAt)]), "RecordNotPublished");
      await reverts(desk.write.settle([1n]), "NoSettlementRecord");
      // A buyer submits the later record, which suits them: the registry's link to the record
      // before it shows it is not the first one at or after expiry (SR-01).
      await reverts(desk.write.submitLatestSettlement([1n], { account: context.carol.account }), "RecordNotFirst");
      await reverts(desk.write.submitSettlement([1n, later.navMicros, 0n, later.holdingsHash, BigInt(later.effectiveAt)], { account: context.carol.account }), "RecordNotFirst");
      expect((await desk.read.epoch([1n])).settlementSubmittedAt).to.equal(0n);
      await desk.write.submitSettlement([1n, first.navMicros, 0n, first.holdingsHash, BigInt(first.effectiveAt)], { account: erin.account });
      await reverts(desk.write.settle([1n]), "ChallengeWindowOpen");
      await reverts(desk.write.submitSettlement([1n, later.navMicros, 0n, later.holdingsHash, BigInt(later.effectiveAt)]), "RecordNotFirst");
      await reverts(desk.write.submitSettlement([1n, first.navMicros, 0n, first.holdingsHash, BigInt(first.effectiveAt)]), "RecordNotEarlier");
      await time.increase(PUT_DESK_RULES.challengeSeconds);
      await reverts(desk.write.submitSettlement([1n, first.navMicros, 0n, first.holdingsHash, BigInt(first.effectiveAt)]), "ChallengeWindowClosed");
      await desk.write.settle([1n]);
      const settled = await desk.read.epoch([1n]);
      expect([settled.settlementNavMicros, Number(settled.settlementEffectiveAt)]).to.deep.equal([95n * USD, first.effectiveAt]);
      expect(settled.payoutMicros).to.equal(10n * 3n * USD);
      await reverts(desk.write.settle([1n]), "EpochNotLive");
      const found = await firstRecordAtOrAfter(chainRpc(), registry.address, Number(epoch.expiry));
      expect(found && [found.navMicros, found.effectiveAt]).to.deep.equal([95n * USD, first.effectiveAt]);
    });

    it("settles a weekend expiry on the first record of the next session, never on the frozen Friday NAV", async () => {
      const { desk, alice, carol, depositFor, publish, buy } = await loadFixture(deployDesk);
      await depositFor(alice, 1_000n * USD);
      const weeks = nextTradingWeeks((await time.latest()) + HOUR, 2);
      // The last record of the first Friday at 19:55 New York; the epoch starts at 20:30, after the close.
      await publish(NAV, weeks.at(4, "19:55"));
      await time.setNextBlockTimestamp(weeks.at(4, "20:30"));
      await desk.write.startEpoch();
      await buy(carol, 10n * SHARE);
      const epoch = await desk.read.epoch([1n]);
      const expiry = Number(epoch.expiry);
      expect(new Date(expiry * 1000).toISOString()).to.equal(weeks.iso(11, "20:30"));
      const closed = marketSession(expiry * 1000);
      expect([closed.open, closed.reason, closed.nextOpenAt]).to.deep.equal([false, "after_close", weeks.iso(14, "04:00")]);
      // Friday's last record before expiry (a fall to $90) cannot settle it.
      const frozen = await publish(90n * USD, weeks.at(11, "19:55"));
      await time.increaseTo(weeks.at(13, "07:00"));
      await reverts(desk.write.submitSettlement([1n, frozen.navMicros, 0n, frozen.holdingsHash, BigInt(frozen.effectiveAt)]), "RecordBeforeExpiry");
      await reverts(desk.write.submitLatestSettlement([1n]), "RecordBeforeExpiry");
      await reverts(desk.write.voidEpoch([1n]), "TooEarlyToVoid");
      // Monday, 04:00 New York: the session opens and the next record is taken.
      const monday = weeks.at(14, "04:00");
      expect(marketSession(monday * 1000).open).to.equal(true);
      const opening = await publish(94n * USD, monday);
      await desk.write.submitLatestSettlement([1n]);
      await time.increase(PUT_DESK_RULES.challengeSeconds);
      await desk.write.settle([1n]);
      const settled = await desk.read.epoch([1n]);
      expect([settled.settlementNavMicros, Number(settled.settlementEffectiveAt)]).to.deep.equal([94n * USD, opening.effectiveAt]);
      expect(settled.payoutMicros).to.equal(10n * 4n * USD);
    });

    it("voids an epoch no record reached within 14 days of expiry: premiums back to buyers, collateral to writers", async () => {
      const context = await loadFixture(liveEpoch);
      const { desk, dollar, alice, carol, epoch, buy } = context;
      const premium = await buy(carol, 10n * SHARE);
      await time.increaseTo(Number(epoch.expiry) + PUT_DESK_RULES.voidAfterSeconds - 10);
      await reverts(desk.write.voidEpoch([1n]), "TooEarlyToVoid");
      await time.increase(10);
      await desk.write.voidEpoch([1n]);
      expect((await desk.read.epoch([1n])).status).to.equal(3);
      expect(await desk.read.claimable([1n, carol.account.address])).to.deep.equal([0n, premium]);
      expect(await desk.read.claimable([1n, alice.account.address])).to.deep.equal([3_000n * USD, 0n]);
      const before = await dollar.read.balanceOf([carol.account.address]);
      await desk.write.claim([1n], { account: carol.account });
      expect((await dollar.read.balanceOf([carol.account.address])) - before).to.equal(premium);
      await desk.write.claim([1n], { account: alice.account });
      expect(await dollar.read.balanceOf([alice.account.address])).to.equal(10_000n * USD);
      await context.depositFor(alice, 100n * USD);
      await context.publish(NAV);
      await desk.write.startEpoch();
    });

    it("does not void an epoch once a settlement record is submitted", async () => {
      const context = await loadFixture(liveEpoch);
      await expireAt(context, NAV);
      await context.desk.write.submitLatestSettlement([1n]);
      await time.increase(PUT_DESK_RULES.voidAfterSeconds + DAY);
      await reverts(context.desk.write.voidEpoch([1n]), "SettlementRecorded");
      await context.desk.write.settle([1n]);
    });

    it("rolls a writer's collateral into the next epoch and pays the premium", async () => {
      const context = await loadFixture(liveEpoch);
      const { desk, dollar, alice, carol, buy, epoch } = context;
      const premium = await buy(carol, epoch.capacityShares);
      await settleAt(context, 96n * USD);
      const [collateral, dollars] = await desk.read.claimable([1n, alice.account.address]);
      const before = await dollar.read.balanceOf([alice.account.address]);
      await desk.write.claimAndDeposit([1n], { account: alice.account });
      expect(await desk.read.depositOf([2n, alice.account.address])).to.equal(collateral);
      expect((await dollar.read.balanceOf([alice.account.address])) - before).to.equal(dollars);
      expect(dollars).to.equal(premium * 3n / 4n);
      await context.publish(96n * USD);
      await desk.write.startEpoch();
      const next = await desk.read.epoch([2n]);
      expect(next.strikeMicros).to.equal(putStrikeFor(96n * USD, PUT_DESK_TERMS.strikeBps));
      expect(next.capacityShares).to.equal(capacityFor(collateral, next.strikeMicros));
    });
  });

  describe("invariants", () => {
    it("never pays out more than it holds, over 24 random epochs", async () => {
      const random = lcg(20261129);
      for (let round = 0; round < 24; round++) {
        const { desk, dollar, alice, bob, carol, dave, erin, depositFor, buy, publish } = await loadFixture(deployDesk);
        const writers = [alice, bob, erin];
        const buyers = [carol, dave, erin];
        let collateral = 0n;
        for (const wallet of writers) {
          const dollars = BigInt(Math.floor(random() * 2_000_000_000)) + 1n;
          collateral += dollars;
          await depositFor(wallet, dollars);
        }
        await publish(NAV);
        await desk.write.startEpoch();
        const epoch = await desk.read.epoch([1n]);
        let sold = 0n;
        for (const wallet of buyers) {
          const left = epoch.capacityShares - sold;
          const shares = left === 0n ? 0n : BigInt(Math.floor(random() * Number(left))) + 1n;
          if (shares < 20_000n) continue;
          await buy(wallet, shares);
          sold += shares;
        }
        // From a 60% fall to a 30% rise, with a deep fall now and then.
        const nav = round % 6 === 5 ? BigInt(Math.floor(random() * 1_000)) + 1n : BigInt(Math.floor((0.4 + random() * 0.9) * 100 * 1e6));
        await time.increaseTo(Number(epoch.expiry) + 1);
        await publish(nav);
        await desk.write.submitLatestSettlement([1n]);
        await time.increase(PUT_DESK_RULES.challengeSeconds);
        await desk.write.settle([1n]);
        const settled = await desk.read.epoch([1n]);
        const held = collateral + settled.premiumsMicros;
        expect(await dollar.read.balanceOf([desk.address]), `round ${round}: held`).to.equal(held);
        expect(settled.payoutMicros <= collateral, `round ${round}: reserve`).to.equal(true);
        expect(settled.payoutMicros).to.equal(putReserveFor(sold, settled.strikeMicros, nav, collateral));
        let paid = 0n;
        for (const wallet of [alice, bob, carol, dave, erin]) {
          const [back, dollars] = await desk.read.claimable([1n, wallet.account.address]);
          paid += back + dollars;
          if (back > 0n || dollars > 0n) await desk.write.claim([1n], { account: wallet.account });
        }
        expect(paid <= held, `round ${round}: paid ${paid} of ${held}`).to.equal(true);
        const dust = await dollar.read.balanceOf([desk.address]);
        expect(dust).to.equal(held - paid);
        // What stays behind is rounding dust: at most a micro or two per claimant.
        expect(dust <= 10n, `round ${round}: dust ${dust}`).to.equal(true);
        // Buyers' payouts are worth no more than their puts pay at the settlement NAV.
        expect(settled.payoutMicros * SHARE <= sold * (settled.strikeMicros > nav ? settled.strikeMicros - nav : 0n)).to.equal(true);
      }
    });
  });

  describe("gas", () => {
    it("reports the gas of each step", async () => {
      const context = await loadFixture(deployDesk);
      const { desk, dollar, alice, carol, gasOf, publish } = context;
      await dollar.write.approve([desk.address, 1_000n * USD], { account: alice.account });
      const gas: Record<string, bigint> = {};
      gas.deposit = await gasOf(await desk.write.deposit([1_000n * USD], { account: alice.account }));
      await publish(NAV);
      gas.startEpoch = await gasOf(await desk.write.startEpoch());
      const [, cost] = await desk.read.quote([5n * SHARE]);
      await dollar.write.approve([desk.address, cost], { account: carol.account });
      gas.buyPuts = await gasOf(await desk.write.buyPuts([5n * SHARE, cost], { account: carol.account }));
      const epoch = await desk.read.epoch([1n]);
      await time.increaseTo(Number(epoch.expiry) + 1);
      await publish(90n * USD);
      gas.submitLatestSettlement = await gasOf(await desk.write.submitLatestSettlement([1n]));
      await time.increase(PUT_DESK_RULES.challengeSeconds);
      gas.settle = await gasOf(await desk.write.settle([1n]));
      gas.claimWriter = await gasOf(await desk.write.claim([1n], { account: alice.account }));
      gas.claimBuyer = await gasOf(await desk.write.claim([1n], { account: carol.account }));
      console.log(`      gas: ${Object.entries(gas).map(([name, used]) => `${name} ${used}`).join(", ")}`);
      expect(gas.buyPuts < 250_000n && gas.startEpoch < 250_000n).to.equal(true);
    });
  });

  describe("app client", () => {
    afterEach(() => setTestDeployment(TEST_DEPLOYMENT));

    it("uses the selectors, topics and errors of the compiled contract", async () => {
      const abi = (await hre.artifacts.readArtifact("GrabitPutDesk")).abi as readonly AbiItem[];
      const functions = new Set(abi.filter(item => item.type === "function").map(item => toFunctionSelector(item as never)));
      for (const [name, selector] of Object.entries(PUT_DESK_SELECTORS)) expect(functions.has(selector), name).to.equal(true);
      const signature = (item: { name: string; inputs: readonly { type: string }[] }) => `${item.name}(${item.inputs.map(input => input.type).join(",")})`;
      const events = Object.fromEntries(abi.filter(item => item.type === "event").map(item => [(item as { name: string }).name, toEventSelector(signature(item as never))]));
      expect(PUT_DESK_EVENTS).to.deep.equal({
        deposited: events.Deposited, depositWithdrawn: events.DepositWithdrawn, epochStarted: events.EpochStarted, putsBought: events.PutsBought,
        settlementSubmitted: events.SettlementSubmitted, epochSettled: events.EpochSettled, epochVoided: events.EpochVoided, claimed: events.Claimed,
      });
      const errors = new Set(abi.filter(item => item.type === "error").map(item => keccak256(toBytes(signature(item as never))).slice(0, 10)));
      for (const selector of Object.keys(PUT_DESK_ERRORS)) expect(errors.has(selector), selector).to.equal(true);
    });

    it("reads the desk, sends the app's own calldata and checks the premium and the settlement", async () => {
      const context = await loadFixture(liveEpoch);
      const { desk, fund, dollar, registry, carol, publicClient, publish } = context;
      setTestDeployment({ ...TEST_DEPLOYMENT, putDesk: desk.address.toLowerCase(), fund: fund.address.toLowerCase(), dollar: dollar.address.toLowerCase(), registry: registry.address.toLowerCase() });
      const rpc = chainRpc();
      const send = async (request: { to: string; data: string }) => {
        const hash = await carol.sendTransaction({ to: request.to as Address, data: request.data as `0x${string}` });
        const receipt = await publicClient.waitForTransactionReceipt({ hash });
        expect(receipt.status).to.equal("success");
        return { hash, block: Number(receipt.blockNumber), status: "success", logs: receipt.logs.map(log => ({ address: log.address, topics: [...log.topics], data: log.data })) } as FundReceipt;
      };
      await publish(NAV);
      let { desk: state, account } = await readPutDesk(carol.account.address, { rpc });
      expect(state.current?.id).to.equal(1);
      expect(state.current?.strikeMicros).to.equal(STRIKE);
      expect(state.current?.capacityShares).to.equal(40_816_326n);
      expect(state.terms).to.deep.include({ strikeBps: 200, volatility: 0.3, rate: 0.04 });
      expect(state.pendingEpoch).to.equal(2);
      if (!state.quote || state.quote.perShareMicros === null) throw new Error("no quote");
      const check = checkPutPremium(state.quote.perShareMicros, state.quote.navMicros, state.current!.strikeMicros, state.current!.expiry - state.time, state.terms);
      expect(check.matches, `${check.recomputedMicros} vs ${state.quote.perShareMicros}`).to.equal(true);
      // Buy puts on two MAG7 with an exact approval, then write a put for the next epoch with $200 of collateral.
      const cost = withPremiumSlippage(putPremiumCost(2n * SHARE, state.quote.perShareMicros));
      await send(putDeskCalls.approveDollars(cost));
      expect(putDeskFilled(await send(putDeskCalls.buyPuts(2n * SHARE, cost)), "buyPuts")).to.equal(true);
      await send(putDeskCalls.approveDollars(200n * USD));
      expect(putDeskFilled(await send(putDeskCalls.deposit(200n * USD)), "deposit")).to.equal(true);
      ({ desk: state, account } = await readPutDesk(carol.account.address, { rpc }));
      expect(account).to.deep.include({ currentPuts: 2n * SHARE, pendingDeposit: 200n * USD, currentDeposit: 0n, dollarAllowanceMicros: 0n });
      expect(state.pendingCollateral).to.equal(200n * USD);
      // Expiry, settlement in the money (a fall to $91) and the claim, all from the app's calldata.
      await time.increaseTo(state.current!.expiry + 60);
      await publish(91n * USD);
      await send(putDeskCalls.submitLatestSettlement(1));
      await time.increase(PUT_DESK_RULES.challengeSeconds);
      expect(putDeskFilled(await send(putDeskCalls.settle(1)), "settle")).to.equal(true);
      ({ desk: state, account } = await readPutDesk(carol.account.address, { rpc }));
      expect(state.history.map(epoch => [epoch.id, epoch.status])).to.deep.equal([[1, "settled"]]);
      expect(account?.claims).to.deep.equal([{ epoch: 1, collateral: 0n, dollars: putPayoutFor(2n * SHARE, STRIKE, 91n * USD) }]);
      expect(await checkSettlement(state.history[0], { rpc })).to.deep.include({ state: "match" });
      const before = await dollar.read.balanceOf([carol.account.address]);
      expect(putDeskFilled(await send(putDeskCalls.claim(1)), "claim")).to.equal(true);
      expect((await dollar.read.balanceOf([carol.account.address])) - before).to.equal(14n * USD);
    });
  });
});

/** The app's RPC shape, answered by the Hardhat network, which reports Base Sepolia's chain id. */
function chainRpc() {
  return async (method: string, params: unknown[]) => method === "eth_chainId" ? "0x14a34" : hre.network.provider.request({ method, params });
}
