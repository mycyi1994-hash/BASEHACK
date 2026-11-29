import { expect } from "chai";
import hre from "hardhat";
import { reset, time } from "@nomicfoundation/hardhat-network-helpers";
import { getAddress, maxUint256, parseAbi, parseEventLogs, toFunctionSelector, zeroAddress, type Address, type Hash, type Hex } from "viem";
import { productKey, toBytes32 } from "../../relayer/src/ids";
import {
  CLOSED_MARKET_RULE, CLOSED_MAX_FEE_PIPS, CLOSED_MAX_NAV_AGE_SECONDS, CLOSED_MIN_FEE_PIPS, OPEN_MIN_FEE_PIPS, closedMarketFeePips, openMarketFeePips, poolSwapFee,
} from "../../lib/stocks/closed-market";
import { readV4Pool, readV4Quote, v4ErrorMessage, type V4Deployment } from "../../lib/stocks/v4-liquidity";
import { rangeErrorMessage, readRangePool, type RangeDeployment } from "../../lib/stocks/range-liquidity";
import { CREATE2_PROXY, CREATE2_PROXY_CODE, DYNAMIC_FEE_FLAG, deployRangeLiquidity, deployRwaLiquidity, navSqrtPriceX96, poolIdOf, poolStateSlot, readLiquidity, readSlot0, type PoolKey } from "../scripts/_v4";
import { nextTradingWeeks, nextWeekdayHoliday, nyIso } from "../scripts/_calendar";

// The closed-market rule of both Uniswap v4 hooks with a GrabitSessionGuard: while the guard says the
// US session is closed, a swap away from the last NAV pays 1% rising to 5% over 24 hours, a swap back
// toward it pays 0.30% and may not pass it, liquidity stays open, and the first record after the open
// re-centres the pool. The guard computes the session from block.timestamp, so these tests travel to
// chosen New York moments of the next whole trading week and the next weekday NYSE holiday after the
// chain's time (scripts/_calendar.ts), and check the app's mirror (lib/stocks/closed-market.ts)
// against what the hooks charge.

const MAG7 = productKey("mag7");
const HOLDINGS = toBytes32("3858e1a2b4c6d8e0f1a3b5c7d9e1f2a4b6c8d0e2f4a6b8c0d2e4f6a8b0c296fb");
const USD = 1_000_000n;
const SHARE = 1_000_000n;
const NAV = 100n * USD;
const ANY_TICK = [-887_272, 887_272] as const;
const SPOT = 0;
const seconds = (iso: string) => BigInt(Math.floor(Date.parse(iso) / 1000));
const selector = (signature: string) => toFunctionSelector(signature).slice(2);
const POOL_MANAGER_EVENTS = parseAbi([
  "event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)",
]);
/** GrabitSessionGuard.SessionState. */
const OPEN = 0, WEEKEND = 1, HOLIDAY = 2, BEFORE_OPEN = 3, AFTER_CLOSE = 4;
const appRpc = (method: string, params: unknown[]) => method === "eth_chainId" ? Promise.resolve("0x14a34") : hre.network.provider.request({ method, params });

/** New York moments of the next whole trading week after the chain's time, and of the next weekday holiday. */
type Moments = Record<
  "mondayMorning" | "mondayLastRecord" | "mondayEvening" | "tuesdayNight" | "tuesdayOpen" | "wednesdayLastRecord" | "fridayLastRecord" | "saturday" | "sundayEvening" | "nextMondayOpen" | "holidayEveRecord" | "holiday",
  string
>;
let AT: Moments;
function momentsAfter(now: number): Moments {
  const week = nextTradingWeeks(now + 3_600);
  const holiday = nextWeekdayHoliday(now + 3_600);
  return {
    mondayMorning: week.iso(0, "10:00"), // open
    mondayLastRecord: week.iso(0, "19:58"), // open
    mondayEvening: week.iso(0, "20:30"), // after the close
    tuesdayNight: week.iso(1, "03:00"), // before the open
    tuesdayOpen: week.iso(1, "04:00"), // open
    wednesdayLastRecord: week.iso(2, "19:50"),
    fridayLastRecord: week.iso(4, "19:50"), // ten minutes before the weekend
    saturday: week.iso(5, "10:00"),
    sundayEvening: week.iso(6, "19:50"),
    nextMondayOpen: week.iso(7, "04:00"),
    holidayEveRecord: nyIso(holiday.eve, "19:55"), // the trading day before the holiday
    holiday: nyIso(holiday.date, "10:00"), // an NYSE full-day holiday on a weekday
  };
}

function revertText(error: unknown): string {
  const parts: string[] = [];
  let current = error as Record<string, unknown> | undefined;
  for (let depth = 0; current && depth < 10; depth++) {
    for (const key of ["details", "raw", "signature", "reason"]) if (typeof current[key] === "string") parts.push(current[key] as string);
    const data = current.data as Record<string, unknown> | string | undefined;
    if (typeof data === "string") parts.push(data);
    else if (data && typeof data.errorName === "string") parts.push(data.errorName);
    current = current.cause as Record<string, unknown> | undefined;
  }
  return parts.join(" ");
}

async function expectRevert(promise: Promise<unknown>, error: string) {
  try {
    await promise;
  } catch (caught) {
    const text = revertText(caught);
    const name = error.replace(/\(.*$/, "");
    const signature = error.includes("(") ? error : `${error}()`;
    if (new RegExp(`\\b${name}\\b`).test(text) || text.toLowerCase().includes(selector(signature))) return caught;
    throw new Error(`expected ${error}, got: ${text.slice(0, 400) || String(caught).slice(0, 400)}`);
  }
  throw new Error(`expected ${error}, but the call succeeded`);
}

/**
 * At `at`: the registry, fund and NAV feed with a $100 record, a GrabitSessionGuard around the feed
 * (or none), and both hooks on one PoolManager with it, the v4 pool seeded with $4,000 and the range
 * pool with a Spot position. With `twin`, a second v4 pool without a guard beside it, for gas.
 */
async function deploy(at: string, options: { guard?: boolean; twin?: boolean } = {}) {
  const useGuard = options.guard ?? true;
  // Half an hour before `at`, so a record can be dated `at` once everything is deployed.
  await time.increaseTo(seconds(at) - 1_800n);
  const [admin, relayer, lp, trader, other] = await hre.viem.getWalletClients();
  const publicClient = await hre.viem.getPublicClient();
  const registry = await hre.viem.deployContract("GrabitNavRegistry", [admin.account.address, relayer.account.address]);
  const dollar = await hre.viem.deployContract("GrabitDemoDollar", [admin.account.address]);
  const fund = await hre.viem.deployContract("GrabitBasketFund", ["Grabit MAG7 Basket", "MAG7", dollar.address, registry.address, MAG7, admin.account.address]);
  await dollar.write.setMinter([fund.address], { account: admin.account });
  const feed = await hre.viem.deployContract("GrabitNavFeed", [registry.address, MAG7, "MAG7 / USD"]);
  /** A NAV record dated `when` (its block's time), or the next second. */
  async function publish(nav: bigint, when?: string) {
    const stamp = when ? seconds(when) : BigInt(await time.latest()) + 1n;
    await time.setNextBlockTimestamp(stamp);
    await registry.write.publishNav([MAG7, nav, 0n, HOLDINGS, stamp], { account: relayer.account });
    return stamp;
  }
  await publish(NAV);
  const guard = await hre.viem.deployContract("GrabitSessionGuard", [feed.address, 0]);
  const guardAddress = useGuard ? guard.address : zeroAddress;

  await hre.network.provider.request({ method: "hardhat_setCode", params: [CREATE2_PROXY, CREATE2_PROXY_CODE] });
  const read = async (name: string) => { const artifact = await hre.artifacts.readArtifact(name); return { abi: artifact.abi, bytecode: artifact.bytecode as Hex }; };
  const base = await deployRwaLiquidity({
    wallet: admin, publicClient, hookArtifact: await read("GrabitRwaLiquidityHook"), routerArtifact: await read("GrabitV4Router"),
    asset: fund.address, dollar: dollar.address, feed: feed.address, name: "Grabit MAG7-dUSD v4 LP", symbol: "MAG7-V4LP", sessionGuard: guardAddress,
  });
  const ranged = await deployRangeLiquidity({
    wallet: admin, publicClient, hookArtifact: await read("GrabitRangeLiquidityHook"), arbitrageArtifact: await read("GrabitRangeArbitrage"),
    poolManager: base.poolManager.address, asset: fund.address, dollar: dollar.address, feed: feed.address, sessionGuard: guardAddress,
  });
  const twinBase = options.twin ? await deployRwaLiquidity({
    wallet: admin, publicClient, hookArtifact: await read("GrabitRwaLiquidityHook"), routerArtifact: await read("GrabitV4Router"), poolManager: base.poolManager.address,
    asset: fund.address, dollar: dollar.address, feed: feed.address, name: "Grabit MAG7-dUSD v4 LP", symbol: "MAG7-V4LP",
  }) : null;
  const hook = await hre.viem.getContractAt("GrabitRwaLiquidityHook", base.hook.address);
  const rangeHook = await hre.viem.getContractAt("GrabitRangeLiquidityHook", ranged.hook.address);
  const twin = twinBase ? await hre.viem.getContractAt("GrabitRwaLiquidityHook", twinBase.hook.address) : null;
  const router = await hre.viem.getContractAt("GrabitV4Router", base.router.address);
  const assetIsCurrency0 = BigInt(fund.address) < BigInt(dollar.address);
  const keyOf = (hooks: Address): PoolKey => ({
    currency0: getAddress(assetIsCurrency0 ? fund.address : dollar.address), currency1: getAddress(assetIsCurrency0 ? dollar.address : fund.address),
    fee: DYNAMIC_FEE_FLAG, tickSpacing: 10, hooks: getAddress(hooks),
  });
  const key = keyOf(hook.address), rangeKey = keyOf(rangeHook.address), twinKey = twin ? keyOf(twin.address) : null;
  const managerAddress = base.poolManager.address;
  // Buying MAG7 sells dUSD into the pool: currency1 → currency0 when MAG7 is currency0.
  const buyMag7 = !assetIsCurrency0;
  const pair = (mag7: bigint, dollars: bigint): [bigint, bigint] => (assetIsCurrency0 ? [mag7, dollars] : [dollars, mag7]);
  const deadline = async () => BigInt(await time.latest()) + 30n * 86_400n;

  // Demo dollars, MAG7 from the fund while its NAV is fresh, and approvals for every pool.
  const spenders = [hook.address, rangeHook.address, router.address, ...(twin ? [twin.address] : [])];
  for (const wallet of [lp, trader, other]) {
    await dollar.write.claim({ account: wallet.account });
    await dollar.write.approve([fund.address, maxUint256], { account: wallet.account });
    for (const spender of spenders) {
      await dollar.write.approve([spender, maxUint256], { account: wallet.account });
      await fund.write.approve([spender, maxUint256], { account: wallet.account });
    }
    await fund.write.invest([5_000n * USD, 0n], { account: wallet.account });
  }
  // The v4 pool's first deposit ($4,000 at the NAV) and a Spot position of 20 bins in the range pool.
  await hook.write.deposit([...pair(20n * SHARE, 2_000n * USD), await deadline()], { account: lp.account });
  if (twin) await twin.write.deposit([...pair(20n * SHARE, 2_000n * USD), await deadline()], { account: lp.account });
  await rangeHook.write.open([SPOT, 50, 10, 10, ...pair(5n * SHARE, 500n * USD), ...ANY_TICK, await deadline()], { account: lp.account });

  const v4Deployment: V4Deployment = {
    poolManager: managerAddress.toLowerCase(), hook: hook.address.toLowerCase(), router: router.address.toLowerCase(),
    asset: fund.address.toLowerCase(), dollar: dollar.address.toLowerCase(), assetIsCurrency0, poolId: poolIdOf(key).toLowerCase(), stateSlot: poolStateSlot(poolIdOf(key)),
  };
  const rangeDeployment: RangeDeployment = {
    ...v4Deployment, hook: rangeHook.address.toLowerCase(), poolId: poolIdOf(rangeKey).toLowerCase(), stateSlot: poolStateSlot(poolIdOf(rangeKey)), arbitrage: ranged.arbitrage.address.toLowerCase(),
  };

  /** A swap of exactly `amount` in (dUSD to buy, MAG7 to sell) at `when` (the next second by default). */
  async function swap(poolKey: PoolKey, side: "buy" | "sell", amount: bigint, when?: bigint, wallet = trader) {
    if (when !== undefined) await time.setNextBlockTimestamp(when);
    return router.write.swapExactInput([poolKey, side === "buy" ? buyMag7 : !buyMag7, amount, 0n, await deadline()], { account: wallet.account });
  }
  /** The fee the pool manager charged in a swap and the block's time. */
  async function charged(hash: Hash, poolKey: PoolKey) {
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    const swaps = parseEventLogs({ abi: POOL_MANAGER_EVENTS, logs: receipt.logs }).filter(event => event.args.id === poolIdOf(poolKey) && event.args.fee > 0);
    const block = await publicClient.getBlock({ blockNumber: receipt.blockNumber });
    return { fee: Number(swaps.at(-1)!.args.fee), at: Number(block.timestamp), gas: receipt.gasUsed, block: receipt.blockNumber, logs: receipt.logs };
  }
  const slot0Of = (poolKey: PoolKey, blockNumber?: bigint) => readSlot0(publicClient, managerAddress, poolIdOf(poolKey), blockNumber);
  /**
   * What the app's poolSwapFee says a swap mined at `when` pays, from the state of the block before
   * it, as the hook's beforeSwap sees it.
   */
  async function appFee(poolKey: PoolKey, side: "buy" | "sell", when: number, blockNumber: bigint, v4 = true) {
    const before = blockNumber - 1n;
    const pegged = v4 ? Number(await (poolKey.hooks === getAddress(hook.address) ? hook : twin!).read.peggedAt({ blockNumber: before })) : undefined;
    const [, answer, , updatedAt] = await feed.read.latestRoundData({ blockNumber: before });
    const marketOpen = !useGuard || (await guard.read.sessionStatusAt([BigInt(when)]))[0] === OPEN;
    return poolSwapFee({
      marketOpen, now: when, navUpdatedAt: Number(updatedAt), peggedAt: pegged,
      poolSqrtPriceX96: (await slot0Of(poolKey, before)).sqrtPriceX96, navSqrtPriceX96: navSqrtPriceX96(answer, 8, 6, 6, assetIsCurrency0),
      zeroForOne: side === "buy" ? buyMag7 : !buyMag7,
    });
  }
  /** Swaps at `when`, and checks that the fee charged is the app's and the hook's own swapFee view at the block before. */
  async function swapChecked(poolKey: PoolKey, side: "buy" | "sell", amount: bigint, when?: bigint) {
    const hash = await swap(poolKey, side, amount, when);
    const result = await charged(hash, poolKey);
    const app = await appFee(poolKey, side, result.at, result.block, poolKey.hooks !== getAddress(rangeHook.address));
    expect(app.ok && app.feePips, `app fee at ${new Date(result.at * 1000).toISOString()}`).to.equal(result.fee);
    return { ...result, app };
  }
  return {
    admin, relayer, lp, trader, other, publicClient, registry, dollar, fund, feed, guard, hook, rangeHook, twin, router,
    key, rangeKey, twinKey, buyMag7, pair, deadline, publish, swap, charged, swapChecked, slot0Of, v4Deployment, rangeDeployment, useGuard, assetIsCurrency0,
  };
}

describe("Closed-market pools (GrabitSessionGuard in both v4 hooks)", () => {
  // Start from today on a fresh chain, as GrabitSessionGuard's tests do, so these can travel to the
  // next trading week and holiday after it; every test returns the chain to where it began.
  before(async () => {
    await reset();
    AT = momentsAfter(Number(await time.latest()));
  });
  let snapshot: string;
  beforeEach(async () => { snapshot = await hre.network.provider.request({ method: "evm_snapshot", params: [] }) as string; });
  afterEach(async () => { await hre.network.provider.request({ method: "evm_revert", params: [snapshot] }); });

  it("states the rule the hooks carry, with the same constants", async () => {
    const { hook, rangeHook, guard } = await deploy(AT.mondayMorning);
    for (const pool of [hook, rangeHook]) {
      expect(getAddress(await pool.read.sessionGuard())).to.equal(getAddress(guard.address));
      expect([await pool.read.CLOSED_MIN_FEE(), await pool.read.CLOSED_MAX_FEE(), await pool.read.CLOSED_FEE_RAMP(), await pool.read.MAX_CLOSED_NAV_AGE()])
        .to.deep.equal([CLOSED_MIN_FEE_PIPS, CLOSED_MAX_FEE_PIPS, 86_400n, BigInt(CLOSED_MAX_NAV_AGE_SECONDS)]);
      expect(await pool.read.MIN_FEE()).to.equal(OPEN_MIN_FEE_PIPS);
    }
    expect(CLOSED_MARKET_RULE).to.have.length(2);
    expect(CLOSED_MARKET_RULE.join(" ")).to.match(/1%, rising to 5% over 24 hours/);
    // The fee schedule, in figures.
    expect([closedMarketFeePips(0), closedMarketFeePips(3_600), closedMarketFeePips(43_200), closedMarketFeePips(86_400), closedMarketFeePips(200_000)]).to.deep.equal([10_000, 11_666, 30_000, 50_000, 50_000]);
    expect([openMarketFeePips(0), openMarketFeePips(1_800), openMarketFeePips(3_600)]).to.deep.equal([3_000, 6_500, 10_000]);
  });

  it("refuses a session guard that is not a contract", async () => {
    await time.increaseTo(seconds(AT.mondayMorning));
    const [admin] = await hre.viem.getWalletClients();
    const publicClient = await hre.viem.getPublicClient();
    await hre.network.provider.request({ method: "hardhat_setCode", params: [CREATE2_PROXY, CREATE2_PROXY_CODE] });
    const registry = await hre.viem.deployContract("GrabitNavRegistry", [admin.account.address, admin.account.address]);
    const feed = await hre.viem.deployContract("GrabitNavFeed", [registry.address, MAG7, "MAG7 / USD"]);
    await registry.write.publishNav([MAG7, NAV, 0n, HOLDINGS, BigInt(await time.latest())]);
    const dollar = await hre.viem.deployContract("GrabitDemoDollar", [admin.account.address]);
    const fund = await hre.viem.deployContract("GrabitBasketFund", ["Grabit MAG7 Basket", "MAG7", dollar.address, registry.address, MAG7, admin.account.address]);
    const artifact = await hre.artifacts.readArtifact("GrabitRwaLiquidityHook");
    const router = await hre.artifacts.readArtifact("GrabitV4Router");
    // An account with no code, and a contract that is not a guard (the feed has no isSessionOpen()).
    const attempt = (sessionGuard: Address) => deployRwaLiquidity({
      wallet: admin, publicClient, hookArtifact: { abi: artifact.abi, bytecode: artifact.bytecode as Hex }, routerArtifact: { abi: router.abi, bytecode: router.bytecode as Hex },
      asset: fund.address, dollar: dollar.address, feed: feed.address, name: "Grabit MAG7-dUSD v4 LP", symbol: "MAG7-V4LP", sessionGuard,
    });
    // The CREATE2 proxy does not pass the reason on; the hook's own InvalidAddress or the failed call is behind it.
    for (const sessionGuard of [admin.account.address, feed.address]) expect(await attempt(sessionGuard).then(() => "deployed", () => "refused")).to.equal("refused");
    // The same deployment with no guard goes through.
    expect(await attempt(zeroAddress).then(() => "deployed", () => "refused")).to.equal("deployed");
  });

  it("keeps every rule as it was without a guard, even on a Saturday", async () => {
    const { hook, rangeHook, key, rangeKey, publish, swapChecked, swap, feed } = await deploy(AT.fridayLastRecord, { guard: false });
    for (const pool of [hook, rangeHook]) expect(await pool.read.sessionGuard()).to.equal(zeroAddress);
    // A record on a Saturday (the relayer never sends one, but nothing here knows the day).
    const at = await publish(NAV, AT.saturday);
    for (const [poolKey, side] of [[key, "buy"], [key, "sell"], [rangeKey, "buy"], [rangeKey, "sell"]] as const) {
      const { fee, at: mined } = await swapChecked(poolKey, side, side === "buy" ? 10n * USD : SHARE / 10n);
      expect(fee).to.equal(openMarketFeePips(mined - Number(at)), "the NAV's age alone sets the fee");
    }
    // Both directions pay the same and an hour-old record stops swaps, whatever the day.
    expect(await hook.read.swapFee([true])).to.equal(await hook.read.swapFee([false]));
    await time.increaseTo(at + 3_601n);
    await expectRevert(swap(key, "buy", USD), "NavTooOld(uint256)");
    await expectRevert(swap(rangeKey, "buy", USD), "NavTooOld(uint256)");
    await expectRevert(hook.read.currentFee(), "NavTooOld(uint256)");
    expect((await feed.read.latestRoundData())[3]).to.equal(at);
  });

  it("on a Saturday: charges the closed-market fee away from the NAV, 0.30% back toward it, and refuses a trade past it (v4 pool held at the NAV)", async () => {
    const { hook, guard, key, publish, swapChecked, swap, slot0Of, lp, other, pair, deadline, assetIsCurrency0 } = await deploy(AT.fridayLastRecord);
    const record = await publish(NAV, AT.fridayLastRecord);
    // Friday 19:51: open, the normal fee.
    expect((await swapChecked(key, "buy", 10n * USD, record + 60n)).fee).to.equal(openMarketFeePips(60));

    // Saturday 10:00: the guard says weekend; the record is 14 h 10 min old, which the open rule would refuse.
    const saturday = seconds(AT.saturday);
    expect((await guard.read.sessionStatusAt([saturday]))[0]).to.equal(WEEKEND);
    const away = await swapChecked(key, "buy", 100n * USD, saturday);
    const age = away.at - Number(record);
    expect(away.app.ok && away.app.closed && !away.app.towardNav).to.equal(true);
    expect(away.fee).to.equal(closedMarketFeePips(age));
    expect(away.fee).to.equal(10_000 + Math.floor(40_000 * 51_000 / 86_400)); // 3.36% at 14 h 10 min
    // Further away still pays it; back toward the NAV pays 0.30%.
    expect((await swapChecked(key, "buy", 50n * USD)).fee).to.equal(closedMarketFeePips(age + 1));
    const toward = await swapChecked(key, "sell", SHARE / 2n);
    expect(toward.fee).to.equal(OPEN_MIN_FEE_PIPS);
    expect(toward.app.ok && toward.app.towardNav).to.equal(true);
    // The price is off the NAV now, so the two directions differ, and currentFee reports the dearer one.
    expect((await slot0Of(key)).sqrtPriceX96 === navSqrtPriceX96(NAV * 100n, 8, 6, 6, assetIsCurrency0)).to.equal(false);
    // A sale back past the NAV cannot pay the toward fee: the hook refuses it, in the quote too, and the app says why.
    const crossed = await expectRevert(swap(key, "sell", 5n * SHARE), "CrossedNav");
    expect(v4ErrorMessage(crossed)).to.match(/cannot go past it/);

    // Liquidity stays open: a later deposit waits for the next record, and a withdrawal pays at once.
    await hook.write.deposit([...pair(SHARE, 100n * USD), await deadline()], { account: other.account });
    expect((await hook.read.pendingOf([other.account.address]))[2]).to.equal(await hook.read.epoch());
    await hook.write.cancelDeposit({ account: other.account });
    const lpShares = await hook.read.balanceOf([lp.account.address]);
    await hook.write.withdraw([lpShares / 10n, 0n, 0n, await deadline()], { account: lp.account });

    // A day after the record the fee stops rising, at 5%.
    const sunday = record + 86_400n + 3_600n;
    expect((await swapChecked(key, "buy", 10n * USD, sunday)).fee).to.equal(CLOSED_MAX_FEE_PIPS);
    expect(await hook.read.currentFee()).to.equal(CLOSED_MAX_FEE_PIPS);
  });

  it("on a weekday NYSE holiday, applies the same rule to both pools", async () => {
    // The holiday eve's last record (19:55 New York), then the holiday at 10:00.
    const ctx = await deploy(AT.holidayEveRecord);
    const record = await ctx.publish(NAV, AT.holidayEveRecord);
    const holiday = seconds(AT.holiday);
    expect((await ctx.guard.read.sessionStatusAt([holiday]))[0]).to.equal(HOLIDAY);
    for (const poolKey of [ctx.key, ctx.rangeKey]) {
      const away = await ctx.swapChecked(poolKey, "sell", SHARE, poolKey === ctx.key ? holiday : holiday + 10n);
      expect(away.fee).to.equal(closedMarketFeePips(away.at - Number(record)));
      expect(away.fee > 33_000 && away.fee < 34_000, `about 3.35% after 14 hours: ${away.fee}`).to.equal(true);
      expect((await ctx.swapChecked(poolKey, "buy", 10n * USD)).fee).to.equal(OPEN_MIN_FEE_PIPS);
    }
  });

  it("outside a weekday's hours: after 20:00 and before 04:00 New York, then re-centres on the first record after the open", async () => {
    const { hook, guard, key, rangeKey, publish, swapChecked, swap, slot0Of, assetIsCurrency0 } = await deploy(AT.mondayMorning);
    const record = await publish(NAV, AT.mondayLastRecord);
    const evening = seconds(AT.mondayEvening);
    expect((await guard.read.sessionStatusAt([evening]))[0]).to.equal(AFTER_CLOSE);
    // 32 minutes after the record: 1.09% away from the NAV, where the open rule would charge 0.67%.
    const away = await swapChecked(key, "buy", 200n * USD, evening);
    expect(away.fee).to.equal(closedMarketFeePips(1_920)).and.to.equal(10_888);
    expect(openMarketFeePips(1_920)).to.equal(6_733);
    const night = seconds(AT.tuesdayNight);
    expect((await guard.read.sessionStatusAt([night]))[0]).to.equal(BEFORE_OPEN);
    expect((await swapChecked(rangeKey, "sell", SHARE, night)).fee).to.equal(closedMarketFeePips(Number(night - record)));
    expect(Number(await hook.read.peggedAt())).to.equal(Number(record));

    // 04:00: the session is open, and the evening's record is eight hours old, so swaps wait for a new one.
    const open = seconds(AT.tuesdayOpen);
    await time.increaseTo(open);
    expect((await guard.read.sessionStatusAt([open]))[0]).to.equal(OPEN);
    await expectRevert(swap(key, "buy", USD), "NavTooOld(uint256)");
    await expectRevert(swap(rangeKey, "buy", USD), "NavTooOld(uint256)");
    // The first record of the day, after a gap: the v4 pool moves its empty liquidity to it at the next swap.
    const morning = await publish(103n * USD);
    const newNav = navSqrtPriceX96(103n * USD * 100n, 8, 6, 6, assetIsCurrency0);
    expect((await slot0Of(key)).sqrtPriceX96 === newNav).to.equal(false);
    const first = await swapChecked(key, "sell", SHARE / 10n);
    expect(first.fee).to.equal(openMarketFeePips(first.at - Number(morning)));
    const repegs = parseEventLogs({ abi: hook.abi, logs: first.logs, eventName: "Repegged" });
    expect(repegs.map(event => [Number(event.args.navUpdatedAt), event.args.sqrtPriceX96])).to.deep.equal([[Number(morning), newNav]]);
    expect(Number(await hook.read.peggedAt())).to.equal(Number(morning));
    // The range pool trades on the new record at the normal fee too.
    const next = await swapChecked(rangeKey, "buy", 10n * USD);
    expect(next.fee).to.equal(openMarketFeePips(next.at - Number(morning)));
  });

  it("range pool: positions open and close on a Saturday, and a record older than four days stops swaps", async () => {
    const { rangeHook, rangeKey, publish, swapChecked, swap, lp, pair, deadline } = await deploy(AT.mondayMorning);
    // A record from Wednesday evening, then nothing (as if the publisher had stopped).
    const record = await publish(NAV, AT.wednesdayLastRecord);
    await time.increaseTo(seconds(AT.saturday));
    const hash = await rangeHook.write.open([SPOT, 50, 3, 3, ...pair(SHARE, 100n * USD), ...ANY_TICK, await deadline()], { account: lp.account });
    const publicClient = await hre.viem.getPublicClient();
    const opened = parseEventLogs({ abi: rangeHook.abi, logs: (await publicClient.waitForTransactionReceipt({ hash })).logs, eventName: "PositionOpened" })[0];
    expect((await swapChecked(rangeKey, "buy", 50n * USD)).fee).to.equal(CLOSED_MAX_FEE_PIPS, "over a day after the record");
    await rangeHook.write.close([opened.args.id, 0n, 0n, await deadline()], { account: lp.account });
    // Sunday 19:50 is exactly four days after Wednesday 19:50; a second later the record is too old.
    const limit = record + BigInt(CLOSED_MAX_NAV_AGE_SECONDS);
    expect(limit).to.equal(seconds(AT.sundayEvening));
    expect((await swapChecked(rangeKey, "sell", SHARE / 10n, limit)).fee).to.equal(OPEN_MIN_FEE_PIPS);
    await time.setNextBlockTimestamp(limit + 1n);
    await expectRevert(swap(rangeKey, "buy", USD), "NavTooOld(uint256)");
    await expectRevert(rangeHook.read.currentFee(), "NavTooOld(uint256)");
    // Closing still works with no usable NAV.
    const [first] = await rangeHook.read.positionsOf([lp.account.address]);
    await rangeHook.write.close([first, 0n, 0n, await deadline()], { account: lp.account });
  });

  it("range pool: refuses a trade back past the NAV while closed, and the app explains it", async () => {
    const { rangeKey, publish, swapChecked, swap } = await deploy(AT.fridayLastRecord);
    await publish(NAV, AT.fridayLastRecord);
    await swapChecked(rangeKey, "sell", 2n * SHARE, seconds(AT.saturday));
    expect((await swapChecked(rangeKey, "buy", 20n * USD)).fee).to.equal(OPEN_MIN_FEE_PIPS);
    const crossed = await expectRevert(swap(rangeKey, "buy", 300n * USD), "CrossedNav");
    expect(rangeErrorMessage(crossed)).to.match(/cannot go past it/);
  });

  it("the app reads each pool's session and fees, and quotes the closed-market fee per direction", async () => {
    const { key, publish, swapChecked, v4Deployment, rangeDeployment, guard, trader } = await deploy(AT.fridayLastRecord);
    const record = await publish(NAV, AT.fridayLastRecord);
    // Open: both sides pay the fee for the record's age.
    let { pool } = await readV4Pool(v4Deployment, null, { rpc: appRpc });
    expect(pool.session).to.deep.include({ guard: guard.address.toLowerCase(), open: true, state: "open" });
    expect(pool.sideFees.buy).to.equal(pool.sideFees.sell);
    // Saturday, after a purchase moved the price above the NAV: buying pays the closed-market fee, selling 0.30%.
    await swapChecked(key, "buy", 100n * USD, seconds(AT.saturday));
    await time.increase(60);
    ({ pool } = await readV4Pool(v4Deployment, null, { rpc: appRpc }));
    expect(pool.session).to.deep.include({ open: false, state: "weekend" });
    expect((pool.session as { nextOpenAt: string }).nextOpenAt).to.equal(AT.nextMondayOpen);
    const now = Number(await time.latest());
    expect(pool.sideFees).to.deep.equal({ buy: closedMarketFeePips(now - Number(record)), sell: OPEN_MIN_FEE_PIPS });
    expect(pool.feePips).to.equal(pool.sideFees.buy);
    const buy = await readV4Quote(v4Deployment, "buy", 10n * USD, trader.account.address, { rpc: appRpc });
    expect([buy.marketClosed, buy.feePips, buy.amountOut !== null]).to.deep.equal([true, pool.sideFees.buy, true]);
    const sell = await readV4Quote(v4Deployment, "sell", SHARE / 10n, trader.account.address, { rpc: appRpc });
    expect([sell.marketClosed, sell.feePips]).to.deep.equal([true, OPEN_MIN_FEE_PIPS]);
    const past = await readV4Quote(v4Deployment, "sell", 20n * SHARE, trader.account.address, { rpc: appRpc });
    expect(past.amountOut).to.equal(null);
    expect(past.reason).to.match(/cannot go past it/);
    // The range pool sits at the NAV: both directions move away from it.
    const range = (await readRangePool(rangeDeployment, null, { rpc: appRpc })).pool;
    expect(range.session).to.deep.include({ open: false, state: "weekend" });
    expect(range.sideFees).to.deep.equal({ buy: closedMarketFeePips(now - Number(record)), sell: closedMarketFeePips(now - Number(record)) });
    expect(range.navMicros).to.equal(NAV);
  });

  it("keeps both pools' books and the fee rule across a random week: round trips never cost providers, away is never cheaper closed than open, and the pool manager holds what is owed", async () => {
    // docs/SECURITY_REVIEW.md, "Invariant tests". A seeded sequence of swaps, round trips, deposits,
    // withdrawals, positions and NAV records over about a week of New York time, nights and a weekend
    // included. INVARIANT_SCALE multiplies the number of steps.
    const context = await deploy(AT.mondayMorning);
    const { hook, rangeHook, guard, feed, fund, dollar, router, lp, trader, other, key, rangeKey, publish, swap, slot0Of, pair, deadline, publicClient, assetIsCurrency0, v4Deployment } = context;
    const manager = getAddress(v4Deployment.poolManager);
    const CLAIMS = parseAbi(["function balanceOf(address owner, uint256 id) view returns (uint256)"]);
    /** The ERC-6909 claims the pool manager holds for `owner` in a currency. */
    const claims = (owner: Address, currency: Address) => publicClient.readContract({ address: manager, abi: CLAIMS, functionName: "balanceOf", args: [owner, BigInt(currency)] });
    const steps = 90 * Math.max(1, Number(process.env.INVARIANT_SCALE ?? "1"));
    let state = 0x5eed_c105 >>> 0;
    const random = () => (state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0) / 2 ** 32;
    const between = (low: bigint, high: bigint) => (high <= low ? low : low + BigInt(Math.floor(random() * Number(high - low + 1n))));
    const byToken = (amount0: bigint, amount1: bigint) => (assetIsCurrency0 ? { asset: amount0, dollars: amount1 } : { asset: amount1, dollars: amount0 });
    // The refusals a random step can run into; anything else fails the run.
    const refusals = ["NavTooOld(uint256)", "NavInFuture(uint256)", "CrossedNav()", "OutsideBand(uint160)", "OutsideBand(int24,int24)", "PartialFill()", "PriceAwayFromNav(int24,int24)",
      "NothingToCancel()", "InvalidAmount()", "NoLiquidity()", "InsufficientBalance()"].map(signature => ({ name: signature.replace(/\(.*$/, ""), hex: selector(signature) }));
    const refused: Record<string, number> = {};
    async function attempt(action: () => Promise<unknown>): Promise<boolean> {
      try {
        await action();
        return true;
      } catch (caught) {
        const text = revertText(caught);
        const reason = refusals.find(entry => new RegExp(`\\b${entry.name}\\b`).test(text) || text.toLowerCase().includes(entry.hex));
        if (!reason) throw caught;
        refused[reason.name] = (refused[reason.name] ?? 0) + 1;
        return false;
      }
    }
    const positions: { id: bigint; owner: typeof lp }[] = [{ id: 1n, owner: lp }];
    const counts = { records: 0, closedSteps: 0, roundTrips: 0, halfTrips: 0, swaps: 0, deposits: 0, cancels: 0, withdrawals: 0, opened: 0, closed: 0, awayClosed: 0, towardClosed: 0 };
    let nav = NAV;

    /** What the pool's providers hold together, fees included: the v4 hook's shares, or every open position. */
    async function holdings(pool: "v4" | "range") {
      if (pool === "v4") return byToken(...(await hook.read.totalAmounts()));
      let asset = 0n, dollars = 0n;
      for (const position of positions) {
        const [amount0, amount1] = await rangeHook.read.positionAmounts([position.id]);
        const held = byToken(amount0, amount1);
        asset += held.asset;
        dollars += held.dollars;
      }
      return { asset, dollars };
    }
    const wallet = async (account: Address) => ({ asset: await fund.read.balanceOf([account]), dollars: await dollar.read.balanceOf([account]) });

    for (let step = 0; step < steps; step++) {
      // Time passes: minutes mostly, sometimes hours, sometimes most of a day.
      const pace = random();
      await time.increase(Number(pace < 0.7 ? between(60n, 1_200n) : pace < 0.9 ? between(3_600n, 10_800n) : between(21_600n, 72_000n)));
      await hre.network.provider.send("evm_mine");
      // The relayer records the NAV only while the session is open.
      const open = await guard.read.isSessionOpen();
      if (open && random() < 0.8) {
        nav += (nav * BigInt(Math.round((random() * 2 - 1) * 60))) / 10_000n;
        await publish(nav);
        counts.records += 1;
      }
      if (!open) counts.closedSteps += 1;

      const roll = random();
      const pool = random() < 0.5 ? "v4" as const : "range" as const;
      const poolKey = pool === "v4" ? key : rangeKey;
      if (roll < 0.45) {
        // A round trip: buy MAG7, then sell exactly what was bought. The v4 pool is first moved to the
        // latest record, so the pair itself converts no waiting deposit.
        if (pool === "v4") await attempt(() => hook.write.repeg({ account: other.account }));
        const before = await holdings(pool);
        const start = await wallet(trader.account.address);
        if (await attempt(() => swap(poolKey, "buy", between(USD, 150n * USD)))) {
          const bought = (await fund.read.balanceOf([trader.account.address])) - start.asset;
          if (await attempt(() => swap(poolKey, "sell", bought))) {
            const end = await wallet(trader.account.address);
            const after = await holdings(pool);
            const loss = start.dollars - end.dollars;
            // The trader is back to the same MAG7 and out of pocket; the providers hold the same MAG7
            // and exactly those dollars more, so a share is worth no less at any NAV.
            expect(end.asset).to.equal(start.asset);
            expect(loss > 0n, `step ${step}: a round trip paid the trader ${-loss}`).to.equal(true);
            const slack = 6n + (pool === "range" ? 2n * BigInt(positions.length) * 40n : 0n);
            const assetChange = after.asset - before.asset;
            expect(assetChange >= -slack && assetChange <= slack, `step ${step}: providers' MAG7 moved by ${assetChange}`).to.equal(true);
            const gained = after.dollars - before.dollars;
            expect(gained >= loss - slack && gained <= loss + slack, `step ${step}: the trader lost ${loss}, the providers gained ${gained}`).to.equal(true);
            counts.roundTrips += 1;
          } else {
            counts.halfTrips += 1;
          }
        }
      } else if (roll < 0.7) {
        const side = random() < 0.5 ? "buy" as const : "sell" as const;
        const amount = side === "buy" ? between(USD, 200n * USD) : between(SHARE / 100n, 2n * SHARE);
        if (await attempt(() => swap(poolKey, side, amount, undefined, random() < 0.5 ? trader : other))) counts.swaps += 1;
      } else if (roll < 0.85) {
        // The v4 pool's providers: deposit, cancel a waiting deposit, withdraw part.
        const who = random() < 0.5 ? lp : other;
        const kind = random();
        if (kind < 0.5) {
          if (await attempt(async () => hook.write.deposit([...pair(between(SHARE / 10n, 3n * SHARE), between(10n * USD, 300n * USD)), await deadline()], { account: who.account }))) counts.deposits += 1;
        } else if (kind < 0.7) {
          if (await attempt(() => hook.write.cancelDeposit({ account: who.account }))) counts.cancels += 1;
        } else {
          const shares = ((await hook.read.balanceOf([who.account.address])) * between(1n, 40n)) / 100n;
          if (await attempt(async () => hook.write.withdraw([shares, 0n, 0n, await deadline()], { account: who.account }))) counts.withdrawals += 1;
        }
      } else {
        // The range pool's providers: open a position, or close one.
        if (random() < 0.6 || positions.length <= 1) {
          const who = random() < 0.5 ? lp : other;
          const below = Number(between(1n, 6n)), above = Number(between(1n, 6n));
          const opened = await attempt(async () => rangeHook.write.open(
            [Number(between(0n, 2n)), Number(between(1n, 10n)) * 10, below, above, ...pair(between(SHARE / 10n, 2n * SHARE), between(10n * USD, 200n * USD)), ...ANY_TICK, await deadline()],
            { account: who.account },
          ));
          if (opened) { positions.push({ id: (await rangeHook.read.nextPositionId()) - 1n, owner: who }); counts.opened += 1; }
        } else {
          const index = 1 + Math.floor(random() * (positions.length - 1));
          const [position] = positions.splice(index, 1);
          await rangeHook.write.close([position.id, 0n, 0n, await deadline()], { account: position.owner.account });
          counts.closed += 1;
        }
      }

      // After every step. The fee rule, as each hook states it for both directions.
      const now = Number((await publicClient.getBlock()).timestamp);
      const marketOpen = await guard.read.isSessionOpen();
      const [, , , updatedAt] = await feed.read.latestRoundData();
      const age = now - Number(updatedAt);
      for (const [name, pool, poolKey] of [["v4", hook, key], ["range", rangeHook, rangeKey]] as const) {
        let fees: [number, number];
        let navSqrt: bigint;
        try {
          fees = [await pool.read.swapFee([true]), await pool.read.swapFee([false])];
          navSqrt = (await pool.read.nav())[2];
        } catch (caught) {
          // No usable NAV: past an hour in session, or past four days closed. Swaps are refused then.
          expect(revertText(caught)).to.match(/NavTooOld/);
          expect(marketOpen ? age > 3_590 : age > CLOSED_MAX_NAV_AGE_SECONDS - 10, `step ${step}: ${name} refused a NAV ${age}s old`).to.equal(true);
          continue;
        }
        if (marketOpen) {
          // In session both directions pay the same: 0.30% rising to 1% with the record's age.
          expect(fees[0]).to.equal(fees[1]);
          expect(fees[0] >= openMarketFeePips(age) && fees[0] <= openMarketFeePips(Math.min(3_600, age + 60)), `step ${step}: ${name} open fee ${fees[0]} at age ${age}`).to.equal(true);
          continue;
        }
        // Closed. A swap toward the NAV pays 0.30%; any other pays the closed-market fee, which is
        // never below what the same swap would pay in session, at any age.
        const price = (await slot0Of(poolKey)).sqrtPriceX96;
        const pegged = name === "range" || (await hook.read.peggedAt()) === updatedAt;
        const toward = [pegged && price > navSqrt, pegged && price < navSqrt]; // zeroForOne lowers the price
        for (const direction of [0, 1]) {
          if (toward[direction]) {
            expect(fees[direction], `step ${step}: ${name} toward`).to.equal(OPEN_MIN_FEE_PIPS);
            counts.towardClosed += 1;
          } else {
            expect(fees[direction] >= closedMarketFeePips(age) && fees[direction] <= closedMarketFeePips(age + 60), `step ${step}: ${name} away fee ${fees[direction]} at age ${age}`).to.equal(true);
            expect(fees[direction] >= openMarketFeePips(Math.min(age, 3_600)) && fees[direction] >= Number(CLOSED_MIN_FEE_PIPS), `step ${step}: ${name} away fee ${fees[direction]} under the open fee`).to.equal(true);
            counts.awayClosed += 1;
          }
        }
      }

      // The books against the pool manager. The v4 hook's idle claims are the ERC-6909 claims it holds.
      const [idle0, idle1] = [await hook.read.idle0(), await hook.read.idle1()];
      expect(await claims(hook.address, key.currency0)).to.equal(idle0);
      expect(await claims(hook.address, key.currency1)).to.equal(idle1);
      // The liquidity in range at the pool's tick is what the hooks' own records say is there.
      const tick = (await slot0Of(key)).tick;
      const ranges = [await hook.read.baseRange(), await hook.read.limitRange()];
      expect(await readLiquidity(publicClient, manager, poolIdOf(key))).to.equal(ranges.reduce((sum, [lower, upper, liquidity]) => sum + (lower <= tick && tick < upper ? liquidity : 0n), 0n));
      const rangeTick = (await slot0Of(rangeKey)).tick;
      let inRange = 0n;
      for (const position of positions) {
        const [lowers, uppers, liquidity] = await rangeHook.read.binsOf([position.id]);
        lowers.forEach((lower, bin) => { if (lower <= rangeTick && rangeTick < uppers[bin]) inRange += liquidity[bin]; });
      }
      expect(await readLiquidity(publicClient, manager, poolIdOf(rangeKey))).to.equal(inRange);
      // The pool manager holds at least what both pools' providers are owed (holdings, fees, waiting
      // deposits), and no more than rounding dust beyond it. The hooks and the router hold nothing.
      const v4 = await holdings("v4");
      const waiting = byToken(await hook.read.pending0(), await hook.read.pending1());
      const range = await holdings("range");
      const held = await wallet(manager);
      const owed = { asset: v4.asset + waiting.asset + range.asset, dollars: v4.dollars + waiting.dollars + range.dollars };
      const dust = 40n * BigInt(step + 10);
      expect(held.asset >= owed.asset && held.asset - owed.asset <= dust, `step ${step}: the pool manager holds ${held.asset} MAG7, providers are owed ${owed.asset}`).to.equal(true);
      expect(held.dollars >= owed.dollars && held.dollars - owed.dollars <= dust, `step ${step}: the pool manager holds ${held.dollars} dUSD, providers are owed ${owed.dollars}`).to.equal(true);
      for (const holder of [hook.address, rangeHook.address, router.address]) expect(await wallet(holder)).to.deep.equal({ asset: 0n, dollars: 0n });
    }

    // Everyone leaves with any NAV: every position closes, every waiting deposit is cancelled or
    // claimed, every share is withdrawn. Only the locked minimum's part and dust stay behind.
    for (const position of positions) await rangeHook.write.close([position.id, 0n, 0n, await deadline()], { account: position.owner.account });
    for (const who of [lp, other]) {
      await attempt(() => hook.write.cancelDeposit({ account: who.account }));
      await hook.write.claimShares([who.account.address]);
      const shares = await hook.read.balanceOf([who.account.address]);
      if (shares > 0n) await hook.write.withdraw([shares, 0n, 0n, await deadline()], { account: who.account });
    }
    expect((await hook.read.totalSupply()) - (await hook.read.balanceOf([hook.address]))).to.equal(await hook.read.MINIMUM_SHARES());
    const left = await wallet(manager);
    expect(left.asset < SHARE / 100n && left.dollars < USD, `left in the pool manager: ${left.asset} MAG7, ${left.dollars} dUSD`).to.equal(true);
    console.log(`      hooks: ${steps} steps ${JSON.stringify(counts)}, refused ${JSON.stringify(refused)}; left in the pool manager ${left.asset} MAG7 / ${left.dollars} dUSD`);
    expect(counts.roundTrips > 10 && counts.closedSteps > 10 && counts.awayClosed > 10 && counts.towardClosed > 0 && counts.records > 10).to.equal(true);
  });

  it("measures the gas a guard adds to a swap", async () => {
    const { key, twinKey, swap, charged, publish } = await deploy(AT.mondayMorning, { twin: true });
    await publish(NAV);
    const gas: Record<string, bigint> = {};
    // The same purchase on two pools with the same holdings, one with a guard and one without, in session.
    await swap(twinKey!, "buy", 10n * USD); await swap(key, "buy", 10n * USD); // warm both pools the same way
    gas.withoutGuard = (await charged(await swap(twinKey!, "buy", 10n * USD), twinKey!)).gas;
    gas.withGuardOpen = (await charged(await swap(key, "buy", 10n * USD), key)).gas;
    // After the close, the same purchase (away) and a sale (toward).
    await time.increaseTo(seconds(AT.mondayEvening));
    gas.withGuardClosedAway = (await charged(await swap(key, "buy", 10n * USD), key)).gas;
    gas.withGuardClosedToward = (await charged(await swap(key, "sell", SHARE / 100n), key)).gas;
    console.log(`      swap gas: ${JSON.stringify(Object.fromEntries(Object.entries(gas).map(([name, value]) => [name, Number(value)])))}; the guard adds ${gas.withGuardOpen - gas.withoutGuard} in session`);
    expect(gas.withGuardOpen - gas.withoutGuard < 15_000n).to.equal(true);
  });
});
