/**
 * Property tests of the security review (docs/SECURITY_REVIEW.md, "Invariant tests"): seeded random
 * sequences by several accounts, with the properties checked after every step. The seeds are fixed, so
 * every run takes the same path; INVARIANT_SCALE (default 1) multiplies the number of steps for a
 * longer run. The two Uniswap v4 hooks' sequence is in ClosedMarketPools.test.ts, where their pools
 * and the session calendar are set up.
 *
 * A step that the contract refuses for a reason the sequence can produce (too small, too much, a
 * stale NAV, a pause) is counted; any other revert fails the run.
 */
import { expect } from "chai";
import hre from "hardhat";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import { getAddress, maxUint256, parseEventLogs, type Address, type Hash } from "viem";
import { productKey, toBytes32 } from "../../relayer/src/ids";

/** A MockAggregator with 8 decimals, named for its type. */
const deployAggregator = (description: string) => hre.viem.deployContract("MockAggregator", [8, description]);

const MAG7 = productKey("mag7");
const USD = 1_000_000n;
const SHARE = 1_000_000n;
const WAD = 10n ** 18n;
const DAY = 86_400;
const HOUR = 3_600;
const YEAR = 365n * 86_400n;
const NAV = 100n * USD;
const SCALE = Math.max(1, Number(process.env.INVARIANT_SCALE ?? "1"));

/** A small deterministic generator, so a seed always gives the same sequence. */
function lcg(seed: number) {
  let state = seed >>> 0;
  const next = () => (state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0) / 2 ** 32;
  return {
    next,
    /** An integer in [0, n). */
    below: (n: number) => Math.floor(next() * n),
    /** A bigint in [low, high], for ranges under 2^53. */
    between: (low: bigint, high: bigint) => (high <= low ? low : low + BigInt(Math.floor(next() * Number(high - low + 1n)))),
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)],
  };
}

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

/** Runs a step: true when it went through, false when it was refused for one of `allowed`. */
async function attempt(action: () => Promise<unknown>, allowed: string[], refused?: Record<string, number>): Promise<boolean> {
  try {
    await action();
    return true;
  } catch (error) {
    const text = errorNames(error);
    const reason = allowed.find(name => text.includes(name));
    if (!reason) throw error;
    if (refused) refused[reason] = (refused[reason] ?? 0) + 1;
    return false;
  }
}

/** The registry, demo dollar and fund with a first record at $100, and five wallets holding 10,000 dUSD each. */
async function deployBase() {
  const [admin, relayer, ...rest] = await hre.viem.getWalletClients();
  const actors = rest.slice(0, 5);
  const publicClient = await hre.viem.getPublicClient();
  const registry = await hre.viem.deployContract("GrabitNavRegistry", [admin.account.address, relayer.account.address]);
  const dollar = await hre.viem.deployContract("GrabitDemoDollar", [admin.account.address]);
  const fund = await hre.viem.deployContract("GrabitBasketFund", ["Grabit MAG7 Basket", "MAG7", dollar.address, registry.address, MAG7, admin.account.address]);
  await dollar.write.setMinter([fund.address]);
  let records = 1;
  /** Publishes a NAV record dated the next block. */
  async function publish(nav: bigint) {
    const effectiveAt = (await time.latest()) + 1;
    await time.setNextBlockTimestamp(effectiveAt);
    const holdingsHash = toBytes32((records++).toString(16).padStart(64, "0"));
    await registry.write.publishNav([MAG7, nav, 0n, holdingsHash, BigInt(effectiveAt)], { account: relayer.account });
    return { navMicros: nav, holdingsHash, effectiveAt };
  }
  await publish(NAV);
  for (const wallet of actors) {
    await dollar.write.claim({ account: wallet.account });
    await dollar.write.approve([fund.address, maxUint256], { account: wallet.account });
  }
  return { admin, relayer, actors, publicClient, registry, dollar, fund, publish };
}

type Base = Awaited<ReturnType<typeof deployBase>>;
type Wallet = Base["actors"][number];

/** A NAV a few percent from `nav`, kept between $20 and $500. */
function walk(rnd: ReturnType<typeof lcg>, nav: bigint, percent: number): bigint {
  const moved = nav + (nav * BigInt(Math.round((rnd.next() * 2 - 1) * percent * 100))) / 10_000n;
  return moved < 20n * USD ? 20n * USD : moved > 500n * USD ? 500n * USD : moved;
}

describe("Invariants (docs/SECURITY_REVIEW.md)", () => {
  it("fund: shares and dollars follow the NAV exactly, and no order or round trip creates value", async () => {
    const { actors, dollar, fund, publish } = await deployBase();
    const rnd = lcg(0x0f0d);
    const steps = 1_200 * SCALE;
    let nav = NAV;
    const shares = new Map<Address, bigint>(actors.map(wallet => [wallet.account.address, 0n]));
    const dollars = new Map<Address, bigint>(actors.map(wallet => [wallet.account.address, 10_000n * USD]));
    // Everyone's dollars and what all the shares redeem for at the NAV. (Summed per holder the
    // rounding would move by a micro when shares change hands; the total does not.)
    const wealth = () => [...dollars.values()].reduce((sum, value) => sum + value, 0n) + ([...shares.values()].reduce((sum, value) => sum + value, 0n) * nav) / SHARE;
    const counts = { invested: 0, redeemed: 0, transfers: 0, roundTrips: 0, records: 0 };
    const refused: Record<string, number> = {};

    async function invest(wallet: Wallet, amount: bigint): Promise<bigint> {
      const who = wallet.account.address;
      if (!(await attempt(() => fund.write.invest([amount, 0n], { account: wallet.account }), ["BelowMinimum", "InsufficientBalance", "SlippageExceeded"], refused))) {
        expect(amount < 10n * USD || amount > dollars.get(who)! || (amount * SHARE) / nav === 0n, "an order within the rules was refused").to.equal(true);
        return 0n;
      }
      const issued = (amount * SHARE) / nav;
      dollars.set(who, dollars.get(who)! - amount);
      shares.set(who, shares.get(who)! + issued);
      return issued;
    }
    async function redeem(wallet: Wallet, amount: bigint): Promise<bigint> {
      const who = wallet.account.address;
      if (!(await attempt(() => fund.write.redeem([amount, 0n], { account: wallet.account }), ["InvalidAmount", "InsufficientBalance", "SlippageExceeded"], refused))) {
        expect(amount === 0n || amount > shares.get(who)! || (amount * nav) / SHARE === 0n, "a redemption within the rules was refused").to.equal(true);
        return 0n;
      }
      const paid = (amount * nav) / SHARE;
      shares.set(who, shares.get(who)! - amount);
      dollars.set(who, dollars.get(who)! + paid);
      return paid;
    }

    for (let step = 0; step < steps; step++) {
      const wallet = rnd.pick(actors);
      const who = wallet.account.address;
      const before = wealth();
      const roll = rnd.next();
      if (roll < 0.08) {
        nav = walk(rnd, nav, 3);
        await publish(nav);
        counts.records += 1;
        continue; // a new NAV revalues every share: the only step that may raise anyone's wealth
      } else if (roll < 0.45) {
        // Mostly orders within the rules; some under the $10 minimum or over the balance.
        const amount = rnd.next() < 0.1 ? rnd.between(1n, 12n * USD) : rnd.between(10n * USD, dollars.get(who)! + (rnd.next() < 0.05 ? USD : 0n));
        if ((await invest(wallet, amount)) > 0n) counts.invested += 1;
      } else if (roll < 0.75) {
        const held = shares.get(who)!;
        const amount = rnd.next() < 0.1 ? rnd.between(0n, 3n) : rnd.next() < 0.2 ? held : rnd.between(0n, held + (rnd.next() < 0.05 ? 1n : 0n));
        if ((await redeem(wallet, amount)) > 0n) counts.redeemed += 1;
      } else if (roll < 0.87) {
        const to = rnd.pick(actors).account.address;
        const amount = rnd.between(0n, shares.get(who)!);
        await fund.write.transfer([to, amount], { account: wallet.account });
        shares.set(who, shares.get(who)! - amount);
        shares.set(to, shares.get(to)! + amount);
        counts.transfers += 1;
      } else {
        // In and straight out again at one NAV: never more back than went in, and under a share's price lost.
        const amount = rnd.between(10n * USD, dollars.get(who)! < 10n * USD ? 10n * USD : dollars.get(who)!);
        const issued = await invest(wallet, amount);
        if (issued > 0n) {
          const back = await redeem(wallet, issued);
          expect(back <= amount, `round trip of ${amount} paid ${back}`).to.equal(true);
          expect(amount - back <= nav / SHARE + 1n, `round trip of ${amount} lost ${amount - back}`).to.equal(true);
          counts.roundTrips += 1;
        }
      }
      // No order creates value at the NAV it filled at: rounding only ever takes a fraction of a micro.
      const after = wealth();
      expect(after <= before, `step ${step}: wealth at the NAV rose from ${before} to ${after}`).to.equal(true);
      expect(before - after <= nav / SHARE + 2n, `step ${step}: wealth fell by ${before - after}`).to.equal(true);
      expect(await fund.read.balanceOf([who])).to.equal(shares.get(who));
      expect(await dollar.read.balanceOf([who])).to.equal(dollars.get(who));
      if (step % 100 === 0 || step === steps - 1) {
        // The contract's books are the model's: every balance, the supply, the holder count; and the
        // fund holds no dollars (it burns what it takes and mints what it pays).
        for (const account of actors.map(actor => actor.account.address)) {
          expect(await fund.read.balanceOf([account])).to.equal(shares.get(account));
          expect(await dollar.read.balanceOf([account])).to.equal(dollars.get(account));
        }
        const supply = [...shares.values()].reduce((sum, value) => sum + value, 0n);
        expect(await fund.read.totalSupply()).to.equal(supply);
        expect(await fund.read.investorCount()).to.equal(BigInt([...shares.values()].filter(value => value > 0n).length));
        expect(await dollar.read.balanceOf([fund.address])).to.equal(0n);
        expect(await dollar.read.totalSupply()).to.equal([...dollars.values()].reduce((sum, value) => sum + value, 0n));
      }
    }
    console.log(`      fund: ${steps} steps ${JSON.stringify(counts)}, refused ${JSON.stringify(refused)}`);
    expect(counts.invested > 100 && counts.redeemed > 100 && counts.roundTrips > 50).to.equal(true);
  });

  it("lending: the books balance, the indices only rise and no faster than the rate, and a liquidation takes no more than it pays for", async () => {
    const base = await deployBase();
    const { admin, actors, dollar, fund, publish } = base;
    const market = await hre.viem.deployContract("GrabitLendingMarket", [dollar.address, fund.address, admin.account.address]);
    await market.write.unpause({ account: admin.account });
    for (const wallet of actors) {
      await dollar.write.approve([market.address, maxUint256], { account: wallet.account });
      await fund.write.approve([market.address, maxUint256], { account: wallet.account });
      await fund.write.invest([4_000n * USD, 0n], { account: wallet.account });
    }
    const rnd = lcg(0x1e9d);
    const steps = 500 * SCALE;
    let nav = NAV;
    let paused = false;
    const counts = { supplied: 0, withdrawn: 0, posted: 0, taken: 0, borrowed: 0, repaid: 0, liquidated: 0, badDebt: 0, donated: 0, records: 0, jumps: 0 };
    const refused: Record<string, number> = {};
    const stale = ["NavTooOld", "NavUnavailable"];
    let previous = { supplyIndex: await market.read.supplyIndex(), borrowIndex: await market.read.borrowIndex(), at: await market.read.lastAccrualTime() };

    for (let step = 0; step < steps; step++) {
      const wallet = rnd.pick(actors);
      const who = wallet.account.address;
      const roll = rnd.next();
      if (paused && rnd.next() < 0.4) {
        paused = false;
        await market.write.unpause({ account: admin.account });
      }
      if (roll < 0.07) {
        await time.increase(Number(rnd.between(60n, 5n * BigInt(DAY))));
        await publish(nav);
        counts.jumps += 1;
      } else if (roll < 0.16) {
        // A random walk, with crashes that leave loans past their threshold or short of collateral,
        // and recoveries after them.
        const shock = rnd.next();
        nav = shock < 0.12 ? (nav * BigInt(25 + rnd.below(15))) / 100n
          : shock < 0.32 ? (nav * BigInt(50 + rnd.below(30))) / 100n
          : shock < 0.55 ? (nav * BigInt(130 + rnd.below(90))) / 100n
          : walk(rnd, nav, 8);
        nav = nav < 20n * USD ? 20n * USD : nav > 500n * USD ? 500n * USD : nav;
        await publish(nav);
        counts.records += 1;
      } else if (roll < 0.3) {
        // A quarter of the supplies are dust, the opening of the inflation the review found (SR-03).
        const amount = rnd.next() < 0.25 ? rnd.between(1n, 5n) : rnd.between(USD, 2_000n * USD);
        if (await attempt(() => market.write.supply([amount], { account: wallet.account }), ["InvalidAmount", "InsufficientBalance", "ContractPaused"], refused)) counts.supplied += 1;
      } else if (roll < 0.42) {
        const balance = await market.read.supplyBalanceOf([who]);
        const kind = rnd.next();
        const amount = kind < 0.4 ? maxUint256 : kind < 0.6 && balance > 5n ? balance - rnd.between(1n, 5n) : rnd.between(0n, balance);
        if (await attempt(() => market.write.withdraw([amount], { account: wallet.account }), ["InvalidAmount", "InsufficientLiquidity", "InsufficientBalance"], refused)) counts.withdrawn += 1;
      } else if (roll < 0.52) {
        const amount = rnd.between(1n, await fund.read.balanceOf([who]));
        if (await attempt(() => market.write.supplyCollateral([amount], { account: wallet.account }), ["InvalidAmount", "ContractPaused"], refused)) counts.posted += 1;
      } else if (roll < 0.6) {
        const amount = rnd.next() < 0.3 ? maxUint256 : rnd.between(0n, await market.read.collateralOf([who]));
        if (await attempt(() => market.write.withdrawCollateral([amount], { account: wallet.account }), ["InvalidAmount", "InsufficientBalance", "InsufficientCollateral", ...stale], refused)) counts.taken += 1;
      } else if (roll < 0.74) {
        // Mostly near the limit, so that a fall in the NAV has loans to liquidate.
        const limit = ((await market.read.collateralOf([who])) * nav) / (2n * SHARE);
        const debt = await market.read.borrowBalanceOf([who]);
        const room = limit > debt ? limit - debt : 0n;
        const amount = rnd.between((room * 6n) / 10n, room + (rnd.next() < 0.1 ? 20n * USD : 0n));
        if (await attempt(() => market.write.borrow([amount], { account: wallet.account }), ["InvalidAmount", "BelowMinimum", "InsufficientLiquidity", "InsufficientCollateral", "ContractPaused", ...stale], refused)) counts.borrowed += 1;
      } else if (roll < 0.84) {
        const debt = await market.read.borrowBalanceOf([who]);
        const amount = rnd.next() < 0.4 ? maxUint256 : rnd.between(0n, debt);
        if (await attempt(() => market.write.repay([amount], { account: wallet.account }), ["InvalidAmount", "InsufficientBalance", "InsufficientAllowance"], refused)) counts.repaid += 1;
      } else if (roll < 0.93) {
        // Liquidate the first loan past its threshold; a loan within it is always refused.
        const others = actors.filter(actor => actor !== wallet);
        const states = await Promise.all(others.map(async borrower => {
          const target = borrower.account.address;
          const [debtBefore, collateralBefore] = await Promise.all([market.read.borrowBalanceOf([target]), market.read.collateralOf([target])]);
          return { target, debtBefore, collateralBefore, due: debtBefore !== 0n && collateralBefore !== 0n && debtBefore > (collateralBefore * nav * 65n) / (100n * SHARE) };
        }));
        const chosen = states.find(state => state.due) ?? rnd.pick(states);
        const { target, debtBefore, collateralBefore, due } = chosen;
        const dollarsBefore = await dollar.read.balanceOf([who]);
        const sharesBefore = await fund.read.balanceOf([who]);
        let hash: Hash | undefined;
        const went = await attempt(async () => { hash = await market.write.liquidate([target, maxUint256, 0n], { account: wallet.account }); }, ["NotLiquidatable", "InsufficientBalance", ...stale], refused);
        expect(!went || due, `step ${step}: a loan within its threshold was liquidated`).to.equal(true);
        if (went) {
          const receipt = await base.publicClient.waitForTransactionReceipt({ hash: hash! });
          const [event] = parseEventLogs({ abi: market.abi, logs: receipt.logs, eventName: "Liquidated" });
          const { repaid, seized, navPerShareMicros } = event.args;
          // The liquidator pays exactly `repaid` and takes exactly `seized`: MAG7 worth at most 8% more.
          expect(dollarsBefore - (await dollar.read.balanceOf([who]))).to.equal(repaid);
          expect((await fund.read.balanceOf([who])) - sharesBefore).to.equal(seized);
          expect(seized * navPerShareMicros * 100n <= repaid * 108n * SHARE, `step ${step}: seized ${seized} for ${repaid}`).to.equal(true);
          expect(collateralBefore - (await market.read.collateralOf([target]))).to.equal(seized);
          // The debt falls by no more than was paid (rounding favours the market), and by half at most.
          const debtAfter = await market.read.borrowBalanceOf([target]);
          expect(debtAfter + repaid >= debtBefore, `step ${step}: debt fell from ${debtBefore} to ${debtAfter} for ${repaid}`).to.equal(true);
          expect(repaid <= debtBefore / 2n + debtBefore / 1_000n + 2n, `step ${step}: repaid ${repaid} of ${debtBefore}`).to.equal(true);
          counts.liquidated += 1;
          if (debtAfter > 0n && collateralBefore === seized) {
            // Nothing left to seize: the rest of the debt stays on the account and in the market's total.
            counts.badDebt += 1;
            expect((await market.read.totalBorrowed()) >= debtAfter).to.equal(true);
            expect(await market.read.isLiquidatable([target])).to.equal(false);
          }
        }
      } else if (roll < 0.98) {
        // Dollars sent to the market outside supply(): they are reserves, never a lender's.
        const amount = rnd.between(1n, 300n * USD);
        if (await attempt(() => dollar.write.transfer([market.address, amount], { account: wallet.account }), ["InsufficientBalance"], refused)) counts.donated += 1;
      } else if (!paused) {
        paused = true;
        await market.write.pause({ account: admin.account });
      }

      // After every step. What the market holds and is owed covers what it owes its lenders, and
      // the difference is its reserves.
      const [cash, borrowed, supplied, reserves] = await Promise.all([market.read.cash(), market.read.totalBorrowed(), market.read.totalSupplied(), market.read.reserves()]);
      expect(cash + borrowed >= supplied, `step ${step}: holds ${cash}, is owed ${borrowed}, owes ${supplied}`).to.equal(true);
      expect(reserves).to.equal(cash + borrowed - supplied);
      // Interest only accrues: neither index ever falls, and neither rises faster than the steepest
      // rate (50% a year at full utilization; lenders get nine tenths of it), whatever the supply (SR-03).
      const current = { supplyIndex: await market.read.supplyIndex(), borrowIndex: await market.read.borrowIndex(), at: await market.read.lastAccrualTime() };
      const elapsed = current.at - previous.at;
      expect(current.supplyIndex >= previous.supplyIndex && current.borrowIndex >= previous.borrowIndex, `step ${step}: an index fell`).to.equal(true);
      expect((current.borrowIndex - previous.borrowIndex) * YEAR * 1_000n <= previous.borrowIndex * elapsed * 501n, `step ${step}: the borrow index rose ${current.borrowIndex - previous.borrowIndex} in ${elapsed}s`).to.equal(true);
      expect((current.supplyIndex - previous.supplyIndex) * YEAR * 1_000n <= previous.supplyIndex * elapsed * 451n, `step ${step}: the supply index rose ${current.supplyIndex - previous.supplyIndex} in ${elapsed}s`).to.equal(true);
      previous = current;
      if (step % 10 === 0 || step === steps - 1) {
        // Every account's principal and collateral add up to the totals, and the collateral is there.
        const accounts = actors.map(actor => actor.account.address);
        const sum = async (read: (account: Address) => Promise<bigint>) => (await Promise.all(accounts.map(read))).reduce((total, value) => total + value, 0n);
        expect(await sum(account => market.read.supplyPrincipalOf([account]))).to.equal(await market.read.totalSupplyPrincipal());
        expect(await sum(account => market.read.borrowPrincipalOf([account]))).to.equal(await market.read.totalBorrowPrincipal());
        const collateral = await sum(account => market.read.collateralOf([account]));
        expect(collateral).to.equal(await market.read.totalCollateral());
        expect(await fund.read.balanceOf([market.address])).to.equal(collateral);
      }
    }
    console.log(`      lending: ${steps} steps ${JSON.stringify(counts)}, refused ${JSON.stringify(refused)}`);
    expect(counts.borrowed > 10 && counts.liquidated > 0 && counts.badDebt > 0 && counts.donated > 0).to.equal(true);
    expect((await market.read.supplyIndex()) < 2n * WAD, "the lenders' index stayed near 1").to.equal(true);
  });

  for (const kind of ["call", "put"] as const) {
    it(`${kind} desk: never pays out more than it holds, and every MAG7 and dollar is accounted for across epochs, settled or voided`, async () => {
      const base = await deployBase();
      const { actors, dollar, fund, publish } = base;
      const isCall = kind === "call";
      const deployed = isCall
        ? await hre.viem.deployContract("GrabitCallDesk", [fund.address, 200n, 300_000_000_000_000_000n, 40_000_000_000_000_000n])
        : await hre.viem.deployContract("GrabitPutDesk", [fund.address, 200n, 300_000_000_000_000_000n, 40_000_000_000_000_000n]);
      const callDesk = await hre.viem.getContractAt("GrabitCallDesk", deployed.address);
      const putDesk = await hre.viem.getContractAt("GrabitPutDesk", deployed.address);
      // The desks share deposit, withdrawDeposit, claim, claimable and the epoch views with the same
      // signatures. A union of the two contract types is not callable in TypeScript, so the shared
      // calls are typed as the call desk's; at run time they go through the deployed desk's own ABI.
      const desk = deployed as unknown as typeof callDesk;
      for (const wallet of actors) {
        await fund.write.invest([5_000n * USD, 0n], { account: wallet.account });
        await fund.write.approve([desk.address, maxUint256], { account: wallet.account });
        await dollar.write.approve([desk.address, maxUint256], { account: wallet.account });
      }
      const accounts = actors.map(actor => actor.account.address);
      const rnd = lcg(isCall ? 0xca11 : 0x9a75);
      const epochs = 22 * SCALE;
      let nav = NAV;
      let stepCount = 0;
      const counts = { deposits: 0, withdrawals: 0, sales: 0, settled: 0, voided: 0, inTheMoney: 0, claims: 0, rolled: 0, laterRefused: 0 };
      const refused: Record<string, number> = {};
      /** What the desk takes deposits in: MAG7 for calls, dollars for puts. */
      const collateral = isCall ? fund : dollar;
      const held = async (token: typeof fund | typeof dollar) => (await Promise.all([...accounts, desk.address].map(account => token.read.balanceOf([account])))).reduce((sum, value) => sum + value, 0n);
      const totalShares = await held(fund);
      const totalDollars = await held(dollar);

      /**
       * What the desk owes: every unclaimed claim of every final epoch, the deposits and premiums of a
       * live one, and the pending deposits. It must hold at least that much of each token, and nothing
       * left the system: the accounts' balances and the desk's add up to what they started with.
       */
      async function checkBooks(label: string) {
        const pending = await desk.read.pendingEpoch();
        const last = await desk.read.lastStartedEpoch();
        let owedCollateral = 0n;
        let owedDollars = 0n;
        for (let id = 1n; id <= last; id++) {
          const epoch = isCall ? await callDesk.read.epoch([id]) : await putDesk.read.epoch([id]);
          if (epoch.status === 1) {
            owedCollateral += isCall ? (epoch as Awaited<ReturnType<typeof callDesk.read.epoch>>).depositedShares : (epoch as Awaited<ReturnType<typeof putDesk.read.epoch>>).collateralMicros;
            owedDollars += epoch.premiumsMicros;
            continue;
          }
          for (const account of accounts) {
            const [first, second] = await desk.read.claimable([id, account]);
            owedCollateral += first;
            owedDollars += second;
          }
        }
        for (const account of accounts) owedCollateral += await desk.read.depositOf([pending, account]);
        const deskShares = await fund.read.balanceOf([desk.address]);
        const deskDollars = await dollar.read.balanceOf([desk.address]);
        if (isCall) {
          expect(deskShares >= owedCollateral, `${label}: the desk holds ${deskShares} MAG7 and owes ${owedCollateral}`).to.equal(true);
          expect(deskDollars >= owedDollars, `${label}: the desk holds ${deskDollars} dUSD and owes ${owedDollars}`).to.equal(true);
        } else {
          expect(deskShares, `${label}: the put desk never holds MAG7`).to.equal(0n);
          expect(deskDollars >= owedCollateral + owedDollars, `${label}: the desk holds ${deskDollars} dUSD and owes ${owedCollateral + owedDollars}`).to.equal(true);
        }
        expect(await held(fund), `${label}: MAG7 is conserved`).to.equal(totalShares);
        expect(await held(dollar), `${label}: dUSD is conserved`).to.equal(totalDollars);
        return { deskShares, deskDollars, owedCollateral, owedDollars };
      }

      /** One account claims one final epoch, paid or rolled, and receives exactly what claimable() said. */
      async function claim(wallet: Wallet, id: bigint) {
        const who = wallet.account.address;
        const [first, second] = await desk.read.claimable([id, who]);
        const pending = await desk.read.pendingEpoch();
        const before = { collateral: await collateral.read.balanceOf([who]), dollars: await dollar.read.balanceOf([who]), pending: await desk.read.depositOf([pending, who]) };
        const roll = rnd.next() < 0.35;
        const went = await attempt(() => (roll ? desk.write.claimAndDeposit([id], { account: wallet.account }) : desk.write.claim([id], { account: wallet.account })), ["NothingToClaim", "AlreadyClaimed"], refused);
        expect(went, "a claim goes through exactly when there is something to claim").to.equal(first + second > 0n);
        if (!went) return;
        stepCount += 1;
        counts.claims += 1;
        if (roll) counts.rolled += 1;
        const after = { collateral: await collateral.read.balanceOf([who]), dollars: await dollar.read.balanceOf([who]), pending: await desk.read.depositOf([pending, who]) };
        if (isCall) {
          expect(after.collateral - before.collateral).to.equal(roll ? 0n : first);
          expect(after.dollars - before.dollars).to.equal(second);
        } else {
          expect(after.dollars - before.dollars).to.equal(roll ? second : first + second);
        }
        expect(after.pending - before.pending).to.equal(roll ? first : 0n);
        expect(await desk.read.claimable([id, who])).to.deep.equal([0n, 0n]);
      }

      for (let round = 1; round <= epochs; round++) {
        const id = BigInt(round);
        // Deposits and withdrawals for the pending epoch, and claims of earlier ones.
        const moves = 3 + rnd.below(6);
        for (let move = 0; move < moves; move++) {
          const wallet = rnd.pick(actors);
          const who = wallet.account.address;
          const roll = rnd.next();
          stepCount += 1;
          if (roll < 0.6 || move === 0) {
            const balance = await collateral.read.balanceOf([who]);
            const most = isCall ? 20n * SHARE : 2_000n * USD;
            const amount = rnd.next() < 0.1 ? rnd.between(1n, 3n) : rnd.between(isCall ? SHARE / 10n : 50n * USD, balance < most ? balance : most);
            if (amount <= balance && await attempt(() => desk.write.deposit([amount], { account: wallet.account }), ["InvalidAmount"], refused)) counts.deposits += 1;
          } else if (roll < 0.8) {
            const deposited = await desk.read.depositOf([id, who]);
            const amount = rnd.next() < 0.3 ? deposited : rnd.between(0n, deposited);
            if (await attempt(() => desk.write.withdrawDeposit([amount], { account: wallet.account }), ["InvalidAmount", "InsufficientDeposit"], refused)) counts.withdrawals += 1;
          } else if (round > 1) {
            await claim(wallet, BigInt(1 + rnd.below(round - 1)));
          }
        }
        // The epoch starts on a fresh record. A pending epoch nobody funded (enough) gets one more deposit.
        nav = walk(rnd, nav, 4);
        await publish(nav);
        if (!(await attempt(() => desk.write.startEpoch({ account: rnd.pick(actors).account }), ["NothingDeposited", "CollateralTooSmall"], refused))) {
          // Everyone takes back what earlier epochs owe them, and the one who then holds most funds the epoch.
          for (let earlier = 1n; earlier < id; earlier++) for (const actor of actors) await claim(actor, earlier);
          const balances = await Promise.all(actors.map(async actor => ({ actor, balance: await collateral.read.balanceOf([actor.account.address]) })));
          const richest = balances.sort((a, b) => (a.balance < b.balance ? 1 : -1))[0];
          const amount = isCall ? 2n * SHARE : 500n * USD;
          await desk.write.deposit([richest.balance < amount ? richest.balance : amount], { account: richest.actor.account });
          await desk.write.startEpoch();
        }
        stepCount += 1;
        const started = isCall ? await callDesk.read.epoch([id]) : await putDesk.read.epoch([id]);
        const expiry = Number(started.expiry);
        const strike = started.strikeMicros;
        const capacity = isCall ? (started as Awaited<ReturnType<typeof callDesk.read.epoch>>).depositedShares : (started as Awaited<ReturnType<typeof putDesk.read.epoch>>).capacityShares;

        // Sales over the week, each at the Black–Scholes price of a fresh record, and deposits for the next epoch.
        const sales = 1 + rnd.below(5);
        for (let sale = 0; sale < sales; sale++) {
          await time.increase(Number(rnd.between(600n, BigInt(DAY))));
          if ((await time.latest()) + DAY + 120 > expiry) break;
          nav = walk(rnd, nav, 3);
          await publish(nav);
          const wallet = rnd.pick(actors);
          const sold = (isCall ? await callDesk.read.epoch([id]) : await putDesk.read.epoch([id])).soldShares;
          const size = rnd.between(1n, capacity - sold + (rnd.next() < 0.1 ? SHARE : 0n));
          stepCount += 1;
          const went = await attempt(async () => {
            const [, cost] = await desk.read.quote([size]);
            if (cost > await dollar.read.balanceOf([wallet.account.address])) throw Object.assign(new Error("short of dollars"), { details: "InsufficientBalance" });
            // A block later the premium can only be a little lower (less time left), never above the quote.
            await (isCall ? callDesk.write.buyCalls([size, cost], { account: wallet.account }) : putDesk.write.buyPuts([size, cost], { account: wallet.account }));
          }, ["CapacityExceeded", "PremiumTooSmall", "InvalidAmount", "InsufficientBalance", "SalesClosed"], refused);
          if (went) counts.sales += 1;
          if (rnd.next() < 0.4) {
            const depositor = rnd.pick(actors);
            const balance = await collateral.read.balanceOf([depositor.account.address]);
            const amount = rnd.between(1n, isCall ? 5n * SHARE : 500n * USD);
            if (amount <= balance) { await desk.write.deposit([amount], { account: depositor.account }); counts.deposits += 1; stepCount += 1; }
          }
        }
        await checkBooks(`epoch ${round}, live`);

        // Expiry. One epoch in seven gets no record for 14 days and is voided; the others settle on
        // the first record at or after expiry, whatever later records say.
        if (rnd.next() < 0.15) {
          await time.increaseTo(expiry + 14 * DAY - 10);
          await attempt(() => desk.write.voidEpoch([id]), ["TooEarlyToVoid"], refused);
          await time.increaseTo(expiry + 14 * DAY + 1);
          await desk.write.voidEpoch([id]);
          counts.voided += 1;
          // A void gives everything back exactly: every premium to its buyer, every deposit to its depositor.
          const final = isCall ? await callDesk.read.epoch([id]) : await putDesk.read.epoch([id]);
          const claims = await Promise.all(accounts.map(account => desk.read.claimable([id, account])));
          expect(claims.reduce((sum, [first]) => sum + first, 0n)).to.equal(isCall ? (final as Awaited<ReturnType<typeof callDesk.read.epoch>>).depositedShares : (final as Awaited<ReturnType<typeof putDesk.read.epoch>>).collateralMicros);
          expect(claims.reduce((sum, [, second]) => sum + second, 0n)).to.equal(final.premiumsMicros);
        } else {
          await time.increaseTo(expiry + Number(rnd.between(1n, 3_000n)));
          // From far out of the money to deep in it.
          const settlementNav = (strike * rnd.between(70n, 130n)) / 100n;
          const first = await publish(settlementNav);
          nav = settlementNav;
          if (rnd.next() < 0.6) {
            await time.increase(Number(rnd.between(300n, 2n * BigInt(DAY))));
            nav = walk(rnd, nav, 15);
            const later = await publish(nav);
            // The side a later record suits cannot have it (SR-01).
            const submitted = await attempt(() => desk.write.submitSettlement([id, later.navMicros, 0n, later.holdingsHash, BigInt(later.effectiveAt)], { account: rnd.pick(actors).account }), ["RecordNotFirst"], refused);
            expect(submitted, "a later record was accepted").to.equal(false);
            counts.laterRefused += 1;
          }
          await desk.write.submitSettlement([id, first.navMicros, 0n, first.holdingsHash, BigInt(first.effectiveAt)], { account: rnd.pick(actors).account });
          await time.increase(2 * HOUR);
          await desk.write.settle([id], { account: rnd.pick(actors).account });
          counts.settled += 1;
          const final = isCall ? await callDesk.read.epoch([id]) : await putDesk.read.epoch([id]);
          expect([final.settlementNavMicros, Number(final.settlementEffectiveAt)]).to.deep.equal([first.navMicros, first.effectiveAt]);
          const claims = await Promise.all(accounts.map(account => desk.read.claimable([id, account])));
          const claimedFirst = claims.reduce((sum, [value]) => sum + value, 0n);
          const claimedSecond = claims.reduce((sum, [, value]) => sum + value, 0n);
          if (isCall) {
            const epoch = final as Awaited<ReturnType<typeof callDesk.read.epoch>>;
            if (epoch.payoutShares > 0n) counts.inTheMoney += 1;
            // Buyers and depositors together claim no more MAG7 than was deposited, and no more
            // dollars than were paid in premiums; rounding leaves at most a micro per claim behind.
            expect(epoch.payoutShares <= epoch.soldShares && epoch.soldShares <= epoch.depositedShares).to.equal(true);
            expect(claimedFirst <= epoch.depositedShares && epoch.depositedShares - claimedFirst <= 2n * BigInt(accounts.length), `MAG7 claims ${claimedFirst} of ${epoch.depositedShares}`).to.equal(true);
            expect(claimedSecond <= epoch.premiumsMicros && epoch.premiumsMicros - claimedSecond <= BigInt(accounts.length), `premium claims ${claimedSecond} of ${epoch.premiumsMicros}`).to.equal(true);
          } else {
            const epoch = final as Awaited<ReturnType<typeof putDesk.read.epoch>>;
            if (epoch.payoutMicros > 0n) counts.inTheMoney += 1;
            // The puts never pay more than the collateral, and all claims together no more than the
            // collateral and the premiums.
            expect(epoch.payoutMicros <= epoch.collateralMicros && epoch.soldShares <= epoch.capacityShares).to.equal(true);
            const all = epoch.collateralMicros + epoch.premiumsMicros;
            expect(claimedFirst + claimedSecond <= all && all - claimedFirst - claimedSecond <= 3n * BigInt(accounts.length), `claims ${claimedFirst + claimedSecond} of ${all}`).to.equal(true);
          }
        }
        stepCount += 3;
        await checkBooks(`epoch ${round}, final`);
      }

      // Everyone leaves: every claim of every epoch, then the deposits still pending.
      for (let id = 1n; id <= BigInt(epochs); id++) for (const wallet of actors) await claim(wallet, id);
      const pending = await desk.read.pendingEpoch();
      for (const wallet of actors) {
        const deposited = await desk.read.depositOf([pending, wallet.account.address]);
        if (deposited > 0n) await desk.write.withdrawDeposit([deposited], { account: wallet.account });
      }
      const books = await checkBooks("the end");
      // Nothing is owed any more; what the desk still holds is rounding dust, a few micros per claim.
      expect([books.owedCollateral, books.owedDollars]).to.deep.equal([0n, 0n]);
      const dust = 3n * BigInt(counts.claims + epochs);
      expect(books.deskShares <= dust && books.deskDollars <= dust, `dust ${books.deskShares} MAG7, ${books.deskDollars} dUSD after ${counts.claims} claims`).to.equal(true);
      console.log(`      ${kind} desk: ${epochs} epochs, ${stepCount} steps ${JSON.stringify(counts)}, dust ${books.deskShares} MAG7 / ${books.deskDollars} dUSD, refused ${JSON.stringify(refused)}`);
      expect(counts.settled > 5 && counts.voided > 0 && counts.inTheMoney > 0 && counts.sales > 10).to.equal(true);
    });
  }

  it("index factory: every index starts within the documented rounding of 100.00000000 and follows its feeds exactly", async () => {
    const [creator] = await hre.viem.getWalletClients();
    const publicClient = await hre.viem.getPublicClient();
    const descriptions = Array.from({ length: 13 }, (_, index) => `Feed ${index}`);
    const feeds: Awaited<ReturnType<typeof deployAggregator>>[] = [];
    for (const description of descriptions) feeds.push(await deployAggregator(description));
    const factory = await hre.viem.deployContract("GrabitIndexFactory", [feeds.map(feed => feed.address), descriptions]);
    const rnd = lcg(0x1dec5);
    const runs = 120 * SCALE;
    const PHASE = 1n << 64n;
    let round = 1n;
    /** A price between $0.0002 and $500,000, evenly over the orders of magnitude, as an 8-decimal answer. */
    const price = () => BigInt(Math.floor(Math.exp(Math.log(2e4) + rnd.next() * (Math.log(5e13) - Math.log(2e4)))));
    const setAnswer = async (position: number, answer: bigint) => {
      round += 1n;
      await feeds[position].write.setRound([PHASE + round, answer, BigInt(await time.latest()), PHASE + round]);
    };
    let widestBelow = 0n;
    let widestAbove = 0n;
    for (let run = 0; run < runs; run++) {
      // One to ten distinct feeds, and positive weights that sum to 10,000.
      const count = 1 + rnd.below(10);
      const positions = Array.from({ length: 13 }, (_, index) => index).sort(() => rnd.next() - 0.5).slice(0, count);
      const cuts = Array.from({ length: count - 1 }, () => 1 + rnd.below(9_999)).sort((a, b) => a - b);
      const weights = [...cuts, 10_000].map((cut, index) => cut - (index === 0 ? 0 : cuts[index - 1]));
      if (weights.some(weight => weight <= 0)) { run -= 1; continue; }
      const answers = positions.map(() => price());
      for (const [index, position] of positions.entries()) await setAnswer(position, answers[index]);
      const name = `Index ${run}`;
      const nonce = await factory.read.creatorNonce([creator.account.address]);
      const hash = await factory.write.createIndex([name, "IDX", positions.map(position => feeds[position].address), weights]);
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      const [event] = parseEventLogs({ abi: factory.abi, logs: receipt.logs, eventName: "IndexCreated" });
      const { index, unitsWad, launchNav } = event.args;
      // The units are the documented arithmetic, and the launch NAV is their value at the answers.
      const expectedUnits = answers.map((answer, position) => (100_000_000n * BigInt(weights[position]) * WAD) / (10_000n * (answer / 100n)));
      expect([...unitsWad]).to.deep.equal(expectedUnits);
      const value = (units: readonly bigint[], at: bigint[]) => units.reduce((sum, unit, position) => sum + (unit * at[position]) / WAD, 0n);
      expect(launchNav).to.equal(value(expectedUnits, answers));
      // The documented bound: at most n units of 1e-8 below 100, and at most Σ ⌈launch × weight / priceMicros⌉ above.
      const above = answers.reduce((sum, answer, position) => sum + (10n ** 10n * BigInt(weights[position]) + 10_000n * (answer / 100n) - 1n) / (10_000n * (answer / 100n)), 0n);
      expect(launchNav >= 10n ** 10n - BigInt(count), `run ${run}: launch NAV ${launchNav} with ${count} constituents`).to.equal(true);
      expect(launchNav <= 10n ** 10n + above, `run ${run}: launch NAV ${launchNav}, bound +${above}`).to.equal(true);
      if (10n ** 10n - launchNav > widestBelow) widestBelow = 10n ** 10n - launchNav;
      if (launchNav - 10n ** 10n > widestAbove) widestAbove = launchNav - 10n ** 10n;
      // It is the address the factory computes for this creator, nonce and arguments, and it is listed.
      expect(getAddress(await factory.read.computeIndexAddress([creator.account.address, nonce, positions.map(position => feeds[position].address), [...unitsWad], name]))).to.equal(getAddress(index));
      expect(await factory.read.isIndex([index])).to.equal(true);
      // The feeds move: the index is Σ ⌊units × answer / 1e18⌋ at the new answers, to the last digit.
      const feedNav = await hre.viem.getContractAt("GrabitFeedNav", index);
      const moved = answers.map(answer => (answer * BigInt(50 + rnd.below(101))) / 100n + 1n);
      for (const [position, feed] of positions.entries()) await setAnswer(feed, moved[position]);
      const [navNow, , status] = await feedNav.read.navStatus();
      expect([navNow, status]).to.deep.equal([value(expectedUnits, moved), 0]);
    }
    expect(await factory.read.indexCount()).to.equal(BigInt(runs));
    console.log(`      index factory: ${runs} indexes; the widest launch NAV was ${widestBelow} below and ${widestAbove} above 100.00000000 (units of 1e-8)`);
  });
});
