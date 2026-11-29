import { TEST_DEPLOYMENT } from "./_deployment";
import { setTestDeployment } from "../../lib/deployment";
import { expect } from "chai";
import hre from "hardhat";
import { loadFixture, time } from "@nomicfoundation/hardhat-network-helpers";
import { keccak256, maxUint256, toBytes, toEventSelector, toFunctionSelector, type AbiItem, type Address } from "viem";
import { productKey, toBytes32 } from "../../relayer/src/ids";
import { callPrice, normalCdf, YEAR_SECONDS } from "../../lib/calls/black-scholes";
import {
  CALL_DESK_ERRORS, CALL_DESK_EVENTS, CALL_DESK_RULES, CALL_DESK_SELECTORS, CALL_DESK_TERMS, PREMIUM_TOLERANCE_MICROS, callDeskCalls, checkPremium, checkSettlement,
  deskFilled, firstRecordAtOrAfter, payoutFor, premiumCost, premiumPerShareMicros, readCallDesk, strikeFor,
} from "../../lib/calls/desk";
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
  const desk = await hre.viem.deployContract("GrabitCallDesk", [fund.address, STRIKE_BPS, VOL, RATE]);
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
  /** Demo dollars, MAG7 bought at the NAV, and exact approvals of both to the desk. */
  async function fundWallet(wallet: typeof admin, investDollars: bigint) {
    await dollar.write.claim({ account: wallet.account });
    await dollar.write.approve([fund.address, investDollars], { account: wallet.account });
    if (investDollars > 0n) await fund.write.invest([investDollars, 0n], { account: wallet.account });
  }
  async function depositFor(wallet: typeof admin, shares: bigint) {
    await fund.write.approve([desk.address, shares], { account: wallet.account });
    await desk.write.deposit([shares], { account: wallet.account });
  }
  /** Buys calls with an exact approval of the quote; returns the premium paid (a block later, it can be a little lower). */
  async function buy(wallet: typeof admin, shares: bigint) {
    const [, cost] = await desk.read.quote([shares]);
    const id = await desk.read.lastStartedEpoch();
    const before = await desk.read.premiumPaidOf([id, wallet.account.address]);
    await dollar.write.approve([desk.address, cost], { account: wallet.account });
    await desk.write.buyCalls([shares, cost], { account: wallet.account });
    return (await desk.read.premiumPaidOf([id, wallet.account.address])) - before;
  }
  async function gasOf(hash: `0x${string}`) {
    return (await publicClient.waitForTransactionReceipt({ hash })).gasUsed;
  }
  await publish(NAV);
  for (const wallet of [alice, bob, carol, dave, erin]) await fundWallet(wallet, 5_000n * USD);
  return { registry, dollar, fund, desk, probe, admin, relayer, alice, bob, carol, dave, erin, publicClient, publish, depositFor, buy, gasOf };
}

/** An epoch started at a NAV of $100, with alice's 30 and bob's 10 MAG7 deposited. */
async function liveEpoch() {
  const context = await deployDesk();
  const { alice, bob, depositFor, desk, publish } = context;
  await depositFor(alice, 30n * SHARE);
  await depositFor(bob, 10n * SHARE);
  await publish(NAV);
  await desk.write.startEpoch();
  const epoch = await desk.read.epoch([1n]);
  return { ...context, epoch };
}

/** Moves past expiry and publishes a record there. */
async function expireAt(context: Awaited<ReturnType<typeof liveEpoch>>, nav: bigint) {
  await time.increaseTo(Number(context.epoch.expiry) + 60);
  return context.publish(nav);
}

async function settleAt(context: Awaited<ReturnType<typeof liveEpoch>>, nav: bigint) {
  await expireAt(context, nav);
  await context.desk.write.submitLatestSettlement([1n]);
  await time.increase(CALL_DESK_RULES.challengeSeconds);
  await context.desk.write.settle([1n]);
  return context.desk.read.epoch([1n]);
}

describe("GrabitCallDesk", () => {
  describe("Black–Scholes on chain", () => {
    it("prices calls within a micro of the app's double-precision function over 1,620 inputs", async () => {
      const { probe } = await loadFixture(deployDesk);
      const spots = [5n * USD, 100n * USD, 437_250_000n, 2_500n * USD];
      const moneyness = [0.7, 0.9, 0.98, 1, 1.02, 1.05, 1.2, 1.5, 2];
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
      // Twenty prices a call: Hardhat keeps a trace of every call, and a call that prices hundreds takes
      // gigabytes of it (3.3 GB for this file at 180 a call, 1.5 GB at 20).
      for (let start = 0; start < cases.length; start += 20) {
        const batch = cases.slice(start, start + 20);
        const prices = await probe.read.callPrices([
          batch.map(c => c[0]), batch.map(c => c[1]), batch.map(c => BigInt(c[2])),
          batch.map(c => BigInt(Math.round(c[3] * 1e6)) * 10n ** 12n), batch.map(c => BigInt(Math.round(c[4] * 1e6)) * 10n ** 12n),
        ]);
        batch.forEach(([spot, strike, t, vol, rate], index) => {
          const app = callPrice(Number(spot) / 1e6, Number(strike) / 1e6, t / YEAR_SECONDS, vol, rate) * 1e6;
          const difference = Math.abs(Number(prices[index]) - app);
          worst = Math.max(worst, difference);
          if (app > 1_000_000) worstRelative = Math.max(worstRelative, difference / app);
          // The contract rounds down to the micro; the rest is fixed-point error far below it.
          expect(difference, `S=${spot} K=${strike} t=${t} σ=${vol} r=${rate}: chain ${prices[index]} app ${app}`).to.be.lessThan(1.001);
          const rounded = premiumPerShareMicros(spot, strike, t, { volatility: vol, rate }) - prices[index];
          expect(rounded >= -1n && rounded <= 1n, `the app's rounded figure is ${rounded} micros off`).to.equal(true);
        });
      }
      console.log(`      largest difference from the app: ${worst.toFixed(6)} micros; relative, above $1: ${worstRelative.toExponential(2)}`);
      expect(BigInt(Math.ceil(worst)) <= PREMIUM_TOLERANCE_MICROS).to.equal(true);
    });

    it("matches the textbook price and the limits a call has", async () => {
      const { probe } = await loadFixture(deployDesk);
      // S = K = 100, one year, 20% volatility, 5% rate: 10.4506 (Hull's example).
      const textbook = await probe.read.callPrice([100n * USD, 100n * USD, BigInt(YEAR_SECONDS), 2n * 10n ** 17n, 5n * 10n ** 16n]);
      expect(Number(textbook) / 1e6).to.be.closeTo(10.4506, 1e-4);
      // At expiry, or with no volatility, it is worth what it pays.
      expect(await probe.read.callPrice([110n * USD, 100n * USD, 0n, VOL, RATE])).to.equal(10n * USD);
      expect(await probe.read.callPrice([90n * USD, 100n * USD, 0n, VOL, RATE])).to.equal(0n);
      expect(await probe.read.callPrice([90n * USD, 100n * USD, BigInt(DAY), 0n, RATE])).to.equal(0n);
      // Never more than the spot, never below what it would pay now less the strike's interest.
      const deep = await probe.read.callPrice([300n * USD, 100n * USD, BigInt(30 * DAY), VOL, RATE]);
      expect(deep <= 300n * USD && deep >= 200n * USD).to.equal(true);
      // Far out of the money a short call is worth nothing.
      expect(await probe.read.callPrice([100n * USD, 400n * USD, BigInt(DAY), VOL, RATE])).to.equal(0n);
      await reverts(probe.read.callPrice([0n, 100n * USD, BigInt(DAY), VOL, RATE]), "InvalidInput");
      await reverts(probe.read.callPrice([100n * USD, 100n * USD, BigInt(11 * YEAR_SECONDS), VOL, RATE]), "InvalidInput");
    });

    it("computes N, e^x, ln and √ to about 1e-17", async () => {
      const { probe } = await loadFixture(deployDesk);
      for (const x of [-6, -3.2, -1.96, -0.5, -1e-9, 0, 0.25, 1, 1.96, 4.4, 9]) {
        const chain = Number(await probe.read.normalCdf([BigInt(Math.round(x * 1e9)) * 10n ** 9n])) / 1e18;
        expect(Math.abs(chain - normalCdf(x)), `N(${x})`).to.be.lessThan(1e-15);
      }
      for (const x of [-41, -20, -3.5, -1, -0.693147, -0.1, -1e-6, 0]) {
        const chain = Number(await probe.read.expWad([BigInt(Math.round(x * 1e9)) * 10n ** 9n])) / 1e18;
        expect(Math.abs(chain - Math.exp(x)), `exp(${x})`).to.be.lessThan(1e-16 + Math.exp(x) * 1e-15);
      }
      await reverts(probe.read.expWad([1n]), "InvalidInput");
      for (const x of [1e-6, 0.5, 0.98, 1, 1.0001, 1.02, 2, 3, 1000]) {
        const chain = Number(await probe.read.ln([BigInt(Math.round(x * 1e12)) * 10n ** 6n])) / 1e18;
        expect(Math.abs(chain - Math.log(x)), `ln(${x})`).to.be.lessThan(1e-15);
      }
      for (const x of [0n, 1n, 2n, 3n, 4n, 15n, 16n, 17n, 10n ** 18n, 7n * 10n ** 36n, maxUint256]) {
        const root = await probe.read.sqrt([x]);
        expect(root * root <= x && (root + 1n) * (root + 1n) > x, `sqrt(${x})`).to.equal(true);
      }
    });

    it("costs under 60k gas for one price", async () => {
      const { probe } = await loadFixture(deployDesk);
      const [, gas] = await probe.read.callPriceGas([100n * USD, 102n * USD, BigInt(7 * DAY), VOL, RATE]);
      console.log(`      one on-chain Black–Scholes price: ${gas} gas`);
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
        .to.deep.equal([BigInt(CALL_DESK_RULES.epochSeconds), BigInt(CALL_DESK_RULES.salesCloseSeconds), BigInt(CALL_DESK_RULES.challengeSeconds), BigInt(CALL_DESK_RULES.voidAfterSeconds)]);
      const abi = (await hre.artifacts.readArtifact("GrabitCallDesk")).abi as readonly AbiItem[];
      const names = abi.filter(item => item.type === "function").map(item => (item as { name: string }).name);
      for (const word of [/owner/i, /admin/i, /pause/i, /^set[A-Z]/, /rescue/i, /sweep/i, /upgrade/i]) {
        expect(names.filter(name => word.test(name)), String(word)).to.deep.equal([]);
      }
      // The deployed terms are the ones the page explains while the desk is not deployed.
      expect([Number(STRIKE_BPS), Number(VOL) / 1e18, Number(RATE) / 1e18]).to.deep.equal([CALL_DESK_TERMS.strikeBps, CALL_DESK_TERMS.volatility, CALL_DESK_TERMS.rate]);
    });

    it("refuses terms outside its limits and an address with no code", async () => {
      const { fund, alice } = await loadFixture(deployDesk);
      await reverts(hre.viem.deployContract("GrabitCallDesk", [alice.account.address, STRIKE_BPS, VOL, RATE]), "InvalidAddress");
      await reverts(hre.viem.deployContract("GrabitCallDesk", [fund.address, 5_001n, VOL, RATE]), "InvalidTerms");
      await reverts(hre.viem.deployContract("GrabitCallDesk", [fund.address, STRIKE_BPS, 10n ** 15n, RATE]), "InvalidTerms");
      await reverts(hre.viem.deployContract("GrabitCallDesk", [fund.address, STRIKE_BPS, 3n * WAD, RATE]), "InvalidTerms");
      await reverts(hre.viem.deployContract("GrabitCallDesk", [fund.address, STRIKE_BPS, VOL, 3n * 10n ** 17n]), "InvalidTerms");
    });
  });

  describe("epochs", () => {
    it("takes deposits for the pending epoch, which can be withdrawn until it starts", async () => {
      const { desk, fund, alice, depositFor } = await loadFixture(deployDesk);
      await reverts(desk.write.startEpoch(), "NothingDeposited");
      await depositFor(alice, 12n * SHARE);
      expect(await desk.read.depositOf([1n, alice.account.address])).to.equal(12n * SHARE);
      // An exact approval: nothing is left approved after the deposit.
      expect(await fund.read.allowance([alice.account.address, desk.address])).to.equal(0n);
      await desk.write.withdrawDeposit([2n * SHARE], { account: alice.account });
      await reverts(desk.write.withdrawDeposit([11n * SHARE], { account: alice.account }), "InsufficientDeposit");
      await reverts(desk.write.withdrawDeposit([0n], { account: alice.account }), "InvalidAmount");
      await reverts(desk.write.deposit([0n], { account: alice.account }), "InvalidAmount");
      expect((await desk.read.epoch([1n])).depositedShares).to.equal(10n * SHARE);
      expect(await fund.read.balanceOf([desk.address])).to.equal(10n * SHARE);
    });

    it("starts at the latest NAV: strike 2% above it, expiry in a week, premium at a week", async () => {
      const { desk, epoch, alice, depositFor } = await loadFixture(liveEpoch);
      expect(epoch.status).to.equal(1);
      expect(epoch.startNavMicros).to.equal(NAV);
      expect(epoch.strikeMicros).to.equal(102n * USD);
      expect(epoch.strikeMicros).to.equal(strikeFor(NAV, CALL_DESK_TERMS.strikeBps));
      expect(Number(epoch.expiry - epoch.startedAt)).to.equal(7 * DAY);
      expect(epoch.depositedShares).to.equal(40n * SHARE);
      expect(epoch.startPremiumMicros).to.equal(await desk.read.premiumPerShare([NAV, 102n * USD, BigInt(7 * DAY)]));
      const check = checkPremium(epoch.startPremiumMicros, NAV, epoch.strikeMicros, 7 * DAY, CALL_DESK_TERMS);
      expect(check.matches, `${check.recomputedMicros} vs ${epoch.startPremiumMicros}`).to.equal(true);
      // About 0.9% of the NAV for a week at 30% volatility.
      expect(Number(epoch.startPremiumMicros) / 1e6).to.be.within(0.5, 1.5);
      expect([await desk.read.pendingEpoch(), await desk.read.lastStartedEpoch()]).to.deep.equal([2n, 1n]);
      // Deposits now wait for epoch 2; a live deposit cannot be withdrawn.
      await depositFor(alice, SHARE);
      expect(await desk.read.depositOf([2n, alice.account.address])).to.equal(SHARE);
      await desk.write.withdrawDeposit([SHARE], { account: alice.account });
      await reverts(desk.write.withdrawDeposit([SHARE], { account: alice.account }), "InsufficientDeposit");
      await depositFor(alice, SHARE);
      await reverts(desk.write.startEpoch(), "PreviousEpochOpen");
    });

    it("refuses to start or sell on a NAV record over an hour old", async () => {
      const { desk, alice, depositFor } = await loadFixture(deployDesk);
      await depositFor(alice, SHARE);
      await time.increase(HOUR + 1);
      await reverts(desk.write.startEpoch(), "NavTooOld");
      const live = await loadFixture(liveEpoch);
      await time.increase(HOUR + 1);
      await reverts(live.desk.read.quote([SHARE]), "NavTooOld");
      await reverts(live.desk.write.buyCalls([SHARE, maxUint256], { account: live.carol.account }), "NavTooOld");
      // The next record reopens sales.
      await live.publish(NAV);
      await live.buy(live.carol, SHARE);
    });
  });

  describe("buying calls", () => {
    it("charges the Black–Scholes price at the latest NAV and the time left, rounded up", async () => {
      const { desk, dollar, carol, buy, publish, epoch } = await loadFixture(liveEpoch);
      await time.increase(2 * DAY);
      const record = await publish(101n * USD);
      const shares = 3_333_333n;
      const [perShare, cost, nav, effectiveAt] = await desk.read.quote([shares]);
      expect([nav, Number(effectiveAt)]).to.deep.equal([101n * USD, record.effectiveAt]);
      const now = await time.latest();
      expect(perShare).to.equal(await desk.read.premiumPerShare([101n * USD, epoch.strikeMicros, epoch.expiry - BigInt(now)]));
      expect(cost).to.equal(premiumCost(shares, perShare));
      expect(cost * SHARE >= shares * perShare).to.equal(true);
      const before = await dollar.read.balanceOf([carol.account.address]);
      // The quote is read a block before the purchase, so the premium can be a little lower when it is mined.
      const paid = await buy(carol, shares);
      expect(before - (await dollar.read.balanceOf([carol.account.address]))).to.equal(paid);
      expect(paid <= cost).to.equal(true);
      const after = await desk.read.epoch([1n]);
      expect(after.soldShares).to.equal(shares);
      expect(await desk.read.callsOf([1n, carol.account.address])).to.equal(shares);
      expect(await dollar.read.allowance([carol.account.address, desk.address])).to.equal(cost - paid);
    });

    it("sells no more than is deposited, within the buyer's limit, until a day before expiry", async () => {
      const { desk, dollar, carol, dave, buy, publish, epoch } = await loadFixture(liveEpoch);
      await buy(carol, 25n * SHARE);
      await reverts(desk.read.quote([15n * SHARE + 1n]), "CapacityExceeded");
      await reverts(desk.read.quote([0n]), "InvalidAmount");
      const [, cost] = await desk.read.quote([10n * SHARE]);
      await dollar.write.approve([desk.address, cost], { account: dave.account });
      await reverts(desk.write.buyCalls([10n * SHARE, cost / 2n], { account: dave.account }), "SlippageExceeded");
      await buy(dave, 15n * SHARE);
      expect((await desk.read.epoch([1n])).soldShares).to.equal(40n * SHARE);
      await time.increaseTo(Number(epoch.expiry) - DAY + 1);
      await publish(NAV);
      await reverts(desk.read.quote([SHARE]), "SalesClosed");
    });
  });

  describe("a far strike", () => {
    it("refuses a sale too small to cost a micro rather than give it away", async () => {
      const { fund, alice, publish } = await loadFixture(deployDesk);
      const far = await hre.viem.deployContract("GrabitCallDesk", [fund.address, 5_000n, VOL, RATE]);
      await fund.write.approve([far.address, SHARE], { account: alice.account });
      await far.write.deposit([SHARE], { account: alice.account });
      await publish(NAV);
      await far.write.startEpoch();
      // 50% above the NAV for a week at 30% volatility is worth nothing to the micro.
      expect((await far.read.epoch([1n])).startPremiumMicros).to.equal(0n);
      await reverts(far.read.quote([SHARE]), "PremiumTooSmall");
    });
  });

  describe("settlement", () => {
    it("settles out of the money: buyers get nothing, depositors their shares and every premium", async () => {
      const context = await loadFixture(liveEpoch);
      const { desk, fund, dollar, alice, bob, carol, buy } = context;
      const premium = await buy(carol, 20n * SHARE);
      const epoch = await settleAt(context, 101n * USD);
      expect(epoch.status).to.equal(2);
      expect(epoch.payoutShares).to.equal(0n);
      expect(await desk.read.claimable([1n, carol.account.address])).to.deep.equal([0n, 0n]);
      await reverts(desk.write.claim([1n], { account: carol.account }), "NothingToClaim");
      const aliceDollars = await dollar.read.balanceOf([alice.account.address]);
      await desk.write.claim([1n], { account: alice.account });
      await desk.write.claim([1n], { account: bob.account });
      expect(await fund.read.balanceOf([alice.account.address])).to.equal(50n * SHARE - 30n * SHARE + 30n * SHARE);
      expect((await dollar.read.balanceOf([alice.account.address])) - aliceDollars).to.equal(premium * 3n / 4n);
      await reverts(desk.write.claim([1n], { account: alice.account }), "AlreadyClaimed");
      expect(await fund.read.balanceOf([desk.address])).to.equal(0n);
      expect((await dollar.read.balanceOf([desk.address])) <= 1n).to.equal(true);
    });

    it("settles at the money with no payout", async () => {
      const context = await loadFixture(liveEpoch);
      await context.buy(context.carol, 40n * SHARE);
      const epoch = await settleAt(context, 102n * USD);
      expect(epoch.settlementNavMicros).to.equal(epoch.strikeMicros);
      expect(epoch.payoutShares).to.equal(0n);
    });

    it("settles in the money: buyers get MAG7 worth NAV − strike, depositors the rest and the premiums", async () => {
      const context = await loadFixture(liveEpoch);
      const { desk, fund, alice, bob, carol, dave, buy } = context;
      await buy(carol, 7_777_777n);
      await buy(dave, 12n * SHARE);
      const epoch = await settleAt(context, 110n * USD);
      const sold = 7_777_777n + 12n * SHARE;
      expect(epoch.payoutShares).to.equal(sold * 8n * USD / (110n * USD));
      expect(epoch.payoutShares).to.equal(payoutFor(sold, epoch.strikeMicros, epoch.settlementNavMicros));
      const [carolShares] = await desk.read.claimable([1n, carol.account.address]);
      const [daveShares] = await desk.read.claimable([1n, dave.account.address]);
      expect(carolShares).to.equal(7_777_777n * 8n / 110n);
      // Each payout is worth (NAV − K) per call at the settlement NAV, rounded down.
      expect(carolShares * 110n <= 7_777_777n * 8n).to.equal(true);
      const [aliceShares, aliceDollars] = await desk.read.claimable([1n, alice.account.address]);
      const [bobShares, bobDollars] = await desk.read.claimable([1n, bob.account.address]);
      expect(aliceShares + bobShares + carolShares + daveShares <= 40n * SHARE).to.equal(true);
      expect(aliceDollars + bobDollars <= epoch.premiumsMicros).to.equal(true);
      for (const wallet of [alice, bob, carol, dave]) await desk.write.claim([1n], { account: wallet.account });
      expect((await fund.read.balanceOf([desk.address])) <= 3n).to.equal(true);
    });

    it("settles on the first record at or after expiry, which the registry proves, and on no later one", async () => {
      const context = await loadFixture(liveEpoch);
      const { desk, publish, registry, epoch, erin } = context;
      await context.buy(context.carol, 10n * SHARE);
      await reverts(desk.write.submitLatestSettlement([1n]), "NotExpired");
      await time.increaseTo(Number(epoch.expiry) - 120);
      const before = await publish(120n * USD);
      const first = await publish(105n * USD, Number(epoch.expiry) + 30);
      await time.increase(300);
      const later = await publish(130n * USD);
      // A record from before expiry, one the registry never published, or none at all.
      await reverts(desk.write.submitSettlement([1n, before.navMicros, 0n, before.holdingsHash, BigInt(before.effectiveAt)]), "RecordBeforeExpiry");
      await reverts(desk.write.submitSettlement([1n, 999n * USD, 0n, first.holdingsHash, BigInt(first.effectiveAt)]), "RecordNotPublished");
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
      await time.increase(CALL_DESK_RULES.challengeSeconds);
      await reverts(desk.write.submitSettlement([1n, first.navMicros, 0n, first.holdingsHash, BigInt(first.effectiveAt)]), "ChallengeWindowClosed");
      await desk.write.settle([1n]);
      const settled = await desk.read.epoch([1n]);
      expect([settled.settlementNavMicros, Number(settled.settlementEffectiveAt)]).to.deep.equal([105n * USD, first.effectiveAt]);
      await reverts(desk.write.settle([1n]), "EpochNotLive");
      // The browser's check finds the same record from the registry's events.
      const rpc = chainRpc();
      const found = await firstRecordAtOrAfter(rpc, registry.address, Number(epoch.expiry));
      expect(found && [found.navMicros, found.effectiveAt]).to.deep.equal([105n * USD, first.effectiveAt]);
    });

    it("settles a weekend expiry on the first record of the next session, never on the frozen Friday NAV", async () => {
      const { desk, alice, carol, depositFor, publish, buy } = await loadFixture(deployDesk);
      await depositFor(alice, 10n * SHARE);
      // Two whole trading weeks after the chain's time (scripts/_calendar.ts), with no clock change.
      const weeks = nextTradingWeeks((await time.latest()) + HOUR, 2);
      // The last record of the first Friday at 19:55 New York; the epoch starts at 20:30,
      // after the session closed, on that record (35 minutes old).
      const friday = weeks.at(4, "19:55");
      await publish(NAV, friday);
      await time.setNextBlockTimestamp(weeks.at(4, "20:30"));
      await desk.write.startEpoch();
      await buy(carol, 10n * SHARE);
      const epoch = await desk.read.epoch([1n]);
      const expiry = Number(epoch.expiry);
      expect(new Date(expiry * 1000).toISOString()).to.equal(weeks.iso(11, "20:30"));
      // The next Friday, 20:30 New York: after the close, and the next session is Monday's.
      const closed = marketSession(expiry * 1000);
      expect([closed.open, closed.reason, closed.nextOpenAt]).to.deep.equal([false, "after_close", weeks.iso(14, "04:00")]);
      // Friday's last record before expiry (19:55 New York) cannot settle it.
      const frozen = await publish(104n * USD, weeks.at(11, "19:55"));
      await time.increaseTo(weeks.at(13, "07:00"));
      await reverts(desk.write.submitSettlement([1n, frozen.navMicros, 0n, frozen.holdingsHash, BigInt(frozen.effectiveAt)]), "RecordBeforeExpiry");
      await reverts(desk.write.submitLatestSettlement([1n]), "RecordBeforeExpiry");
      await reverts(desk.write.voidEpoch([1n]), "TooEarlyToVoid");
      // Monday, 04:00 New York: the session opens and the next record is taken.
      const monday = weeks.at(14, "04:00");
      expect(marketSession(monday * 1000).open).to.equal(true);
      const opening = await publish(106n * USD, monday);
      await desk.write.submitLatestSettlement([1n]);
      await time.increase(CALL_DESK_RULES.challengeSeconds);
      await desk.write.settle([1n]);
      const settled = await desk.read.epoch([1n]);
      expect([settled.settlementNavMicros, Number(settled.settlementEffectiveAt)]).to.deep.equal([106n * USD, opening.effectiveAt]);
      expect(settled.payoutShares).to.equal(10n * SHARE * 4n / 106n);
    });

    it("voids an epoch no record reached within 14 days of expiry: premiums back to buyers, shares to depositors", async () => {
      const context = await loadFixture(liveEpoch);
      const { desk, fund, dollar, alice, carol, epoch, buy } = context;
      const premium = await buy(carol, 10n * SHARE);
      await time.increaseTo(Number(epoch.expiry) + CALL_DESK_RULES.voidAfterSeconds - 10);
      await reverts(desk.write.voidEpoch([1n]), "TooEarlyToVoid");
      await time.increase(10);
      await desk.write.voidEpoch([1n]);
      expect((await desk.read.epoch([1n])).status).to.equal(3);
      expect(await desk.read.claimable([1n, carol.account.address])).to.deep.equal([0n, premium]);
      expect(await desk.read.claimable([1n, alice.account.address])).to.deep.equal([30n * SHARE, 0n]);
      const dollars = await dollar.read.balanceOf([carol.account.address]);
      await desk.write.claim([1n], { account: carol.account });
      expect((await dollar.read.balanceOf([carol.account.address])) - dollars).to.equal(premium);
      await desk.write.claim([1n], { account: alice.account });
      expect(await fund.read.balanceOf([alice.account.address])).to.equal(50n * SHARE);
      // The next epoch can start after a void.
      await context.depositFor(alice, SHARE);
      await context.publish(NAV);
      await desk.write.startEpoch();
    });

    it("does not void an epoch once a settlement record is submitted", async () => {
      const context = await loadFixture(liveEpoch);
      await expireAt(context, NAV);
      await context.desk.write.submitLatestSettlement([1n]);
      await time.increase(CALL_DESK_RULES.voidAfterSeconds + DAY);
      await reverts(context.desk.write.voidEpoch([1n]), "SettlementRecorded");
      await context.desk.write.settle([1n]);
    });

    it("rolls a depositor's shares into the next epoch and pays the premium", async () => {
      const context = await loadFixture(liveEpoch);
      const { desk, dollar, alice, carol, buy } = context;
      const premium = await buy(carol, 40n * SHARE);
      await settleAt(context, 104n * USD);
      const [shares, dollars] = await desk.read.claimable([1n, alice.account.address]);
      const before = await dollar.read.balanceOf([alice.account.address]);
      await desk.write.claimAndDeposit([1n], { account: alice.account });
      expect(await desk.read.depositOf([2n, alice.account.address])).to.equal(shares);
      expect((await dollar.read.balanceOf([alice.account.address])) - before).to.equal(dollars);
      expect(dollars).to.equal(premium * 3n / 4n);
      await context.publish(104n * USD);
      await desk.write.startEpoch();
      expect((await desk.read.epoch([2n])).strikeMicros).to.equal(strikeFor(104n * USD, CALL_DESK_TERMS.strikeBps));
    });
  });

  describe("invariants", () => {
    it("never pays out more than it holds, over 24 random epochs", async () => {
      const random = lcg(20261128);
      for (let round = 0; round < 24; round++) {
        const { desk, fund, dollar, alice, bob, carol, dave, erin, depositFor, buy, publish } = await loadFixture(deployDesk);
        const depositors = [alice, bob, erin];
        const buyers = [carol, dave, erin];
        let deposited = 0n;
        for (const wallet of depositors) {
          const shares = BigInt(Math.floor(random() * 20_000_000)) + 1n;
          deposited += shares;
          await depositFor(wallet, shares);
        }
        await publish(NAV);
        await desk.write.startEpoch();
        let sold = 0n;
        for (const wallet of buyers) {
          const left = deposited - sold;
          const shares = left === 0n ? 0n : BigInt(Math.floor(random() * Number(left))) + 1n;
          if (shares < 20_000n) continue;
          await buy(wallet, shares);
          sold += shares;
        }
        const nav = BigInt(Math.floor((0.8 + random() * 0.5) * 100 * 1e6));
        const epoch = await desk.read.epoch([1n]);
        await time.increaseTo(Number(epoch.expiry) + 1);
        await publish(nav);
        await desk.write.submitLatestSettlement([1n]);
        await time.increase(CALL_DESK_RULES.challengeSeconds);
        await desk.write.settle([1n]);
        const settled = await desk.read.epoch([1n]);
        const premiums = settled.premiumsMicros;
        let paidShares = 0n;
        let paidDollars = 0n;
        for (const wallet of [alice, bob, carol, dave, erin]) {
          const [shares, dollars] = await desk.read.claimable([1n, wallet.account.address]);
          paidShares += shares;
          paidDollars += dollars;
          if (shares > 0n || dollars > 0n) await desk.write.claim([1n], { account: wallet.account });
        }
        expect(paidShares <= deposited, `round ${round}: shares`).to.equal(true);
        expect(paidDollars <= premiums, `round ${round}: dollars`).to.equal(true);
        // What stays behind is rounding dust: at most a micro per claimant.
        expect(await fund.read.balanceOf([desk.address]), `round ${round}`).to.equal(deposited - paidShares);
        expect(deposited - paidShares <= 5n && premiums - paidDollars <= 5n, `round ${round}: dust`).to.equal(true);
        expect(await dollar.read.balanceOf([desk.address])).to.equal(premiums - paidDollars);
        // Buyers' payouts are worth no more than their calls pay at the settlement NAV.
        expect(settled.payoutShares * settled.settlementNavMicros <= sold * (settled.settlementNavMicros > settled.strikeMicros ? settled.settlementNavMicros - settled.strikeMicros : 0n)).to.equal(true);
      }
    });
  });

  describe("gas", () => {
    it("reports the gas of each step", async () => {
      const context = await loadFixture(deployDesk);
      const { desk, fund, dollar, alice, carol, gasOf, publish } = context;
      await fund.write.approve([desk.address, 10n * SHARE], { account: alice.account });
      const gas: Record<string, bigint> = {};
      gas.deposit = await gasOf(await desk.write.deposit([10n * SHARE], { account: alice.account }));
      await publish(NAV);
      gas.startEpoch = await gasOf(await desk.write.startEpoch());
      const [, cost] = await desk.read.quote([5n * SHARE]);
      await dollar.write.approve([desk.address, cost], { account: carol.account });
      gas.buyCalls = await gasOf(await desk.write.buyCalls([5n * SHARE, cost], { account: carol.account }));
      const epoch = await desk.read.epoch([1n]);
      await time.increaseTo(Number(epoch.expiry) + 1);
      await publish(110n * USD);
      gas.submitLatestSettlement = await gasOf(await desk.write.submitLatestSettlement([1n]));
      await time.increase(CALL_DESK_RULES.challengeSeconds);
      gas.settle = await gasOf(await desk.write.settle([1n]));
      gas.claimDepositor = await gasOf(await desk.write.claim([1n], { account: alice.account }));
      gas.claimBuyer = await gasOf(await desk.write.claim([1n], { account: carol.account }));
      console.log(`      gas: ${Object.entries(gas).map(([name, used]) => `${name} ${used}`).join(", ")}`);
      expect(gas.buyCalls < 250_000n && gas.startEpoch < 250_000n).to.equal(true);
    });
  });

  describe("app client", () => {
    afterEach(() => setTestDeployment(TEST_DEPLOYMENT));

    it("uses the selectors, topics and errors of the compiled contract", async () => {
      const abi = (await hre.artifacts.readArtifact("GrabitCallDesk")).abi as readonly AbiItem[];
      const functions = new Set(abi.filter(item => item.type === "function").map(item => toFunctionSelector(item as never)));
      for (const [name, selector] of Object.entries(CALL_DESK_SELECTORS)) expect(functions.has(selector), name).to.equal(true);
      const signature = (item: { name: string; inputs: readonly { type: string }[] }) => `${item.name}(${item.inputs.map(input => input.type).join(",")})`;
      const events = Object.fromEntries(abi.filter(item => item.type === "event").map(item => [(item as { name: string }).name, toEventSelector(signature(item as never))]));
      expect(CALL_DESK_EVENTS).to.deep.equal({
        deposited: events.Deposited, depositWithdrawn: events.DepositWithdrawn, epochStarted: events.EpochStarted, callsBought: events.CallsBought,
        settlementSubmitted: events.SettlementSubmitted, epochSettled: events.EpochSettled, epochVoided: events.EpochVoided, claimed: events.Claimed,
      });
      const errors = new Set(abi.filter(item => item.type === "error").map(item => keccak256(toBytes(signature(item as never))).slice(0, 10)));
      for (const selector of Object.keys(CALL_DESK_ERRORS)) expect(errors.has(selector), selector).to.equal(true);
    });

    it("reads the desk, sends the app's own calldata and checks the premium and the settlement", async () => {
      const context = await loadFixture(liveEpoch);
      const { desk, fund, dollar, registry, carol, publicClient, publish } = context;
      setTestDeployment({ ...TEST_DEPLOYMENT, callDesk: desk.address.toLowerCase(), fund: fund.address.toLowerCase(), dollar: dollar.address.toLowerCase(), registry: registry.address.toLowerCase() });
      const rpc = chainRpc();
      const send = async (request: { to: string; data: string }) => {
        const hash = await carol.sendTransaction({ to: request.to as Address, data: request.data as `0x${string}` });
        const receipt = await publicClient.waitForTransactionReceipt({ hash });
        expect(receipt.status).to.equal("success");
        return { hash, block: Number(receipt.blockNumber), status: "success", logs: receipt.logs.map(log => ({ address: log.address, topics: [...log.topics], data: log.data })) } as FundReceipt;
      };
      await publish(NAV);
      let { desk: state, account } = await readCallDesk(carol.account.address, { rpc });
      expect(state.current?.id).to.equal(1);
      expect(state.current?.strikeMicros).to.equal(102n * USD);
      expect(state.terms).to.deep.include({ strikeBps: 200, volatility: 0.3, rate: 0.04 });
      expect(state.pendingEpoch).to.equal(2);
      if (!state.quote || state.quote.perShareMicros === null) throw new Error("no quote");
      const check = checkPremium(state.quote.perShareMicros, state.quote.navMicros, state.current!.strikeMicros, state.current!.expiry - state.time, state.terms);
      expect(check.matches, `${check.recomputedMicros} vs ${state.quote.perShareMicros}`).to.equal(true);
      // Buy two calls with an exact approval, then deposit one MAG7 for the next epoch.
      const cost = premiumCost(2n * SHARE, state.quote.perShareMicros) + 10n;
      await send(callDeskCalls.approveDollars(cost));
      expect(deskFilled(await send(callDeskCalls.buyCalls(2n * SHARE, cost)), "buyCalls")).to.equal(true);
      await send(callDeskCalls.approveShares(SHARE));
      expect(deskFilled(await send(callDeskCalls.deposit(SHARE)), "deposit")).to.equal(true);
      ({ desk: state, account } = await readCallDesk(carol.account.address, { rpc }));
      expect(account).to.deep.include({ currentCalls: 2n * SHARE, pendingDeposit: SHARE, currentDeposit: 0n, shareAllowanceMicros: 0n });
      expect(state.pendingDeposited).to.equal(SHARE);
      // Expiry, settlement in the money and the claim, all from the app's calldata.
      await time.increaseTo(state.current!.expiry + 60);
      await publish(112n * USD);
      await send(callDeskCalls.submitLatestSettlement(1));
      await time.increase(CALL_DESK_RULES.challengeSeconds);
      expect(deskFilled(await send(callDeskCalls.settle(1)), "settle")).to.equal(true);
      ({ desk: state, account } = await readCallDesk(carol.account.address, { rpc }));
      expect(state.history.map(epoch => [epoch.id, epoch.status])).to.deep.equal([[1, "settled"]]);
      expect(account?.claims).to.deep.equal([{ epoch: 1, shares: payoutFor(2n * SHARE, 102n * USD, 112n * USD), dollars: 0n }]);
      expect(await checkSettlement(state.history[0], { rpc })).to.deep.include({ state: "match" });
      expect(deskFilled(await send(callDeskCalls.claim(1)), "claim")).to.equal(true);
    });
  });
});

/** The app's RPC shape, answered by the Hardhat network, which reports Base Sepolia's chain id. */
function chainRpc() {
  return async (method: string, params: unknown[]) => method === "eth_chainId" ? "0x14a34" : hre.network.provider.request({ method, params });
}
