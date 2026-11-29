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
});
