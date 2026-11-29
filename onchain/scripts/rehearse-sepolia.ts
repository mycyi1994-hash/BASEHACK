/**
 * Rehearses `npm run deploy:sepolia` and a user's whole journey on a local Hardhat chain that reports
 * Base Sepolia's chain id (84532), with the real Uniswap v4 PoolManager from v4-core 1.0.2's
 * artifact. Nothing leaves this machine; the keys are Hardhat's test accounts.
 *
 *   1. Deploys the stack with the same orchestration as the live deploy (scripts/_stack.ts), in
 *      three runs: one stopped after the v4 hook (an interrupted deploy), a second that finds a router
 *      transaction an earlier run sent but never recorded and finishes the rest, and a third that
 *      sends nothing. Checks every gas limit leaves 30% headroom.
 *   2. A user's journey with the app's own transaction builders (lib/stocks/*, lib/calls/desk.ts)
 *      pointed at the generated pins: the relayer publishes an in-session NAV record (time travel to
 *      the next whole trading weeks, scripts/_calendar.ts), a wallet claims dUSD, invests, redeems
 *      part, adds v4 liquidity, swaps, supplies collateral and borrows, deposits into the call desk;
 *      a writer deposits dUSD into the put desk, its epoch starts in the session and puts are bought;
 *      after Friday's close the call epoch starts and calls are bought; a week later MAG7 falls, the
 *      put epoch settles on the first in-session record at or after its expiry (a later record
 *      submitted first is replaced by it) and both sides claim, the app's maths equal to the
 *      contract's; past the call expiry on the next Saturday the pools charge the closed-market fee
 *      and settlement waits; Monday's first record settles it and both sides claim. The app's readers
 *      then read the deployment back.
 *   3. Writes the report into onchain/rehearsal/last-run.json (the `sepolia` part).
 *
 * Run: npm run rehearse (both parts) or npm run rehearse:sepolia
 */
import hre from "hardhat";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  createPublicClient, formatUnits, getAddress, http, parseAbi, parseEventLogs,
  type Address, type Hex, type PublicClient, type TransactionReceipt, type WalletClient,
} from "viem";
import { baseSepolia } from "viem/chains";
import { setTestDeployment } from "../../lib/deployment";
import { marketSession } from "../../lib/stocks/market-session";
import { fundCalls, readFundAccount, readPoolMarket, type TransactionCall } from "../../lib/stocks/fund";
import { lendingCalls } from "../../lib/stocks/lending";
import { readV4Pool, v4Calls, v4SwapCalls } from "../../lib/stocks/v4-liquidity";
import { readRangePool } from "../../lib/stocks/range-liquidity";
import { CALL_DESK_TERMS, callDeskCalls, checkPremium, checkSettlement, firstRecordAtOrAfter, payoutFor, readCallDesk, strikeFor, withPremiumSlippage } from "../../lib/calls/desk";
import { PUT_DESK_TERMS, capacityFor, checkPutPremium, putDeskCalls, putDeskFilled, putPayoutFor, putPremiumCost, putStrikeFor, readPutDesk } from "../../lib/puts/desk";
import { OPEN_MIN_FEE_PIPS, closedMarketFeePips } from "../../lib/stocks/closed-market";
import type { Deployment } from "./_deployment";
import { nextTradingWeeks } from "./_calendar";
import { CREATE2_PROXY, CREATE2_PROXY_CODE } from "./_v4";
import { GAS, StopAfterError, newRecord, plannedTransactions, runSepoliaStack, type StackOptions } from "./_stack";
import { publishNavAsRelayer, rehearsalHoldingsHash } from "./_nav";
import { pinsFromSepolia } from "./_pins";
import { estimateCost, eth } from "./_gas";
import { REHEARSAL_DIR, writePart, type Check } from "./_rehearsal";

const USD = 1_000_000n;
const SHARE = 1_000_000n;
const POOL_MANAGER_EVENTS = parseAbi(["event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)"]);

const checks: Check[] = [];
const gasByStep: Record<string, string> = {};
const iso = (unix: bigint | number) => new Date(Number(unix) * 1000).toISOString();

async function main() {
  if (hre.network.name !== "hardhat") throw new Error("The rehearsal runs on the in-process Hardhat network only.");
  if (hre.network.config.chainId !== 84532) throw new Error("Run it with HARDHAT_CHAIN_ID=84532 (npm run rehearse:sepolia sets it).");
  const startedAt = new Date().toISOString();
  await hre.network.provider.request({ method: "hardhat_reset", params: [] });
  const publicClient = (await hre.viem.getPublicClient()) as unknown as PublicClient;
  const [admin, relayer, keeper, faucet, alice, bob, uniswap, carol, dave] = (await hre.viem.getWalletClients()) as unknown as WalletClient[];
  const addr = (wallet: WalletClient) => wallet.account!.address;
  const rpc = (method: string, params: unknown[]) => hre.network.provider.request({ method, params });
  const chainNow = async () => (await publicClient.getBlock()).timestamp;
  /** Moves the clock to `unix`: mines a block there, or with `next` makes it the next transaction's time. */
  const travel = async (unix: number, next = false) => {
    await hre.network.provider.request({ method: "evm_setNextBlockTimestamp", params: [unix] });
    if (!next) await hre.network.provider.request({ method: "evm_mine", params: [] });
  };

  // The next two whole trading weeks after the chain's time, with no clock change: the deploy and the
  // journey run on Monday morning of the first, the epoch starts after Friday's close.
  const weeks = nextTradingWeeks(Number(await chainNow()) + 3_600, 2);
  await travel(weeks.at(0, "09:00"));
  await hre.network.provider.request({ method: "hardhat_setCode", params: [CREATE2_PROXY, CREATE2_PROXY_CODE] });

  const recordPath = join(REHEARSAL_DIR, "base-sepolia.local.json");
  mkdirSync(REHEARSAL_DIR, { recursive: true });
  const record = newRecord({ chainId: 84532, network: "base-sepolia (local rehearsal)", explorer: "local", admin: addr(admin), relayer: addr(relayer), keeper: addr(keeper), faucet: addr(faucet) });
  const save = (value: Deployment) => writeFileSync(recordPath, `${JSON.stringify(value, null, 2)}\n`);
  let records = 0;
  const freshNav: StackOptions["freshNav"] = async ({ registry }) => {
    const now = await chainNow();
    if (!marketSession(Number(now) * 1000).open) throw new Error(`The rehearsal tried to publish outside the session at ${iso(now)}.`);
    await publishNavAsRelayer({ relayer, publicClient, registry, record: { navPerShareMicros: 100n * USD, holdingsHash: rehearsalHoldingsHash(++records), effectiveAt: now + 1n } });
  };
  const lines: string[] = [];
  const options: StackOptions = {
    hre, publicClient, admin, record, save, live: false, freshNav,
    poolManager: { mode: "deploy", owner: addr(uniswap) },
    log: line => { lines.push(line); console.log(line); },
  };

  // 1. Deploy, interrupted after the v4 hook.
  console.log(`rehearsal: local chain ${await publicClient.getChainId()}, ${iso(await chainNow())} (${weeks.monday}, Monday 09:00 New York)\n\nrun 1 (stops after the v4 hook)`);
  await check("deploy run 1 stops after the v4 hook, with everything before it recorded", async () => {
    try {
      await runSepoliaStack({ ...options, stopAfter: "v4.hook" });
    } catch (error) {
      if (!(error instanceof StopAfterError)) throw error;
      return `stopped after ${error.step}; ${Object.values(record.steps!).filter(step => step.status === "done").length} steps recorded`;
    }
    throw new Error("run 1 did not stop");
  });
  const firstAddresses = JSON.stringify(record.contracts);
  // An earlier run sent the router's deployment and stopped before recording its receipt.
  const routerArtifact = await hre.artifacts.readArtifact("GrabitV4Router");
  const poolManager = getAddress(record.contracts.UniswapV4PoolManager!.address);
  const routerHash = await admin.deployContract({ account: admin.account!, chain: admin.chain, abi: routerArtifact.abi, bytecode: routerArtifact.bytecode as Hex, args: [poolManager], gas: GAS.router });
  record.steps!["v4.router"] = { status: "sent", label: "deploy GrabitV4Router", hash: routerHash, at: new Date().toISOString() };
  save(record);

  console.log("\nrun 2 (resumes)");
  const run2 = await runSepoliaStack(options);
  await check("deploy run 2 resumes: nothing deployed twice, the unrecorded router found by its hash", async () => {
    const before = JSON.parse(firstAddresses) as Deployment["contracts"];
    for (const [name, entry] of Object.entries(before)) {
      const now = (record.contracts as Record<string, { address: string }>)[name];
      if (!now || now.address.toLowerCase() !== (entry as { address: string }).address.toLowerCase()) throw new Error(`${name} moved from ${(entry as { address: string }).address} to ${now?.address}`);
    }
    const router = await publicClient.getTransactionReceipt({ hash: routerHash });
    if (getAddress(record.contracts.GrabitV4Router!.address) !== getAddress(router.contractAddress!)) throw new Error("the router was deployed again");
    if (run2.runner.sent.some(tx => tx.id === "v4.router" || tx.id === "v4.hook")) throw new Error("run 2 sent a step run 1 had sent");
    if (run2.runner.recovered.join() !== "v4.router" || record.steps!["v4.router"].hash !== routerHash) throw new Error(`recovered ${run2.runner.recovered.join()}`);
    return `${run2.runner.skipped.length} steps skipped, 1 found by its hash (the router ${record.contracts.GrabitV4Router!.address}), ${run2.runner.sent.length} sent`;
  });
  console.log("\nrun 3 (nothing left)");
  const run3 = await runSepoliaStack(options);
  await check("deploy run 3 sends nothing (idempotent)", async () => {
    if (run3.runner.sent.length) throw new Error(`run 3 sent ${run3.runner.sent.map(tx => tx.id).join(", ")}`);
    return `${run3.runner.skipped.length} steps skipped`;
  });

  const steps = record.steps!;
  const deployTxs = Object.entries(steps).filter(([, step]) => step.status === "done" && step.gasUsed);
  for (const [id, step] of deployTxs) gasByStep[id] = step.gasUsed!;
  await check("every transaction's gas limit leaves at least 30% headroom", async () => {
    const tight = deployTxs.filter(([, step]) => step.gasLimit && BigInt(step.gasUsed!) * 13n > BigInt(step.gasLimit) * 10n);
    if (tight.length) throw new Error(tight.map(([id, step]) => `${id} used ${step.gasUsed} of ${step.gasLimit}`).join("; "));
    return `${deployTxs.length} transactions`;
  });
  const deployGas = deployTxs.reduce((sum, [, step]) => sum + BigInt(step.gasUsed!), 0n);
  const planned = await plannedTransactions(hre, Object.fromEntries(deployTxs.map(([id, step]) => [id, { gasUsed: step.gasUsed, inputBytes: step.inputBytes }])));
  await check("the pre-flight plan lists every transaction the deploy sent (on Base Sepolia, where the PoolManager is Uniswap's)", async () => {
    const plannedIds = new Set(planned.map(tx => tx.id));
    const missing = deployTxs.map(([id]) => id).filter(id => id !== "poolManager" && !plannedIds.has(id));
    if (missing.length) throw new Error(`not in the plan: ${missing.join(", ")}`);
    const extra = planned.filter(tx => !steps[tx.id]).map(tx => tx.id);
    if (extra.length) throw new Error(`planned but not sent: ${extra.join(", ")}`);
    return `${planned.length} planned transactions, ${deployGas} gas in all (with the local PoolManager)`;
  });
  const pins = pinsFromSepolia(record);
  writeFileSync(join(REHEARSAL_DIR, "pins.json"), `${JSON.stringify(pins, null, 2)}\n`);
  await check("the record yields a complete set of app pins", async () => {
    const { blocks, v4Pool, rangePool, poolLaunchedAt, ...addresses } = pins;
    const missing = Object.entries(addresses).filter(([, value]) => value === null).map(([name]) => name);
    if (missing.length || !v4Pool || !rangePool || !poolLaunchedAt || Object.values(blocks).some(block => block === null)) throw new Error(`missing pins: ${missing.join(", ")}`);
    return `${Object.keys(addresses).length} addresses, blocks ${JSON.stringify(blocks)}`;
  });

  // 2. The journey, with the app pointed at the pins.
  setTestDeployment(pins);
  const a = {
    registry: getAddress(pins.registry!), dollar: getAddress(pins.dollar!), fund: getAddress(pins.fund!), feed: getAddress(pins.feed!), guard: getAddress(pins.sessionGuard!),
    lending: getAddress(pins.lending!), desk: getAddress(pins.callDesk!), putDesk: getAddress(pins.putDesk!), hook: getAddress(pins.v4Pool!.hook), rangeHook: getAddress(pins.rangePool!.hook), poolManager,
  };
  const at = <T>(name: string, address: Address) => hre.viem.getContractAt(name as never, address) as unknown as Promise<T>;
  type Reader = { read: Record<string, (args?: unknown[], options?: { blockNumber?: bigint }) => Promise<unknown>> };
  const fund = await at<Reader>("GrabitBasketFund", a.fund);
  const dollar = await at<Reader>("GrabitDemoDollar", a.dollar);
  const hook = await at<Reader>("GrabitRwaLiquidityHook", a.hook);
  const lending = await at<Reader>("GrabitLendingMarket", a.lending);
  const desk = await at<Reader>("GrabitCallDesk", a.desk);
  const putDesk = await at<Reader>("GrabitPutDesk", a.putDesk);
  const guard = await at<Reader>("GrabitSessionGuard", a.guard);
  const feed = await at<Reader>("GrabitNavFeed", a.feed);
  const journeyGas: Record<string, bigint> = {};
  /** Sends one of the app's TransactionCalls from `wallet`, as the browser would ask a wallet to. */
  async function send(label: string, wallet: WalletClient, call: TransactionCall): Promise<TransactionReceipt> {
    const hash = await wallet.sendTransaction({ account: wallet.account!, chain: wallet.chain, to: call.to as Address, data: call.data as Hex });
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error(`${label} reverted: ${hash}`);
    journeyGas[label] = (journeyGas[label] ?? 0n) + receipt.gasUsed;
    return receipt;
  }
  const toFundReceipt = (receipt: TransactionReceipt) => ({
    hash: receipt.transactionHash, block: Number(receipt.blockNumber), status: receipt.status, logs: receipt.logs.map(log => ({ address: log.address, topics: [...log.topics], data: log.data })),
  });
  async function reverts(label: string, wallet: WalletClient, call: TransactionCall, error: string) {
    try {
      await publicClient.call({ account: wallet.account!, to: call.to as Address, data: call.data as Hex });
    } catch (caught) {
      const text = JSON.stringify(caught, (_key, value) => (typeof value === "bigint" ? value.toString() : value)) + String(caught);
      if (text.includes(error)) return `${label}: reverts ${error}`;
      throw new Error(`${label}: expected ${error}, got ${String(caught).slice(0, 300)}`);
    }
    throw new Error(`${label}: expected ${error}, but it would succeed`);
  }
  const publish = async (navMicros: bigint, effectiveAt: bigint) => {
    const sent = await publishNavAsRelayer({ relayer, publicClient, registry: a.registry, record: { navPerShareMicros: navMicros, holdingsHash: rehearsalHoldingsHash(++records), effectiveAt } });
    journeyGas["relayer publishNav"] = (journeyGas["relayer publishNav"] ?? 0n) + sent.gasUsed;
    return effectiveAt;
  };
  const deadline = async () => Number(await chainNow()) + 900;
  const balance = async (token: Reader, owner: Address) => (await token.read.balanceOf([owner])) as bigint;
  const swapFee = async (receipt: TransactionReceipt, poolId: string) => {
    const swaps = parseEventLogs({ abi: POOL_MANAGER_EVENTS, logs: receipt.logs }).filter(event => event.args.id.toLowerCase() === poolId.toLowerCase());
    return Number(swaps.at(-1)!.args.fee);
  };
  const aliceAddress = addr(alice), bobAddress = addr(bob), carolAddress = addr(carol), daveAddress = addr(dave);

  console.log("\njourney (the app's own transactions, pointed at the generated pins)");
  await check("the relayer publishes an in-session NAV record", async () => {
    const now = await chainNow();
    const session = marketSession(Number(now) * 1000);
    if (!session.open || !(await guard.read.isSessionOpen())) throw new Error(`the session is closed at ${iso(now)}`);
    const effectiveAt = await publish(100_250_000n, now + 1n);
    const [, answer, , updatedAt] = (await feed.read.latestRoundData()) as readonly bigint[];
    if (answer !== 100_250_000n * 100n || updatedAt !== effectiveAt) throw new Error(`the feed answers ${answer} at ${updatedAt}`);
    return `$100.25 at ${iso(effectiveAt)} (${session.closesAt ? `the session closes ${session.closesAt}` : ""}); the feed and the guard agree`;
  });
  let shares = 0n;
  await check("a wallet claims dUSD, invests at the NAV and redeems part", async () => {
    await send("claim dUSD", alice, fundCalls.claim());
    const claimed = await balance(dollar, aliceAddress);
    if (claimed !== 10_000n * USD) throw new Error(`claimed ${claimed}`);
    const invest = 2_000n * USD;
    const expected = (await fund.read.previewInvest([invest])) as bigint;
    await send("approve fund", alice, fundCalls.approve(invest));
    await send("invest", alice, fundCalls.invest(invest, expected));
    shares = await balance(fund, aliceAddress);
    if (shares !== expected) throw new Error(`issued ${shares}, previewed ${expected}`);
    const redeem = shares / 4n;
    const back = (await fund.read.previewRedeem([redeem])) as bigint;
    await send("redeem", alice, fundCalls.redeem(redeem, back));
    shares = await balance(fund, aliceAddress);
    const account = await readFundAccount(aliceAddress, { rpc });
    if (account.sharesMicros !== shares) throw new Error(`the app reads ${account.sharesMicros} MAG7, the chain ${shares}`);
    return `claimed 10,000 dUSD; $2,000 bought ${formatUnits(expected, 6)} MAG7; redeemed ${formatUnits(redeem, 6)} for ${formatUnits(back, 6)} dUSD; the app reads the same balance`;
  });
  const v4 = v4Calls(pins.v4Pool!);
  await check("the wallet adds liquidity to the v4 pool, converted at the next record", async () => {
    const [max0, max1] = pins.v4Pool!.assetIsCurrency0 ? [SHARE * 2n, 400n * USD] : [400n * USD, SHARE * 2n];
    const [take0, take1] = (await hook.read.previewDeposit([max0, max1])) as readonly bigint[];
    const [takeShares, takeDollars] = pins.v4Pool!.assetIsCurrency0 ? [take0, take1] : [take1, take0];
    await send("approve v4 MAG7", alice, v4.approveShares(takeShares));
    await send("approve v4 dUSD", alice, v4.approveDollars(takeDollars));
    await send("v4 deposit", alice, v4.deposit({ sharesMicros: takeShares, dollarsMicros: takeDollars }, await deadline()));
    await publish(100_250_000n, (await chainNow()) + 60n);
    await send("keeper repeg", keeper, v4.repeg());
    await send("claim v4 shares", alice, v4.claimShares(aliceAddress));
    const lp = await balance(hook, aliceAddress);
    if (lp === 0n) throw new Error("no LP shares");
    return `${formatUnits(takeShares, 6)} MAG7 + ${formatUnits(takeDollars, 6)} dUSD became ${lp} LP shares at the keeper's re-peg`;
  });
  await check("the wallet swaps on the v4 pool and the range pool at the in-session fee", async () => {
    const before = await balance(fund, aliceAddress);
    const swaps = v4SwapCalls(pins.v4Pool!);
    await send("approve router dUSD", alice, swaps.approveDollars(100n * USD));
    const expectedFee = Number(await hook.read.swapFee([!pins.v4Pool!.assetIsCurrency0]));
    const v4Receipt = await send("v4 swap", alice, swaps.swap("buy", 50n * USD, 1n, await deadline()));
    const rangeSwaps = v4SwapCalls(pins.rangePool!);
    const rangeReceipt = await send("range swap", alice, rangeSwaps.swap("buy", 50n * USD, 1n, await deadline()));
    const fee = await swapFee(v4Receipt, pins.v4Pool!.poolId);
    if (fee !== expectedFee) throw new Error(`v4 charged ${fee}, the hook said ${expectedFee}`);
    const bought = (await balance(fund, aliceAddress)) - before;
    if (bought <= 0n) throw new Error("no MAG7 bought");
    return `$100 bought ${formatUnits(bought, 6)} MAG7; fees ${fee} (v4) and ${await swapFee(rangeReceipt, pins.rangePool!.poolId)} (range) pips`;
  });
  await check("the wallet supplies MAG7 as collateral and borrows dUSD", async () => {
    const collateral = (await balance(fund, aliceAddress)) / 2n;
    await send("approve lending MAG7", alice, lendingCalls.approveShares(collateral));
    await send("supply collateral", alice, lendingCalls.supplyCollateral(collateral));
    const [, borrowLimit] = (await lending.read.collateralValueOf([aliceAddress])) as readonly bigint[];
    const amount = borrowLimit / 2n;
    if (amount < 10n * USD) throw new Error(`borrow limit ${borrowLimit} is under the $10 minimum`);
    await send("borrow", alice, lendingCalls.borrow(amount));
    const debt = (await lending.read.borrowBalanceOf([aliceAddress])) as bigint;
    if (debt < amount) throw new Error(`debt ${debt}`);
    return `${formatUnits(collateral, 6)} MAG7 against a $${formatUnits(borrowLimit, 6)} limit; borrowed $${formatUnits(amount, 6)}`;
  });
  let deposited = 0n;
  await check("the wallet deposits MAG7 into the call desk's pending epoch", async () => {
    deposited = await balance(fund, aliceAddress);
    await send("approve desk MAG7", alice, callDeskCalls.approveShares(deposited));
    await send("desk deposit", alice, callDeskCalls.deposit(deposited));
    const pending = (await desk.read.depositOf([1n, aliceAddress])) as bigint;
    if (pending !== deposited) throw new Error(`deposited ${pending}`);
    return `${formatUnits(deposited, 6)} MAG7 in epoch 1`;
  });

  // The put desk: a writer's dUSD collateral, an epoch started in the session, puts bought.
  type PutEpochRead = { expiry: bigint; strikeMicros: bigint; startNavMicros: bigint; collateralMicros: bigint; capacityShares: bigint; soldShares: bigint; premiumsMicros: bigint; settlementNavMicros: bigint; settlementEffectiveAt: bigint; payoutMicros: bigint };
  const collateral = 5_000n * USD;
  let putStrike = 0n;
  let puts = 0n;
  let putPremium = 0n;
  let putExpiry = 0;
  await check("a writer deposits dUSD into the put desk, the epoch starts in the session and puts are bought", async () => {
    await send("claim dUSD", carol, fundCalls.claim());
    await send("approve put desk dUSD", carol, putDeskCalls.approveDollars(collateral));
    const deposit = await send("put desk deposit", carol, putDeskCalls.deposit(collateral));
    if (!putDeskFilled(toFundReceipt(deposit), "deposit")) throw new Error("the app does not find the put desk's Deposited event");
    // The relayer's next record, five minutes on (the last one was a minute ahead of the clock).
    const now = (await chainNow()) + 300n;
    await travel(Number(now) - 1);
    if (!marketSession(Number(now) * 1000).open) throw new Error(`the session is closed at ${iso(now)}`);
    await publish(100n * USD, now);
    await send("put startEpoch", dave, putDeskCalls.startEpoch());
    const epoch = (await putDesk.read.epoch([1n])) as PutEpochRead;
    putStrike = epoch.strikeMicros;
    putExpiry = Number(epoch.expiry);
    if (putStrike !== putStrikeFor(100n * USD, PUT_DESK_TERMS.strikeBps)) throw new Error(`strike ${putStrike}`);
    if (epoch.capacityShares !== capacityFor(collateral, putStrike)) throw new Error(`capacity ${epoch.capacityShares}, the app says ${capacityFor(collateral, putStrike)}`);
    if (!marketSession(putExpiry * 1000).open) throw new Error(`the put expiry ${iso(putExpiry)} is outside the session`);
    await send("claim dUSD", dave, fundCalls.claim());
    // The app's own order: read the quote, approve the premium with the 1% tolerance, buy.
    const { desk: state } = await readPutDesk(daveAddress, { rpc });
    if (!state.quote || state.quote.perShareMicros === null) throw new Error("the app reads no put quote");
    puts = 30n * SHARE;
    const check = checkPutPremium(state.quote.perShareMicros, state.quote.navMicros, putStrike, putExpiry - state.time, state.terms);
    if (!check.matches) throw new Error(`the app recomputes ${check.recomputedMicros} a put, the desk quotes ${state.quote.perShareMicros}`);
    const maxCost = withPremiumSlippage(putPremiumCost(puts, state.quote.perShareMicros));
    await send("approve put desk dUSD", dave, putDeskCalls.approveDollars(maxCost));
    const bought = await send("buyPuts", dave, putDeskCalls.buyPuts(puts, maxCost));
    if (!putDeskFilled(toFundReceipt(bought), "buyPuts")) throw new Error("the app does not find the PutsBought event");
    putPremium = (await putDesk.read.premiumPaidOf([1n, daveAddress])) as bigint;
    const mined = Number((await publicClient.getBlock({ blockNumber: bought.blockNumber })).timestamp);
    const charged = checkPutPremium(putPremium * SHARE / puts, 100n * USD, putStrike, putExpiry - mined, PUT_DESK_TERMS);
    if (putPremium > maxCost || !charged.matches) throw new Error(`paid ${putPremium} (allowed ${maxCost}); the app recomputes ${charged.recomputedMicros} a put`);
    return `$5,000 of collateral secures ${formatUnits(epoch.capacityShares, 6)} MAG7 at the $${formatUnits(putStrike, 6)} strike; expiry ${iso(putExpiry)}; puts on ${formatUnits(puts, 6)} MAG7 for $${formatUnits(putPremium, 6)} (the app's Black–Scholes within ${check.differenceMicros} micros of the quote)`;
  });

  // Friday: the last record of the session, then the epoch starts after the close.
  const fridayRecord = weeks.at(4, "19:55");
  let strike = 0n;
  let calls = 0n;
  let premium = 0n;
  await check("after Friday's close the epoch starts on the session's last record, and calls are bought", async () => {
    await travel(fridayRecord - 1);
    await publish(100n * USD, BigInt(fridayRecord));
    await send("keeper repeg", keeper, v4.repeg());
    await travel(weeks.at(4, "20:30"), true);
    const closed = marketSession(weeks.at(4, "20:30") * 1000);
    if (closed.open || closed.reason !== "after_close") throw new Error("the session is not closed after 20:00");
    await send("startEpoch", bob, callDeskCalls.startEpoch());
    const epoch = (await desk.read.epoch([1n])) as { expiry: bigint; strikeMicros: bigint; startNavMicros: bigint; startedAt: bigint };
    strike = epoch.strikeMicros;
    if (strike !== strikeFor(100n * USD, CALL_DESK_TERMS.strikeBps)) throw new Error(`strike ${strike}`);
    if (Number(epoch.expiry) !== weeks.at(11, "20:30")) throw new Error(`expiry ${iso(epoch.expiry)}, expected the next Friday 20:30 New York`);
    await send("claim dUSD", bob, fundCalls.claim());
    calls = deposited / 2n;
    const [perShare, cost, navMicros] = (await desk.read.quote([calls])) as readonly bigint[];
    await send("approve desk dUSD", bob, callDeskCalls.approveDollars(cost));
    await send("buyCalls", bob, callDeskCalls.buyCalls(calls, cost));
    premium = (await desk.read.premiumPaidOf([1n, bobAddress])) as bigint;
    const time = Number(await chainNow());
    const recheck = checkPremium(perShare, navMicros, strike, Number(epoch.expiry) - time, CALL_DESK_TERMS);
    if (!recheck.matches) throw new Error(`the app recomputes ${recheck.recomputedMicros} a call, the desk charged ${perShare}`);
    return `strike $${formatUnits(strike, 6)}, expiry ${iso(epoch.expiry)}; ${formatUnits(calls, 6)} calls for $${formatUnits(premium, 6)} (the app's Black–Scholes within ${recheck.differenceMicros} micros)`;
  });

  // A week after the put epoch started: MAG7 falls, and the first in-session record at or after
  // expiry settles the puts; a later record is refused.
  await check("MAG7 falls; the put epoch settles on the first in-session record at or after expiry, and both sides claim", async () => {
    await travel(putExpiry - 61);
    await publish(97n * USD, BigInt(putExpiry - 60));
    const lines = [await reverts("put submitLatestSettlement before expiry", dave, putDeskCalls.submitLatestSettlement(1), "NotExpired")];
    await travel(putExpiry + 59);
    const first = await publish(93n * USD, BigInt(putExpiry + 60));
    await travel(putExpiry + 659);
    await publish(95n * USD, BigInt(putExpiry + 660));
    if (!marketSession((putExpiry + 60) * 1000).open) throw new Error("the first record after expiry is outside the session");
    // Someone submits the latest record ($95): refused, the registry shows it is not the first one
    // at or after expiry. The app finds the first one ($93), the only record the desk takes.
    lines.push(await reverts("put submitLatestSettlement with a later record", dave, putDeskCalls.submitLatestSettlement(1), "RecordNotFirst"));
    const found = await firstRecordAtOrAfter(rpc, a.registry, putExpiry);
    if (!found || BigInt(found.effectiveAt) !== first || found.navMicros !== 93n * USD) throw new Error(`the app finds ${found?.navMicros} at ${found?.effectiveAt}`);
    await send("put submitSettlement (first record)", carol, putDeskCalls.submitSettlement(1, found));
    lines.push(await reverts("put settle in the challenge window", dave, putDeskCalls.settle(1), "ChallengeWindowOpen"));
    await travel(putExpiry + 660 + 2 * 3_600 + 1);
    const settledReceipt = await send("put settle", dave, putDeskCalls.settle(1));
    if (!putDeskFilled(toFundReceipt(settledReceipt), "settle")) throw new Error("the app does not find the EpochSettled event");
    const settled = (await putDesk.read.epoch([1n])) as PutEpochRead;
    if (settled.settlementNavMicros !== 93n * USD || settled.settlementEffectiveAt !== first) throw new Error(`settled at ${settled.settlementNavMicros} on ${settled.settlementEffectiveAt}`);
    const owed = putPayoutFor(puts, putStrike, 93n * USD);
    if (settled.payoutMicros !== owed) throw new Error(`the desk reserved ${settled.payoutMicros}, the app's putPayoutFor says ${owed}`);
    const { desk: state, account: buyer } = await readPutDesk(daveAddress, { rpc });
    const verdict = await checkSettlement(state.history[0], { rpc });
    if (verdict.state !== "match") throw new Error(`the app's settlement check says ${verdict.state}`);
    if (buyer?.claims[0]?.dollars !== owed || buyer.claims[0].collateral !== 0n) throw new Error(`the app reads the buyer's claim as ${JSON.stringify(buyer?.claims, (_k, v) => typeof v === "bigint" ? v.toString() : v)}`);
    const writer = (await readPutDesk(carolAddress, { rpc })).account!;
    const expectedBack = collateral - owed;
    if (writer.claims[0]?.collateral !== expectedBack || writer.claims[0].dollars !== settled.premiumsMicros) throw new Error("the app's writer claim differs from collateral − payout and the premiums");
    const daveBefore = await balance(dollar, daveAddress);
    const carolBefore = await balance(dollar, carolAddress);
    await send("put claim (buyer)", dave, putDeskCalls.claim(1));
    await send("put claim (writer)", carol, putDeskCalls.claim(1));
    if ((await balance(dollar, daveAddress)) - daveBefore !== owed) throw new Error("the buyer's payout did not arrive");
    if ((await balance(dollar, carolAddress)) - carolBefore !== expectedBack + putPremium) throw new Error("the writer's collateral and premium did not arrive");
    const dust = await balance(dollar, a.putDesk);
    if (dust > 2n) throw new Error(`the put desk keeps ${dust} micros`);
    return `${lines.join("; ")}; settled on $93 at ${iso(first)} (the later $95 record was refused); the buyer claimed $${formatUnits(owed, 6)} (= the app's putPayoutFor), the writer $${formatUnits(expectedBack, 6)} of collateral and $${formatUnits(putPremium, 6)} of premium; ${dust} micros of dust`;
  });

  // The next Friday's last record (frozen over the weekend), then Saturday after expiry.
  let frozenAt = 0n;
  await check("on the Saturday after expiry both v4 pools charge the closed-market fee away from the frozen NAV and 0.30% back", async () => {
    await travel(weeks.at(11, "19:55") - 1);
    frozenAt = await publish(104n * USD, BigInt(weeks.at(11, "19:55")));
    await send("keeper repeg", keeper, v4.repeg());
    await travel(weeks.at(12, "10:00"));
    const [state] = (await guard.read.sessionStatus()) as readonly number[];
    if (state !== 1) throw new Error(`the guard says state ${state}, not Weekend`);
    const swaps = v4SwapCalls(pins.v4Pool!);
    await send("approve router dUSD", alice, swaps.approveDollars(30n * USD));
    const away = await send("v4 swap (weekend, away)", alice, swaps.swap("buy", 20n * USD, 1n, await deadline()));
    const awayFee = await swapFee(away, pins.v4Pool!.poolId);
    const awayAge = Number((await publicClient.getBlock({ blockNumber: away.blockNumber })).timestamp - frozenAt);
    if (awayFee !== closedMarketFeePips(awayAge)) throw new Error(`v4 away fee ${awayFee}, the app says ${closedMarketFeePips(awayAge)}`);
    const bought = await balance(fund, aliceAddress);
    await send("approve router MAG7", alice, swaps.approveShares(bought));
    const toward = await send("v4 swap (weekend, toward)", alice, swaps.swap("sell", bought / 2n, 1n, await deadline()));
    const towardFee = await swapFee(toward, pins.v4Pool!.poolId);
    if (towardFee !== OPEN_MIN_FEE_PIPS) throw new Error(`v4 toward fee ${towardFee}`);
    // The range pool still sits near Monday's NAV, below Friday's $104: selling moves it away.
    const range = await send("range swap (weekend, away)", alice, v4SwapCalls(pins.rangePool!).swap("sell", bought / 4n, 1n, await deadline()));
    const rangeFee = await swapFee(range, pins.rangePool!.poolId);
    const rangeAge = Number((await publicClient.getBlock({ blockNumber: range.blockNumber })).timestamp - frozenAt);
    if (rangeFee !== closedMarketFeePips(rangeAge)) throw new Error(`range fee ${rangeFee}, the app says ${closedMarketFeePips(rangeAge)}`);
    return `NAV frozen ${(awayAge / 3600).toFixed(2)} h: v4 away ${awayFee} pips (= the app's closedMarketFeePips), toward ${towardFee}; range away ${rangeFee}`;
  });
  await check("settlement waits for the next session: Friday's frozen record cannot settle the epoch", async () => {
    const lines = [
      await reverts("submitLatestSettlement", bob, callDeskCalls.submitLatestSettlement(1), "RecordBeforeExpiry"),
      await reverts("voidEpoch", bob, callDeskCalls.voidEpoch(1), "TooEarlyToVoid"),
    ];
    const epoch = (await desk.read.epoch([1n])) as { expiry: bigint };
    const found = await firstRecordAtOrAfter(rpc, a.registry, Number(epoch.expiry));
    if (found) throw new Error(`the app found a record at ${found.effectiveAt}`);
    return `${lines.join("; ")}; the app finds no record at or after expiry`;
  });
  await check("Monday's first record settles the epoch, and both sides claim", async () => {
    const monday = weeks.at(14, "04:00");
    await travel(monday - 1);
    if (!marketSession(monday * 1000).open) throw new Error("Monday 04:00 is not open");
    const opening = await publish(106n * USD, BigInt(monday));
    const epoch = (await desk.read.epoch([1n])) as { expiry: bigint };
    const found = await firstRecordAtOrAfter(rpc, a.registry, Number(epoch.expiry));
    if (!found || BigInt(found.effectiveAt) !== opening) throw new Error("the app does not find Monday's record");
    await send("submitLatestSettlement", bob, callDeskCalls.submitLatestSettlement(1));
    await travel(monday + 2 * 3_600 + 1);
    await send("settle", bob, callDeskCalls.settle(1));
    const settled = (await desk.read.epoch([1n])) as { settlementNavMicros: bigint; payoutShares: bigint };
    if (settled.settlementNavMicros !== 106n * USD) throw new Error(`settled at ${settled.settlementNavMicros}`);
    const owed = payoutFor(calls, strike, 106n * USD);
    const [bobShares] = (await desk.read.claimable([1n, bobAddress])) as readonly bigint[];
    if (bobShares !== owed) throw new Error(`bob may claim ${bobShares} MAG7, the app's payoutFor says ${owed}`);
    const [aliceShares, aliceDollars] = (await desk.read.claimable([1n, aliceAddress])) as readonly bigint[];
    const bobBefore = await balance(fund, bobAddress);
    await send("claim (buyer)", bob, callDeskCalls.claim(1));
    await send("claim (depositor)", alice, callDeskCalls.claim(1));
    if ((await balance(fund, bobAddress)) - bobBefore !== owed) throw new Error("bob's payout did not arrive");
    if (aliceDollars !== premium) throw new Error(`alice's premium ${aliceDollars}, paid ${premium}`);
    return `settled at $106 on ${iso(opening)}; the buyer claimed ${formatUnits(owed, 6)} MAG7, the depositor ${formatUnits(aliceShares, 6)} MAG7 and $${formatUnits(aliceDollars, 6)} of premium`;
  });
  await check("the app's readers read the deployed stack back from the pins", async () => {
    // The relayer's next in-session record, so the pools have a NAV under an hour old to read.
    await publish(106n * USD, (await chainNow()) + 1n);
    const market = await readPoolMarket({ rpc });
    const v4Pool = (await readV4Pool(pins.v4Pool!, aliceAddress, { rpc })).pool;
    const rangePool = (await readRangePool(pins.rangePool!, aliceAddress, { rpc })).pool;
    const deskState = (await readCallDesk(aliceAddress, { rpc })).desk;
    if (!market || deskState.current?.status !== "settled" || deskState.pendingEpoch !== 2) throw new Error(`desk reads ${deskState.current?.status}, pending ${deskState.pendingEpoch}`);
    const putState = (await readPutDesk(carolAddress, { rpc })).desk;
    if (putState.current?.status !== "settled" || putState.pendingEpoch !== 2) throw new Error(`put desk reads ${putState.current?.status}, pending ${putState.pendingEpoch}`);
    const v4Nav = v4Pool.nav.answer === null ? null : v4Pool.nav.navMicros;
    if (v4Nav !== 106n * USD || rangePool.navMicros !== 106n * USD) throw new Error(`the pools read NAVs ${v4Nav} and ${rangePool.navMicros}`);
    if (v4Pool.session.open !== true) throw new Error(`the v4 pool reads the session as ${JSON.stringify(v4Pool.session)}`);
    return `pool market, v4 pool (NAV $106, session open by its guard), range pool, call desk and put desk (each with epoch 1 settled, epoch 2 pending) read`;
  });
  setTestDeployment(null);

  // 3. What the same deploy costs on Base Sepolia now: the measured gas at the live fees (read only).
  let live: Record<string, string> | { error: string };
  try {
    const sepolia = createPublicClient({ chain: baseSepolia, transport: http(process.env.BASE_SEPOLIA_RPC_URL || "https://sepolia.base.org", { timeout: 15_000 }) });
    const estimate = await estimateCost(sepolia as unknown as PublicClient, planned);
    live = {
      readAt: new Date().toISOString(), transactions: String(estimate.transactions), gas: estimate.gas.toString(), maxFeePerGasWei: estimate.maxFeePerGas.toString(),
      l2: eth(estimate.l2Wei), l1DataFeeUpperBound: estimate.l1Wei === null ? "unavailable" : eth(estimate.l1Wei), total: eth(estimate.totalWei), withMargin: eth(estimate.requiredWei),
      note: "the deploy's own transactions only (Uniswap's PoolManager is not deployed on Base Sepolia); the relayer pays its records apart",
    };
  } catch (error) {
    live = { error: `Base Sepolia was not reachable for the fee read: ${String((error as Error).message).split("\n")[0]}` };
  }

  const journeyTotal = Object.values(journeyGas).reduce((sum, gas) => sum + gas, 0n);
  writePart("sepolia", {
    status: checks.every(c => c.ok) ? "passed" : "failed",
    startedAt, finishedAt: new Date().toISOString(),
    chain: { chainId: 84532, kind: "local Hardhat chain reporting Base Sepolia's chain id", simulatedFrom: iso(weeks.at(0, "09:00")), simulatedTo: iso(await chainNow()), weeks: weeks.monday },
    poolManager: { address: poolManager, source: record.contracts.UniswapV4PoolManager!.source, gasUsed: steps.poolManager?.gasUsed },
    checks,
    gas: {
      deploy: deployGas.toString(),
      deployWithoutPoolManager: (deployGas - BigInt(steps.poolManager?.gasUsed ?? "0")).toString(),
      deployTransactions: deployTxs.length,
      byStep: gasByStep,
      journey: journeyTotal.toString(),
      journeyByAction: Object.fromEntries(Object.entries(journeyGas).map(([label, gas]) => [label, gas.toString()])),
    },
    baseSepoliaEstimate: live,
    record: "onchain/rehearsal/base-sepolia.local.json",
    pins: "onchain/rehearsal/pins.json",
  });
  console.log(`\nrehearsal (Base Sepolia stack) ${checks.every(c => c.ok) ? "passed" : "FAILED"}: ${checks.filter(c => c.ok).length}/${checks.length} checks; deploy ${deployGas} gas in ${deployTxs.length} transactions, journey ${journeyTotal} gas`);
  if ("total" in live) console.log(`Base Sepolia now: ${live.total} (${live.withMargin} with the 50% margin) for the deploy`);
}

async function check(step: string, run: () => Promise<string>) {
  const started = Date.now();
  try {
    const detail = await run();
    checks.push({ step, ok: true, detail, ms: Date.now() - started });
    console.log(`  PASS  ${step}\n        ${detail}`);
  } catch (error) {
    checks.push({ step, ok: false, detail: String((error as Error).message ?? error).split("\n")[0], ms: Date.now() - started });
    console.log(`  FAIL  ${step}\n        ${String((error as Error).message ?? error).split("\n")[0]}`);
    throw error;
  }
}

main().catch(error => {
  if (checks.length) writePart("sepolia", { status: "failed", failedAt: new Date().toISOString(), checks, error: String(error?.message ?? error).split("\n")[0], gas: { byStep: gasByStep } });
  console.error(error);
  process.exitCode = 1;
});
