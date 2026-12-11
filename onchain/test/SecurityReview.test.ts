/**
 * The tests of docs/SECURITY_REVIEW.md, one group per finding (SR-xx). Each asserts the behaviour the
 * fix gives: it failed on the code as reviewed (commit 9633122) and passes now. The findings that were
 * accepted rather than fixed have a test that pins down what the contract does, so the write-up cannot
 * drift from the code.
 */
import { expect } from "chai";
import hre from "hardhat";
import { loadFixture, time } from "@nomicfoundation/hardhat-network-helpers";
import { encodeFunctionData, maxUint256, toFunctionSelector } from "viem";
import { productKey, toBytes32 } from "../../relayer/src/ids";

const MAG7 = productKey("mag7");
const USD = 1_000_000n;
const SHARE = 1_000_000n;
const WAD = 10n ** 18n;
const DAY = 86_400;
const HOUR = 3_600;
const NAV = 100n * USD;
const STRIKE_BPS = 200n;
const VOL = 300_000_000_000_000_000n;
const RATE = 40_000_000_000_000_000n;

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
  throw new Error(`expected ${name}, but the call went through`);
}

/** The registry, demo dollar and fund, with a first record at $100 and five funded wallets. */
async function deployBase() {
  const [admin, relayer, alice, bob, carol, dave, erin] = await hre.viem.getWalletClients();
  const registry = await hre.viem.deployContract("GrabitNavRegistry", [admin.account.address, relayer.account.address]);
  const dollar = await hre.viem.deployContract("GrabitDemoDollar", [admin.account.address]);
  const fund = await hre.viem.deployContract("GrabitBasketFund", ["Grabit MAG7 Basket", "MAG7", dollar.address, registry.address, MAG7, admin.account.address]);
  await dollar.write.setMinter([fund.address]);
  let holdings = 1;
  /** Publishes a NAV record effective at `at` (default: the next block), mined at `at` or later. */
  async function publish(nav: bigint, at?: number) {
    const now = await time.latest();
    const effectiveAt = at ?? now + 1;
    if (effectiveAt > now) await time.setNextBlockTimestamp(effectiveAt);
    const hash = toBytes32((holdings++).toString(16).padStart(64, "0"));
    await registry.write.publishNav([MAG7, nav, 0n, hash, BigInt(effectiveAt)], { account: relayer.account });
    return { navMicros: nav, holdingsHash: hash, effectiveAt };
  }
  await publish(NAV);
  for (const wallet of [alice, bob, carol, dave, erin]) {
    await dollar.write.claim({ account: wallet.account });
    await dollar.write.approve([fund.address, maxUint256], { account: wallet.account });
  }
  return { registry, dollar, fund, admin, relayer, alice, bob, carol, dave, erin, publish };
}

async function deployDesks() {
  const base = await deployBase();
  const { fund, dollar, alice, bob } = base;
  const callDesk = await hre.viem.deployContract("GrabitCallDesk", [fund.address, STRIKE_BPS, VOL, RATE]);
  const putDesk = await hre.viem.deployContract("GrabitPutDesk", [fund.address, STRIKE_BPS, VOL, RATE]);
  // Alice writes both epochs: 30 MAG7 for the calls, $3,000 for the puts.
  await fund.write.invest([3_000n * USD, 0n], { account: alice.account });
  await fund.write.approve([callDesk.address, 30n * SHARE], { account: alice.account });
  await callDesk.write.deposit([30n * SHARE], { account: alice.account });
  await dollar.write.approve([putDesk.address, 3_000n * USD], { account: alice.account });
  await putDesk.write.deposit([3_000n * USD], { account: alice.account });
  await base.publish(NAV);
  await callDesk.write.startEpoch();
  await putDesk.write.startEpoch();
  // Bob buys 10 calls and puts on 10 shares.
  for (const [desk, name] of [[callDesk, "buyCalls"], [putDesk, "buyPuts"]] as const) {
    const [, cost] = await desk.read.quote([10n * SHARE]);
    await dollar.write.approve([desk.address, cost + USD], { account: bob.account });
    if (name === "buyCalls") await callDesk.write.buyCalls([10n * SHARE, cost + USD], { account: bob.account });
    else await putDesk.write.buyPuts([10n * SHARE, cost + USD], { account: bob.account });
  }
  const expiry = Number((await callDesk.read.epoch([1n])).expiry);
  const putExpiry = Number((await putDesk.read.epoch([1n])).expiry);
  return { ...base, callDesk, putDesk, expiry: Math.max(expiry, putExpiry) };
}

async function deployLending() {
  const base = await deployBase();
  const { dollar, fund, admin } = base;
  const market = await hre.viem.deployContract("GrabitLendingMarket", [dollar.address, fund.address, admin.account.address]);
  await market.write.unpause({ account: admin.account });
  for (const wallet of [base.alice, base.bob, base.carol, base.dave, base.erin]) {
    await dollar.write.approve([market.address, maxUint256], { account: wallet.account });
    await fund.write.approve([market.address, maxUint256], { account: wallet.account });
  }
  return { ...base, market };
}

describe("Security review (docs/SECURITY_REVIEW.md)", () => {
  describe("SR-01 the desks settle only on the first record at or after expiry", () => {
    it("refuses a later record on the call desk, even when nobody is there to challenge it", async () => {
      const { callDesk, publish, expiry, bob, erin } = await loadFixture(deployDesks);
      await time.increaseTo(expiry + 30);
      // The first record after expiry leaves the calls out of the money (strike $102).
      const first = await publish(101n * USD);
      await time.increase(3 * DAY);
      // Days later MAG7 trades at $130. The buyer submits that record and waits out the two hours.
      const later = await publish(130n * USD);
      await reverts(callDesk.write.submitSettlement([1n, later.navMicros, 0n, later.holdingsHash, BigInt(later.effectiveAt)], { account: bob.account }), "RecordNotFirst");
      await reverts(callDesk.write.submitLatestSettlement([1n], { account: bob.account }), "RecordNotFirst");
      // The first record settles it, whoever submits it and whenever.
      await callDesk.write.submitSettlement([1n, first.navMicros, 0n, first.holdingsHash, BigInt(first.effectiveAt)], { account: erin.account });
      await time.increase(2 * HOUR);
      await callDesk.write.settle([1n]);
      const settled = await callDesk.read.epoch([1n]);
      expect([settled.settlementNavMicros, Number(settled.settlementEffectiveAt), settled.payoutShares]).to.deep.equal([101n * USD, first.effectiveAt, 0n]);
    });

    it("refuses a later record on the put desk", async () => {
      const { putDesk, publish, expiry, bob, erin } = await loadFixture(deployDesks);
      await time.increaseTo(expiry + 30);
      // The first record after expiry leaves the puts out of the money (strike $98).
      const first = await publish(99n * USD);
      await time.increase(3 * DAY);
      const later = await publish(70n * USD);
      await reverts(putDesk.write.submitSettlement([1n, later.navMicros, 0n, later.holdingsHash, BigInt(later.effectiveAt)], { account: bob.account }), "RecordNotFirst");
      await reverts(putDesk.write.submitLatestSettlement([1n], { account: bob.account }), "RecordNotFirst");
      await putDesk.write.submitSettlement([1n, first.navMicros, 0n, first.holdingsHash, BigInt(first.effectiveAt)], { account: erin.account });
      await time.increase(2 * HOUR);
      await putDesk.write.settle([1n]);
      const settled = await putDesk.read.epoch([1n]);
      expect([settled.settlementNavMicros, Number(settled.settlementEffectiveAt), settled.payoutMicros]).to.deep.equal([99n * USD, first.effectiveAt, 0n]);
    });

    it("refuses to be deployed on a registry that does not link its records", async () => {
      const { dollar, admin } = await loadFixture(deployBase);
      // A fund whose registry has no previousEffectiveAt (here the demo dollar stands in for one):
      // a desk on it could take deposits and sell options but never settle them.
      const fund = await hre.viem.deployContract("GrabitBasketFund", ["Grabit MAG7 Basket", "MAG7", dollar.address, dollar.address, MAG7, admin.account.address]);
      // Each desk is deployed by its own literal name: deployContract's overloads take one contract name, not a union.
      const deployments = { GrabitCallDesk: () => hre.viem.deployContract("GrabitCallDesk", [fund.address, STRIKE_BPS, VOL, RATE]), GrabitPutDesk: () => hre.viem.deployContract("GrabitPutDesk", [fund.address, STRIKE_BPS, VOL, RATE]) };
      for (const name of ["GrabitCallDesk", "GrabitPutDesk"] as const) {
        const outcome = await deployments[name]().then(() => "deployed", () => "refused");
        expect(outcome, name).to.equal("refused");
      }
    });

    it("links every record to the one before it in the registry", async () => {
      const { registry, relayer, publish } = await loadFixture(deployBase);
      const hashOf = async (record: { navMicros: bigint; holdingsHash: `0x${string}`; effectiveAt: number }) => {
        const { encodeAbiParameters, keccak256 } = await import("viem");
        return keccak256(encodeAbiParameters(
          [{ type: "bytes32" }, { type: "uint256" }, { type: "uint256" }, { type: "bytes32" }, { type: "uint64" }],
          [MAG7, record.navMicros, 0n, record.holdingsHash, BigInt(record.effectiveAt)],
        ));
      };
      const [, , , firstAt] = await registry.read.latestNav([MAG7]);
      const second = await publish(101n * USD);
      const third = await publish(102n * USD);
      expect(await registry.read.previousEffectiveAt([await hashOf(second)])).to.equal(firstAt);
      expect(await registry.read.previousEffectiveAt([await hashOf(third)])).to.equal(BigInt(second.effectiveAt));
      // Another product's records do not enter MAG7's chain.
      const other = productKey("other");
      const now = await time.latest();
      await registry.write.publishNav([other, 5n * USD, 0n, third.holdingsHash, BigInt(now)], { account: relayer.account });
      const fourth = await publish(103n * USD);
      expect(await registry.read.previousEffectiveAt([await hashOf(fourth)])).to.equal(BigInt(third.effectiveAt));
    });
  });

  describe("SR-02 the registry refuses a record dated ahead of the chain", () => {
    it("reverts FutureRecord, so one bad record cannot freeze a product for good", async () => {
      const { registry, fund, relayer, publish } = await loadFixture(deployBase);
      const now = await time.latest();
      const hash = toBytes32("ab".repeat(32));
      // As reviewed, this record was accepted: the fund then served its NAV as fresh for ten years,
      // and the registry refused every honest record after it (StalePublication), with no way back.
      await reverts(registry.write.publishNav([MAG7, 1n, 0n, hash, BigInt(now + 3_650 * DAY)], { account: relayer.account }), "FutureRecord");
      await reverts(registry.write.publishNav([MAG7, 1n, 0n, hash, 2n ** 64n - 1n], { account: relayer.account }), "FutureRecord");
      await reverts(registry.write.publishNav([MAG7, 1n, 0n, hash, BigInt((await time.latest()) + 120)], { account: relayer.account }), "FutureRecord");
      // A record up to a minute ahead (two chains' clocks) is still taken, as the v4 hooks allow.
      const next = (await time.latest()) + 1;
      await time.setNextBlockTimestamp(next);
      await registry.write.publishNav([MAG7, 101n * USD, 0n, hash, BigInt(next + 60)], { account: relayer.account });
      expect((await fund.read.currentNav())[0]).to.equal(101n * USD);
      // And the chain of records goes on.
      await time.increase(120);
      await publish(102n * USD);
      expect((await fund.read.currentNav())[0]).to.equal(102n * USD);
    });
  });

  describe("SR-03 the lenders' index grows no faster than the lending rate", () => {
    it("pays a one-micro supply interest on one micro, not on a loan funded by a donation", async () => {
      const { market, dollar, fund, alice, bob, carol, dave, publish } = await loadFixture(deployLending);
      // The attacker: alice lends $1, bob posts 90 MAG7, dave gives the market $4,500 it was never
      // lent, alice takes her dollar back but for one micro, and bob borrows the $4,500.
      await market.write.supply([1n * USD], { account: alice.account });
      await fund.write.invest([9_000n * USD, 0n], { account: bob.account });
      await market.write.supplyCollateral([90n * SHARE], { account: bob.account });
      await dollar.write.transfer([market.address, 4_500n * USD], { account: dave.account });
      await market.write.withdraw([999_999n], { account: alice.account });
      await market.write.borrow([4_500n * USD], { account: bob.account });
      expect(await market.read.totalSupplyPrincipal()).to.equal(1n);
      // A month on. As reviewed, the one micro of principal had collected the interest on $4,500:
      // the index stood at 166,659,096 (from 1), a $100 supply reverted InvalidAmount (anything under
      // $166.66 did) and a $300 supply was credited $166.66.
      await time.increase(30 * DAY);
      await publish(NAV);
      await market.write.supply([100n * USD], { account: carol.account });
      const credited = await market.read.supplyBalanceOf([carol.account.address]);
      expect(100n * USD - credited <= 2n, `credited ${credited}`).to.equal(true);
      // At most the 50% a year of full utilization, less the market's tenth: under 4% in 30 days.
      const index = await market.read.supplyIndex();
      expect(index > WAD && index < (104n * WAD) / 100n, `index ${index}`).to.equal(true);
      // The interest the dust supply did not earn is the market's: the books still balance.
      const assets = (await market.read.cash()) + (await market.read.totalBorrowed());
      expect(assets >= (await market.read.totalSupplied())).to.equal(true);
      expect((await market.read.reserves()) > 4_500n * USD).to.equal(true);
    });

    it("leaves lenders of a normal market the same interest, to the micro", async () => {
      const { market, fund, alice, bob, publish } = await loadFixture(deployLending);
      await market.write.supply([1_000n * USD], { account: alice.account });
      await fund.write.invest([4_000n * USD, 0n], { account: bob.account });
      await market.write.supplyCollateral([40n * SHARE], { account: bob.account });
      await market.write.borrow([500n * USD], { account: bob.account });
      const from = await time.latest();
      await time.increase(30 * DAY);
      await publish(NAV);
      await market.write.accrueInterest();
      const elapsed = BigInt((await time.latest()) - from);
      // Half lent: 2% + 10% × 0.5 = 7% a year on $500, nine tenths of it to the lenders.
      const interest = (500n * USD * 7n * elapsed) / (100n * 365n * 86_400n);
      const earned = (await market.read.supplyBalanceOf([alice.account.address])) - 1_000n * USD;
      const expected = (interest * 9n) / 10n;
      expect(earned >= expected - 2n && earned <= expected + 2n, `earned ${earned}, expected ${expected}`).to.equal(true);
    });
  });

  describe("SR-04 anyone can start an epoch on a dust deposit (accepted: nothing is lost)", () => {
    it("holds the desk for one epoch, while later deposits wait for the next and stay withdrawable", async () => {
      const { fund, dollar, alice, bob, publish } = await loadFixture(deployBase);
      const desk = await hre.viem.deployContract("GrabitCallDesk", [fund.address, STRIKE_BPS, VOL, RATE]);
      await fund.write.invest([1_000n * USD, 0n], { account: alice.account });
      await fund.write.invest([1_000n * USD, 0n], { account: bob.account });
      // One micro-share is enough to start epoch 1.
      await fund.write.approve([desk.address, 1n], { account: alice.account });
      await desk.write.deposit([1n], { account: alice.account });
      await publish(NAV);
      await desk.write.startEpoch({ account: alice.account });
      // Bob's deposit goes to epoch 2, which cannot start for a week; he can take it back at any time.
      await fund.write.approve([desk.address, 5n * SHARE], { account: bob.account });
      await desk.write.deposit([5n * SHARE], { account: bob.account });
      expect(await desk.read.depositOf([2n, bob.account.address])).to.equal(5n * SHARE);
      await reverts(desk.write.startEpoch(), "PreviousEpochOpen");
      const before = await fund.read.balanceOf([bob.account.address]);
      await desk.write.withdrawDeposit([5n * SHARE], { account: bob.account });
      expect((await fund.read.balanceOf([bob.account.address])) - before).to.equal(5n * SHARE);
      expect(await dollar.read.balanceOf([desk.address])).to.equal(0n);
    });
  });
  describe("SR-05 Slither's reentrancy findings on GrabitBasketVault.create are false positives", () => {
    const UNITS = [1_234_567n, 7_654_321n];
    /** A vault of a token that calls out in the middle of transferFrom, and a plain one. */
    async function deployVault() {
      const [, creator, holder] = await hre.viem.getWalletClients();
      const hooked = await hre.viem.deployContract("ReentrantToken", [creator.account.address, 10n ** 15n]);
      const plain = await hre.viem.deployContract("ReentrantToken", [creator.account.address, 10n ** 15n]);
      const vault = await hre.viem.deployContract("GrabitBasketVault", ["Test basket in kind", "TBK", [hooked.address, plain.address], UNITS]);
      for (const token of [hooked, plain]) {
        await token.write.transfer([holder.account.address, 10n ** 14n], { account: creator.account });
        // The hooked token itself holds some of each, to send where it likes during the call.
        await token.write.transfer([hooked.address, 10n ** 13n], { account: creator.account });
        for (const wallet of [creator, holder]) await token.write.approve([vault.address, maxUint256], { account: wallet.account });
      }
      // An earlier holder, whose backing must never fall.
      await vault.write.create([5n * SHARE, (await vault.read.amountsFor([5n * SHARE]))[1]], { account: holder.account });
      return { vault, hooked, plain, creator, holder };
    }

    it("refuses create and redeem from inside a token's transfer", async () => {
      const { vault, hooked, creator } = await loadFixture(deployVault);
      for (const name of ["create", "redeem"] as const) {
        const quote = (await vault.read.amountsFor([SHARE]))[1];
        const payload = name === "create"
          ? encodeFunctionData({ abi: vault.abi, functionName: "create", args: [SHARE, [...quote]] })
          : encodeFunctionData({ abi: vault.abi, functionName: "redeem", args: [1n] });
        await hooked.write.arm([vault.address, payload]);
        await vault.write.create([SHARE, [...quote]], { account: creator.account });
        expect(await hooked.read.lastCallSucceeded()).to.equal(false);
        expect(await hooked.read.lastCallResult()).to.equal(toFunctionSelector("Reentrancy()"));
      }
      expect(await vault.read.totalSupply()).to.equal(7n * SHARE);
    });

    it("gives no shares for less than their backing when balances move during the call", async () => {
      const { vault, hooked, plain, creator, holder } = await loadFixture(deployVault);
      const before = await vault.read.holdingsPerShare();
      const [owed, quote] = await vault.read.amountsFor([3n * SHARE]);
      const held = await Promise.all([hooked, plain].map(token => token.read.balanceOf([vault.address])));
      const paid = await Promise.all([hooked, plain].map(token => token.read.balanceOf([creator.account.address])));
      // In the middle of the first transfer the token sends the vault some of the second token:
      // the balance `create` read before the call is stale when the second token is checked.
      await hooked.write.arm([plain.address, encodeFunctionData({ abi: plain.abi, functionName: "transfer", args: [vault.address, 10n ** 12n] })]);
      await vault.write.create([3n * SHARE, [...quote]], { account: creator.account });
      expect(await hooked.read.lastCallSucceeded()).to.equal(true);
      // The creator still delivered everything the shares cost: the stale balance let nothing through.
      const after = await Promise.all([hooked, plain].map(token => token.read.balanceOf([creator.account.address])));
      [0, 1].forEach(index => expect(paid[index] - after[index]).to.equal(quote[index]));
      const now = await Promise.all([hooked, plain].map(token => token.read.balanceOf([vault.address])));
      [0, 1].forEach(index => expect(now[index] - held[index] >= owed[index]).to.equal(true));
      // And every share, the earlier holder's included, is backed by at least what it was.
      const perShare = await vault.read.holdingsPerShare();
      [0, 1].forEach(index => expect(perShare[index] >= before[index], `token ${index}`).to.equal(true));
      const redeemed = (await vault.read.amountsFor([5n * SHARE]))[2];
      [0, 1].forEach(index => expect(redeemed[index] + 8n >= UNITS[index] * 5n).to.equal(true));
      await vault.write.redeem([5n * SHARE], { account: holder.account });
    });
  });
});
