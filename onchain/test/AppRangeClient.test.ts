import { TEST_DEPLOYMENT } from "./_deployment";
import { setTestDeployment, UNDEPLOYED_DEPLOYMENT } from "../../lib/deployment";
import { expect } from "chai";
import hre from "hardhat";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import { getAddress, keccak256, maxUint256, toBytes, toEventSelector, toFunctionSelector, type AbiItem, type Address, type Hex } from "viem";
import { productKey, toBytes32 } from "../../relayer/src/ids";
import { type FundReceipt } from "../../lib/stocks/fund";
import { RANGE_ERRORS, RANGE_EVENTS, RANGE_SELECTORS, rangeArbitrages, rangePoolDeployment, RangePriceMoved, assertRangePriceNear, openLimits, rangeCalls, rangeErrorMessage, rangeFill, readRangePool, readRangeTick, type RangeDeployment } from "../../lib/stocks/range-liquidity";
import { ACTIVITY_EVENTS } from "../../lib/stocks/activity";
import { binTicksFor, ownAboveShare, ownBins, planRange, type OwnRange } from "../../lib/stocks/lp-strategy";
import { CREATE2_PROXY, CREATE2_PROXY_CODE, DYNAMIC_FEE_FLAG, deployRangeLiquidity, deployRwaLiquidity, poolIdOf, poolStateSlot } from "../scripts/_v4";

// lib/stocks/range-liquidity.ts hard-codes the range hook's selectors, events and errors. These
// checks tie them to the compiled hook and run the app's own calldata and reads against a local
// PoolManager and range hook: open a Bid-Ask position, read it back, close it.

const USD = 1_000_000n;
const MAG7 = productKey("mag7");
const signature = (item: { name: string; inputs: readonly { type: string }[] }) => `${item.name}(${item.inputs.map(input => input.type).join(",")})`;
const appRpc = (method: string, params: unknown[]) => method === "eth_chainId" ? Promise.resolve("0x14a34") : hre.network.provider.request({ method, params });

/** A local fund, NAV feed, PoolManager and range hook as `npm run deploy:range` sets them up, and the app's pin for them. */
async function setup() {
  const [admin, relayer, provider] = await hre.viem.getWalletClients();
  const publicClient = await hre.viem.getPublicClient();
  const registry = await hre.viem.deployContract("GrabitNavRegistry", [admin.account.address, relayer.account.address]);
  const dollar = await hre.viem.deployContract("GrabitDemoDollar", [admin.account.address]);
  const fund = await hre.viem.deployContract("GrabitBasketFund", ["Grabit MAG7 Basket", "MAG7", dollar.address, registry.address, MAG7, admin.account.address]);
  await dollar.write.setMinter([fund.address]);
  const feed = await hre.viem.deployContract("GrabitNavFeed", [registry.address, MAG7, "MAG7 / USD"]);
  await time.increase(60);
  await registry.write.publishNav([MAG7, 100n * USD, 0n, toBytes32("11".repeat(32)), BigInt(await time.latest())], { account: relayer.account });
  await hre.network.provider.request({ method: "hardhat_setCode", params: [CREATE2_PROXY, CREATE2_PROXY_CODE] });
  const read = async (name: string) => { const artifact = await hre.artifacts.readArtifact(name); return { abi: artifact.abi, bytecode: artifact.bytecode as Hex }; };
  const base = await deployRwaLiquidity({
    wallet: admin, publicClient, hookArtifact: await read("GrabitRwaLiquidityHook"), routerArtifact: await read("GrabitV4Router"),
    asset: fund.address, dollar: dollar.address, feed: feed.address, name: "Grabit MAG7-dUSD v4 LP", symbol: "MAG7-V4LP",
  });
  const range = await deployRangeLiquidity({
    wallet: admin, publicClient, hookArtifact: await read("GrabitRangeLiquidityHook"), arbitrageArtifact: await read("GrabitRangeArbitrage"),
    poolManager: base.poolManager.address, asset: fund.address, dollar: dollar.address, feed: feed.address,
  });
  const assetIsCurrency0 = BigInt(fund.address) < BigInt(dollar.address);
  const poolId = poolIdOf({
    currency0: getAddress(assetIsCurrency0 ? fund.address : dollar.address), currency1: getAddress(assetIsCurrency0 ? dollar.address : fund.address),
    fee: DYNAMIC_FEE_FLAG, tickSpacing: 10, hooks: getAddress(range.hook.address),
  });
  // What `npm run deploy:range` records and the app pins.
  const deployment: RangeDeployment = {
    poolManager: base.poolManager.address.toLowerCase(), hook: range.hook.address.toLowerCase(), router: base.router.address.toLowerCase(),
    asset: fund.address.toLowerCase(), dollar: dollar.address.toLowerCase(), assetIsCurrency0, poolId: poolId.toLowerCase(), stateSlot: poolStateSlot(poolId),
    arbitrage: range.arbitrage.address.toLowerCase(),
  };
  const send = async (request: { to: string; data: string }) => {
    const hash = await provider.sendTransaction({ to: request.to as Address, data: request.data as Hex });
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    expect(receipt.status).to.equal("success");
    return { hash, block: Number(receipt.blockNumber), status: "success", logs: receipt.logs.map(log => ({ address: log.address, topics: [...log.topics], data: log.data })) } as FundReceipt;
  };
  const deadline = async () => Number(await time.latest()) + 600;
  return { admin, provider, publicClient, dollar, fund, deployment, send, deadline };
}

describe("App range pool client", () => {
  it("uses the selectors, events and errors of the compiled range hook", async () => {
    const hook = (await hre.artifacts.readArtifact("GrabitRangeLiquidityHook")).abi as readonly AbiItem[];
    const manager = ["function extsload(bytes32)"];
    const functions = new Set([...hook.filter(item => item.type === "function").map(item => toFunctionSelector(item as never)), toFunctionSelector(manager[0])]);
    for (const [name, selector] of Object.entries(RANGE_SELECTORS)) expect(functions.has(selector), name).to.equal(true);
    const eventOf = (name: string) => toEventSelector(signature(hook.find(item => item.type === "event" && item.name === name) as never));
    expect(RANGE_EVENTS).to.deep.equal({ opened: eventOf("PositionOpened"), closed: eventOf("PositionClosed") });
    const errors = new Set(hook.filter(item => item.type === "error").map(item => keccak256(toBytes(signature(item as never))).slice(0, 10)));
    for (const selector of Object.keys(RANGE_ERRORS)) expect(errors.has(selector), selector).to.equal(true);
  });

  it("reads the range arbitrage's report as the market activity decodes it", async () => {
    // lib/stocks/activity.ts tells it from the constant-product pool's arbitrage by its address and
    // reads its words in this order; the topic is the same signature's.
    const arbitrage = (await hre.artifacts.readArtifact("GrabitRangeArbitrage")).abi as readonly AbiItem[];
    const event = arbitrage.find(item => item.type === "event" && item.name === "Arbitraged") as { name: string; inputs: readonly { name: string; type: string; indexed?: boolean }[] };
    expect(toEventSelector(signature(event))).to.equal(ACTIVITY_EVENTS.arbitraged);
    expect(event.inputs.map(input => `${input.indexed ? "indexed " : ""}${input.name}`)).to.deep.equal(["indexed trader", "boughtInPool", "sharesMoved", "profit", "navPerShareMicros"]);
    expect(rangeArbitrages()[0]).to.equal(rangePoolDeployment()!.arbitrage);
  });

  it("opens, reads and closes a Bid-Ask position with the app's own calls", async () => {
    const { admin, provider, dollar, fund, deployment, send, deadline } = await setup();

    // As the one button does it: half the deposit buys MAG7 at the NAV, the other half fills the bins below.
    await dollar.write.claim({ account: provider.account });
    await dollar.write.approve([fund.address, maxUint256], { account: provider.account });
    const plan = planRange(1_000n * USD, 100n * USD, "both")!;
    await fund.write.invest([plan.investMicros, 0n], { account: provider.account });
    const calls = rangeCalls(deployment);
    await send(calls.approveDollars(plan.dollarsMicros));
    await send(calls.approveShares(plan.sharesMicros));

    let { pool, account } = await readRangePool(deployment, provider.account.address, { rpc: appRpc });
    expect(pool.navMicros).to.equal(100n * USD);
    // The tick Pools reads again before a position opens is the pool's own.
    expect(await readRangeTick(deployment, { rpc: appRpc })).to.equal(pool.tick);
    await assertRangePriceNear(deployment, pool.tick, { rpc: appRpc });
    try {
      await assertRangePriceNear(deployment, pool.tick + 100, { rpc: appRpc });
      expect.fail("a price 100 ticks away passed");
    } catch (error) {
      expect(error).to.be.instanceOf(RangePriceMoved);
    }
    expect(pool.priceMicros > 99_990_000n && pool.priceMicros < 100_010_000n, `price ${pool.priceMicros}`).to.equal(true);
    expect(account!.positions).to.deep.equal([]);
    expect(account!.dollarAllowanceMicros).to.equal(plan.dollarsMicros);

    const opened = rangeFill(await send(calls.open("bid-ask", binTicksFor(3, 10), 10, 10, { sharesMicros: plan.sharesMicros, dollarsMicros: plan.dollarsMicros }, await deadline(), openLimits(pool.tick))), deployment, provider.account.address);
    expect(opened.opened?.id).to.equal(1n);
    expect(opened.opened!.amounts.sharesMicros <= plan.sharesMicros && opened.opened!.amounts.sharesMicros > plan.sharesMicros - 30n).to.equal(true);
    expect(opened.opened!.amounts.dollarsMicros <= plan.dollarsMicros && opened.opened!.amounts.dollarsMicros > plan.dollarsMicros - 30n).to.equal(true);

    ({ pool, account } = await readRangePool(deployment, provider.account.address, { rpc: appRpc }));
    const [position] = account!.positions;
    expect(position).to.include({ id: 1n, shape: "bid-ask", binTicks: 30, binsBelow: 10, binsAbove: 10, open: true });
    expect(position.bins.length).to.equal(20);
    // Heaviest at the ends: the farthest bins hold ten times the nearest.
    expect(Number(position.bins[0].liquidity) / Number(position.bins[9].liquidity)).to.be.closeTo(10, 0.5);
    expect(position.bins[0].fromUsd < 97.1 && position.bins[19].toUsd > 102.9, `${position.bins[0].fromUsd}–${position.bins[19].toUsd}`).to.equal(true);
    expect(position.amounts.sharesMicros + 30n >= opened.opened!.amounts.sharesMicros).to.equal(true);

    // Another wallet's close is refused, in words; the owner's pays tokens back.
    try {
      await admin.sendTransaction({ to: deployment.hook as Address, data: calls.close(1n, { sharesMicros: 0n, dollarsMicros: 0n }, await deadline()).data as Hex });
      expect.fail("closed another wallet's position");
    } catch (error) {
      expect(rangeErrorMessage(error)).to.equal("That position belongs to another wallet.");
    }
    const closed = rangeFill(await send(calls.close(1n, { sharesMicros: position.amounts.sharesMicros * 99n / 100n, dollarsMicros: position.amounts.dollarsMicros * 99n / 100n }, await deadline())), deployment, provider.account.address);
    expect(closed.closed?.id).to.equal(1n);
    expect(closed.closed!.amounts.sharesMicros + 2n >= position.amounts.sharesMicros).to.equal(true);
    expect((await readRangePool(deployment, provider.account.address, { rpc: appRpc })).account!.positions).to.deep.equal([]);
  });

  it("reads every open position of a wallet, however many it has opened", async () => {
    const { provider, dollar, deployment, send, deadline } = await setup();
    await dollar.write.claim({ account: provider.account });
    const calls = rangeCalls(deployment);
    await send(calls.approveDollars(maxUint256));
    // 22 positions of $20 each in one bin of demo dollars: more than the 20 the app used to read. The
    // dollars' bin is below the tick when MAG7 is currency0, as on Base Sepolia, and above it otherwise.
    const { pool } = await readRangePool(deployment, null, { rpc: appRpc });
    const [below, above] = deployment.assetIsCurrency0 ? [1, 0] : [0, 1];
    for (let index = 0; index < 22; index++) {
      await send(calls.open("spot", 20, below, above, { sharesMicros: 0n, dollarsMicros: 20n * USD }, await deadline(), openLimits(pool.tick)));
    }
    let { account } = await readRangePool(deployment, provider.account.address, { rpc: appRpc });
    expect(account!.positions.map(position => position.id)).to.deep.equal(Array.from({ length: 22 }, (_, index) => BigInt(index + 1)));
    // The oldest closes; the next reads skip it and still list every other one.
    await send(calls.close(1n, { sharesMicros: 0n, dollarsMicros: 0n }, await deadline()));
    for (let read = 0; read < 2; read++) {
      ({ account } = await readRangePool(deployment, provider.account.address, { rpc: appRpc }));
      expect(account!.positions.map(position => position.id)).to.deep.equal(Array.from({ length: 21 }, (_, index) => BigInt(index + 2)));
    }
    // Limits that leave out the price refuse the position, in words.
    try {
      await send(calls.open("spot", 20, below, above, { sharesMicros: 0n, dollarsMicros: 20n * USD }, await deadline(), { minTick: pool.tick + 40, maxTick: pool.tick + 80 }));
      expect.fail("opened outside the limits");
    } catch (error) {
      expect(rangeErrorMessage(error)).to.match(/price moved before your position opened/);
    }
  });

  it("opens a shape drawn bar by bar with the app's openCustom and reads it back as Custom", async () => {
    const { provider, dollar, fund, deployment, send, deadline } = await setup();
    await dollar.write.claim({ account: provider.account });
    await dollar.write.approve([fund.address, maxUint256], { account: provider.account });
    // As Pools does it: the deposit splits by the bars drawn on each side, 170 below and 130 above.
    const own: OwnRange = { shape: "drawn", rangePercent: 3, bins: 5, sides: "both", drawn: [10, 20, 0, 40, 100, 60, 0, 30, 30, 10] };
    const layout = ownBins(own);
    const plan = planRange(1_000n * USD, 100n * USD, "both", ownAboveShare(own))!;
    expect(plan.investMicros).to.equal(1_000n * USD * 433_333n / 1_000_000n);
    await fund.write.invest([plan.investMicros, 0n], { account: provider.account });
    const calls = rangeCalls(deployment);
    await send(calls.approveDollars(plan.dollarsMicros));
    await send(calls.approveShares(plan.sharesMicros));
    const { pool } = await readRangePool(deployment, provider.account.address, { rpc: appRpc });
    const amounts = { sharesMicros: plan.sharesMicros, dollarsMicros: plan.dollarsMicros };
    // A side with bins but no weight is refused, in words, before anything moves.
    try {
      await send(calls.openCustom(binTicksFor(3, 5), 5, 5, [0, 0, 0, 0, 0, 1, 1, 1, 1, 1], amounts, await deadline(), openLimits(pool.tick)));
      expect.fail("opened a side with no weight");
    } catch (error) {
      expect(rangeErrorMessage(error)).to.match(/some weight on each side/);
    }
    const opened = rangeFill(await send(calls.openCustom(binTicksFor(3, 5), layout.binsBelow, layout.binsAbove, layout.weights, amounts, await deadline(), openLimits(pool.tick))), deployment, provider.account.address);
    expect(opened.opened?.id).to.equal(1n);
    expect(opened.opened!.amounts.sharesMicros <= plan.sharesMicros && opened.opened!.amounts.sharesMicros > plan.sharesMicros - 30n).to.equal(true);
    expect(opened.opened!.amounts.dollarsMicros <= plan.dollarsMicros && opened.opened!.amounts.dollarsMicros > plan.dollarsMicros - 30n).to.equal(true);

    const [position] = (await readRangePool(deployment, provider.account.address, { rpc: appRpc })).account!.positions;
    expect(position).to.include({ id: 1n, shape: "custom", binTicks: 60, binsBelow: 5, binsAbove: 5, open: true });
    // The bins in the hook's order, lowest tick first, as the weights went in: a bar of 0 is left
    // empty, and each bin's liquidity follows its bar within its side.
    const byTick = deployment.assetIsCurrency0 ? position.bins : [...position.bins].reverse();
    expect(byTick.map(bin => bin.liquidity === 0n)).to.deep.equal(layout.weights.map(weight => weight === 0));
    expect(Number(byTick[4].liquidity) / Number(byTick[1].liquidity)).to.be.closeTo(5, 0.1);
    expect(Number(byTick[5].liquidity) / Number(byTick[9].liquidity)).to.be.closeTo(6, 0.15);
    const closed = rangeFill(await send(calls.close(1n, { sharesMicros: position.amounts.sharesMicros * 99n / 100n, dollarsMicros: position.amounts.dollarsMicros * 99n / 100n }, await deadline())), deployment, provider.account.address);
    expect(closed.closed!.amounts.dollarsMicros + 2n >= position.amounts.dollarsMicros).to.equal(true);
  });

  it("pins the range pool only once it is deployed, with its arbitrage, the app's tokens and the pool's slot", () => {
    setTestDeployment(UNDEPLOYED_DEPLOYMENT);
    try {
      expect(rangePoolDeployment()).to.equal(null);
      expect(rangeArbitrages()).to.deep.equal([]);
    } finally {
      setTestDeployment(TEST_DEPLOYMENT);
    }
    const pin = rangePoolDeployment()!;
    expect(pin).to.deep.equal(TEST_DEPLOYMENT.rangePool);
    expect(pin.stateSlot).to.equal(poolStateSlot(pin.poolId as Hex));
    expect(pin.assetIsCurrency0).to.equal(BigInt(pin.asset) < BigInt(pin.dollar));
  });
});
