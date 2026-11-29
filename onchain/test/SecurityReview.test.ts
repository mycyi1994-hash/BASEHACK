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
});
