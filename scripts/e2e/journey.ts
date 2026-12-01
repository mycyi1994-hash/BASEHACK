/**
 * The end-to-end harness's steps (scripts/e2e-sepolia.mjs): a small step runner, the region check,
 * and the journey in its API-only form, which sends the calldata the app itself builds
 * (lib/stocks/fund.ts, lending.ts, liquidity.ts, lib/puts/desk.ts, with the Builder Code suffix the
 * deployment serves) from the test wallet and asserts each result on chain through the RPC, with the
 * app's own readers beside raw reads. The browser mode drives the pages and then runs the same
 * assertions (`expectations` below), so both modes prove the same on-chain facts.
 *
 * A step ends `passed`, `failed`, `blocked` (it could not run for a reason outside the harness: not
 * deployed, the visitor's region, a NAV record over an hour old, an epoch not selling) or `skipped`
 * (a step it needs did not pass). Chain time, not the machine's clock, decides whether a NAV is
 * fresh, so the harness is right on a local chain whose clock was moved as well.
 */
import { attributed } from "../../lib/builder-code";
import { NOT_DEPLOYED, deployment, isDeployed, isFundDeployed } from "../../lib/deployment";
import { putDeskCalls, putPremiumCost, readPutDesk } from "../../lib/puts/desk";
import { readCallDesk, withPremiumSlippage } from "../../lib/calls/desk";
import { readRangePool } from "../../lib/stocks/range-liquidity";
import { fundCalls, fundErrorMessage, poolCalls, readChainTime, readFundAccount, sharesFor, simulateFundCall, waitForFundReceipt, withSlippage, type FundReceipt, type Rpc, type TransactionCall } from "../../lib/stocks/fund";
import { lendingCalls, readLending } from "../../lib/stocks/lending";
import { liquidityCalls, quoteAddLiquidity, readLiquidity } from "../../lib/stocks/liquidity";
import { E2E_CHAIN_ID, type TestWallet } from "./wallet";

export type StepStatus = "passed" | "failed" | "blocked" | "skipped";
export type StepResult = { id: string; title: string; status: StepStatus; detail: string; hashes: string[]; ms: number };
export type Step<Context> = { id: string; title: string; needs?: readonly string[]; run: (context: Context) => Promise<string> };

/** Thrown by a step that cannot run now for a reason that is not a fault of the app or the harness. */
export class Blocked extends Error {}

const oneLine = (error: unknown) => (error instanceof Error ? error.message : String(error)).replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, "[url]").split("\n")[0].slice(0, 400);

/**
 * Runs the steps in order. A step whose `needs` did not all pass is skipped and says which one it
 * waited for; a step that throws `Blocked` is blocked, any other throw is a failure, and the run
 * goes on either way so the report covers every step.
 */
export async function runSteps<Context extends { hashes: string[] }>(steps: readonly Step<Context>[], context: Context, log: (line: string) => void = () => {}, now: () => number = Date.now): Promise<StepResult[]> {
  const results: StepResult[] = [];
  for (const step of steps) {
    const waiting = (step.needs ?? []).find(id => results.find(result => result.id === id)?.status !== "passed");
    const started = now();
    const before = context.hashes.length;
    let status: StepStatus = "passed";
    let detail: string;
    if (waiting) { status = "skipped"; detail = `needs "${waiting}", which did not pass`; }
    else {
      try { detail = await step.run(context); }
      catch (error) { status = error instanceof Blocked ? "blocked" : "failed"; detail = oneLine(error); }
    }
    const result = { id: step.id, title: step.title, status, detail, hashes: context.hashes.slice(before), ms: now() - started };
    results.push(result);
    log(`${{ passed: "ok     ", failed: "FAIL   ", blocked: "BLOCKED", skipped: "skip   " }[status]} ${step.title}: ${detail}`);
  }
  return results;
}

/** Counts, and the process's exit code: 1 if anything failed, 2 if nothing failed but something was blocked, else 0. */
export function summarize(results: readonly StepResult[]) {
  const count = (status: StepStatus) => results.filter(result => result.status === status).length;
  const [passed, failed, blocked, skipped] = [count("passed"), count("failed"), count("blocked"), count("skipped")];
  return { passed, failed, blocked, skipped, exitCode: failed ? 1 : blocked ? 2 : 0 };
}

export type Region = { canTransact: boolean; country: string | null; builderDataSuffix: `0x${string}` | null; text: string };

/**
 * What the deployed app says of this machine's region (GET /api/eligibility, lib/geoblock.ts). The
 * app refuses transacting to the United States and its territories, so from a US host the browser
 * mode cannot go past this, by design; the API-only mode does not use the app's server.
 */
export async function checkRegion(site: string, fetcher: typeof fetch = fetch): Promise<Region> {
  const response = await fetcher(`${site.replace(/\/$/, "")}/api/eligibility`, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(20_000) });
  if (response.status === 451) return { canTransact: false, country: null, builderDataSuffix: null, text: "blocked by region (expected from a US host): the app answered HTTP 451. Run the browser mode from a machine outside the United States, or use E2E_API_ONLY=1." };
  if (!response.ok) throw new Error(`The app's eligibility check answered HTTP ${response.status}.`);
  const body = await response.json() as { status?: unknown; country?: unknown; canTransact?: unknown; builderDataSuffix?: unknown };
  const country = typeof body.country === "string" ? body.country : null;
  const suffix = typeof body.builderDataSuffix === "string" && /^0x([0-9a-f]{2})+$/i.test(body.builderDataSuffix) ? body.builderDataSuffix as `0x${string}` : null;
  if (body.canTransact === false || body.status === "blocked") {
    return { canTransact: false, country, builderDataSuffix: suffix, text: `blocked by region (expected from a US host): Cloudflare places this machine in ${country ?? "a blocked country"}, where the app offers no transactions. Run the browser mode from a machine outside the United States, or use E2E_API_ONLY=1.` };
  }
  return { canTransact: true, country, builderDataSuffix: suffix, text: country ? `the app allows transacting from ${country}` : "the app does not know this machine's country and asks for the attestation" };
}

/* ------------------------------------------------------------------ the journey */

const USD = 1_000_000n;
const SHARE = 1_000_000n;
const dollars = (micros: bigint) => `$${(Number(micros) / 1e6).toFixed(2)}`;
const shares = (micros: bigint) => `${(Number(micros) / 1e6).toFixed(6)} MAG7`;

export type JourneyAmounts = { investMicros: bigint; collateralBps: bigint; liquidityDollarsMicros: bigint; putCollateralMicros: bigint; putsMicros: bigint };
export const DEFAULT_AMOUNTS: JourneyAmounts = { investMicros: 200n * USD, collateralBps: 5_000n, liquidityDollarsMicros: 20n * USD, putCollateralMicros: 200n * USD, putsMicros: SHARE / 2n };

export type JourneyContext = {
  rpc: Rpc;
  wallet: TestWallet;
  /** The Builder Code suffix the deployment serves, appended to calldata as the app's wallet flows do; null for none. */
  suffix: `0x${string}` | null;
  amounts: JourneyAmounts;
  hashes: string[];
  /** Least test ETH the wallet needs to start. */
  minGasWei: bigint;
  /** Start a put epoch when one can be started (it locks every writer's pending deposit for a week); off unless asked. */
  startEpoch: boolean;
  receiptTimeoutMs: number;
};

/** Sends one of the app's calls from the test wallet, as a wallet would after the page asked: dry-run, send, receipt. */
export async function sendCall(context: JourneyContext, label: string, call: TransactionCall): Promise<FundReceipt> {
  const request = attributed(call, context.suffix);
  try {
    await simulateFundCall(context.wallet.address, request, { rpc: context.rpc });
  } catch (error) {
    throw new Error(`${label} would revert: ${fundErrorMessage(error)}`);
  }
  const hash = await context.wallet.request({ method: "eth_sendTransaction", params: [{ from: context.wallet.address, to: request.to, data: request.data }] }) as string;
  context.hashes.push(hash);
  const receipt = await waitForFundReceipt(hash, { rpc: context.rpc, timeoutMs: context.receiptTimeoutMs });
  if (receipt.status !== "success") throw new Error(`${label} reverted on chain: ${hash}`);
  return receipt;
}

/** The NAV the fund accepts now, or `Blocked` with why not (older than an hour on chain time, or none yet). */
async function freshNav(context: JourneyContext): Promise<bigint> {
  const account = await readFundAccount(context.wallet.address, { rpc: context.rpc });
  if (account.nav.navMicros === null) throw new Blocked(`the fund has no NAV it accepts now: ${account.nav.reason} (records are taken only in the US session; run it then)`);
  return account.nav.navMicros;
}

/**
 * What must hold on chain after each part of the journey, whoever sent the transactions: the
 * API-only steps below and the browser mode both end in these.
 */
export const expectations = {
  async claimed(context: JourneyContext, before: bigint): Promise<string> {
    const { dollarsMicros } = await readFundAccount(context.wallet.address, { rpc: context.rpc });
    if (dollarsMicros <= before) throw new Error(`the wallet's demo dollars did not rise: ${dollars(before)} before, ${dollars(dollarsMicros)} now`);
    return `the wallet holds ${dollars(dollarsMicros)} in demo dollars`;
  },
  async invested(context: JourneyContext, before: { sharesMicros: bigint; dollarsMicros: bigint }, minShares: bigint): Promise<string> {
    const after = await readFundAccount(context.wallet.address, { rpc: context.rpc });
    const got = after.sharesMicros - before.sharesMicros;
    if (got < minShares) throw new Error(`MAG7 rose by ${shares(got)}, under the ${shares(minShares)} the order accepts`);
    if (after.dollarsMicros >= before.dollarsMicros) throw new Error("no demo dollars left the wallet");
    return `${dollars(before.dollarsMicros - after.dollarsMicros)} bought ${shares(got)}`;
  },
  async redeemed(context: JourneyContext, before: { sharesMicros: bigint; dollarsMicros: bigint }, burned: bigint): Promise<string> {
    const after = await readFundAccount(context.wallet.address, { rpc: context.rpc });
    if (before.sharesMicros - after.sharesMicros !== burned) throw new Error(`MAG7 fell by ${shares(before.sharesMicros - after.sharesMicros)}, not ${shares(burned)}`);
    if (after.dollarsMicros <= before.dollarsMicros) throw new Error("no demo dollars came back");
    return `${shares(burned)} redeemed for ${dollars(after.dollarsMicros - before.dollarsMicros)}`;
  },
  async borrowed(context: JourneyContext, collateral: bigint, amount: bigint): Promise<string> {
    const { account } = await readLending(context.wallet.address, { rpc: context.rpc });
    if (!account || account.collateralMicros < collateral) throw new Error(`the market holds ${shares(account?.collateralMicros ?? 0n)} of collateral, under ${shares(collateral)}`);
    if (account.debtMicros < amount) throw new Error(`the debt is ${dollars(account.debtMicros)}, under the ${dollars(amount)} borrowed`);
    return `${shares(account.collateralMicros)} posted, ${dollars(account.debtMicros)} owed`;
  },
  /**
   * Liquidity went in: MAG7-LP of the constant-product pool rose, or (the Pools page's default plans
   * open positions in the range pool) the wallet has more open range positions than `positionsBefore`.
   */
  async liquidityAdded(context: JourneyContext, lpBefore: bigint, positionsBefore: number | null = null): Promise<string> {
    const { account } = await readLiquidity(context.wallet.address, { rpc: context.rpc });
    if (account && account.lpMicros > lpBefore) return `${account.lpMicros - lpBefore} MAG7-LP minted`;
    const range = deployment().rangePool;
    if (positionsBefore !== null && range) {
      const positions = (await readRangePool(range, context.wallet.address, { rpc: context.rpc })).account?.positions ?? [];
      if (positions.length > positionsBefore) return `range position #${positions[positions.length - 1].id} opened (the wallet has ${positions.length} open, ${positionsBefore} before)`;
      throw new Error(`neither the wallet's LP tokens nor its open range positions (${positions.length}) rose`);
    }
    throw new Error("the wallet's LP tokens did not rise");
  },
  async putsWritten(context: JourneyContext, before: bigint, deposit: bigint): Promise<string> {
    const { account, desk } = await readPutDesk(context.wallet.address, { rpc: context.rpc });
    if (!account || account.pendingDeposit - before !== deposit) throw new Error(`the pending deposit rose by ${dollars((account?.pendingDeposit ?? 0n) - before)}, not ${dollars(deposit)}`);
    return `${dollars(deposit)} of collateral deposited for put epoch ${desk.pendingEpoch}`;
  },
  async callsWritten(context: JourneyContext, before: bigint, deposit: bigint): Promise<string> {
    const { account, desk } = await readCallDesk(context.wallet.address, { rpc: context.rpc });
    if (!account || account.pendingDeposit - before !== deposit) throw new Error(`the pending deposit rose by ${shares((account?.pendingDeposit ?? 0n) - before)}, not ${shares(deposit)}`);
    return `${shares(deposit)} deposited for call epoch ${desk.pendingEpoch}`;
  },
  async callsBought(context: JourneyContext, before: bigint, bought: bigint): Promise<string> {
    const { account } = await readCallDesk(context.wallet.address, { rpc: context.rpc });
    if (!account || account.currentCalls - before !== bought) throw new Error(`the wallet's calls rose by ${shares((account?.currentCalls ?? 0n) - before)}, not ${shares(bought)}`);
    return `the wallet holds calls on ${shares(account.currentCalls)}`;
  },
  async putsBought(context: JourneyContext, before: bigint, bought: bigint): Promise<string> {
    const { account } = await readPutDesk(context.wallet.address, { rpc: context.rpc });
    if (!account || account.currentPuts - before !== bought) throw new Error(`the wallet's puts rose by ${shares((account?.currentPuts ?? 0n) - before)}, not ${shares(bought)}`);
    return `the wallet holds puts on ${shares(account.currentPuts)}`;
  },
};

/** The checks both modes start with: the right chain, a deployed stack with code at every pin, test ETH. */
export const preflightSteps: Step<JourneyContext>[] = [
  { id: "chain", title: "the RPC is Base Sepolia and the test wallet has test ETH", run: async context => {
    const chainId = Number(BigInt(await context.rpc("eth_chainId", []) as string));
    if (chainId !== E2E_CHAIN_ID) throw new Error(`the RPC reports chain ${chainId}; the harness runs on Base Sepolia (${E2E_CHAIN_ID}) only`);
    const balance = BigInt(await context.rpc("eth_getBalance", [context.wallet.address, "latest"]) as string);
    if (balance < context.minGasWei) throw new Blocked(`the test wallet ${context.wallet.address} holds ${Number(balance) / 1e18} test ETH: send it at least ${Number(context.minGasWei) / 1e18}`);
    return `chain ${chainId}; ${context.wallet.address} holds ${(Number(balance) / 1e18).toFixed(6)} test ETH`;
  } },
  { id: "deployed", title: "the contracts the app pins are deployed", needs: ["chain"], run: async context => {
    if (!isFundDeployed() || !isDeployed("pool", "lending", "putDesk")) throw new Blocked(`${NOT_DEPLOYED}: the app this harness is checked out with pins no contracts, so there is nothing to transact with`);
    const pins = deployment();
    const named = { registry: pins.registry!, dollar: pins.dollar!, fund: pins.fund!, pool: pins.pool!, lending: pins.lending!, putDesk: pins.putDesk! };
    for (const [name, address] of Object.entries(named)) {
      const code = await context.rpc("eth_getCode", [address, "latest"]) as string;
      if (!code || code === "0x") throw new Error(`the app pins ${name} at ${address}, but there is no contract there on this chain`);
    }
    return `${Object.keys(named).length} pinned contracts have code`;
  } },
];

/**
 * The journey with the app's own calldata, sent straight to the chain: claim, invest, the app's
 * reading of the wallet, redeem part, collateral and a loan, liquidity, write a put, buy a put.
 */
export const apiSteps: Step<JourneyContext>[] = [
  ...preflightSteps,
  { id: "claim", title: "claim demo dollars", needs: ["deployed"], run: async context => {
    const account = await readFundAccount(context.wallet.address, { rpc: context.rpc });
    const needed = context.amounts.investMicros + context.amounts.liquidityDollarsMicros + context.amounts.putCollateralMicros + 50n * USD;
    const now = await readChainTime({ rpc: context.rpc });
    if (account.nextClaimAt > now) {
      if (account.dollarsMicros >= needed) return `already claimed today; the wallet holds ${dollars(account.dollarsMicros)}`;
      throw new Blocked(`the wallet holds ${dollars(account.dollarsMicros)}, under the ${dollars(needed)} the journey uses, and can claim again at ${new Date(account.nextClaimAt * 1000).toISOString()}`);
    }
    await sendCall(context, "claim", fundCalls.claim());
    return expectations.claimed(context, account.dollarsMicros);
  } },
  { id: "invest", title: "invest at the fund", needs: ["claim"], run: async context => {
    const nav = await freshNav(context);
    const before = await readFundAccount(context.wallet.address, { rpc: context.rpc });
    const amount = context.amounts.investMicros;
    const minShares = withSlippage(sharesFor(amount, nav));
    // An exact approval, as the app asks for.
    await sendCall(context, "approve demo dollars to the fund", fundCalls.approve(amount));
    await sendCall(context, "invest", fundCalls.invest(amount, minShares));
    return expectations.invested(context, before, minShares);
  } },
  { id: "portfolio", title: "the app's reader shows the same balances as the chain", needs: ["invest"], run: async context => {
    const account = await readFundAccount(context.wallet.address, { rpc: context.rpc });
    const word = context.wallet.address.slice(2).padStart(64, "0");
    const raw = BigInt(await context.rpc("eth_call", [{ to: deployment().fund, data: `0x70a08231${word}` }, `0x${account.block.toString(16)}`]) as string);
    if (raw !== account.sharesMicros) throw new Error(`the app reads ${shares(account.sharesMicros)}, balanceOf says ${shares(raw)}`);
    if (raw === 0n) throw new Error("the wallet holds no MAG7 after investing");
    return `${shares(raw)} by the app's reader and by balanceOf at block ${account.block}`;
  } },
  { id: "redeem", title: "redeem part at the fund", needs: ["invest"], run: async context => {
    const nav = await freshNav(context);
    const before = await readFundAccount(context.wallet.address, { rpc: context.rpc });
    const burn = before.sharesMicros / 4n;
    if (burn === 0n) throw new Error("nothing to redeem");
    await sendCall(context, "redeem", fundCalls.redeem(burn, withSlippage(burn * nav / SHARE)));
    return expectations.redeemed(context, before, burn);
  } },
  { id: "borrow", title: "supply MAG7 as collateral and borrow demo dollars", needs: ["invest"], run: async context => {
    const nav = await freshNav(context);
    const { market, account } = await readLending(context.wallet.address, { rpc: context.rpc });
    if (market.paused) throw new Blocked("the lending market is paused");
    const collateral = account!.sharesMicros * context.amounts.collateralBps / 10_000n;
    // Half of what the collateral allows (the market lends up to 50% of its value).
    const amount = collateral * nav / SHARE / 4n;
    if (amount < 10n * USD) throw new Error(`the loan would be ${dollars(amount)}, under the market's $10 minimum`);
    if (market.cashMicros < amount) throw new Blocked(`the market holds ${dollars(market.cashMicros)} to lend, under ${dollars(amount)}`);
    await sendCall(context, "approve MAG7 to the market", lendingCalls.approveShares(collateral));
    await sendCall(context, "supply collateral", lendingCalls.supplyCollateral(collateral));
    await sendCall(context, "borrow", lendingCalls.borrow(amount));
    return expectations.borrowed(context, (account!.collateralMicros) + collateral, account!.debtMicros + amount);
  } },
  { id: "liquidity", title: "add liquidity to the MAG7/dUSD pool", needs: ["invest"], run: async context => {
    const { pool, account } = await readLiquidity(context.wallet.address, { rpc: context.rpc });
    const wantDollars = context.amounts.liquidityDollarsMicros;
    const wantShares = pool.dollarsMicros > 0n ? wantDollars * pool.sharesMicros / pool.dollarsMicros : 0n;
    const quote = quoteAddLiquidity(wantShares < account!.sharesMicros ? wantShares : account!.sharesMicros, wantDollars, pool);
    if (!quote) throw new Blocked("the pool would refuse this deposit (it has no reserves yet, or the wallet has no MAG7 left)");
    const deadline = await readChainTime({ rpc: context.rpc }) + 900;
    await sendCall(context, "approve MAG7 to the pool", poolCalls.approveShares(quote.sharesMicros));
    await sendCall(context, "approve demo dollars to the pool", poolCalls.approveDollars(quote.dollarsMicros));
    await sendCall(context, "add liquidity", liquidityCalls.add(quote.sharesMicros, quote.dollarsMicros, withSlippage(quote.sharesMicros), withSlippage(quote.dollarsMicros), deadline));
    return expectations.liquidityAdded(context, account!.lpMicros);
  } },
  { id: "put-write", title: "write puts: deposit demo dollars as collateral for the next epoch", needs: ["claim"], run: async context => {
    const { account } = await readPutDesk(context.wallet.address, { rpc: context.rpc });
    const deposit = context.amounts.putCollateralMicros;
    await sendCall(context, "approve demo dollars to the put desk", putDeskCalls.approveDollars(deposit));
    await sendCall(context, "deposit", putDeskCalls.deposit(deposit));
    return expectations.putsWritten(context, account!.pendingDeposit, deposit);
  } },
  { id: "put-buy", title: "buy a put from the epoch on sale", needs: ["claim"], run: async context => {
    let read = await readPutDesk(context.wallet.address, { rpc: context.rpc });
    const final = !read.desk.current || read.desk.current.status === "settled" || read.desk.current.status === "voided";
    if (final && read.desk.pendingCollateral > 0n && context.startEpoch) {
      await freshNav(context);
      await sendCall(context, "start the put epoch", putDeskCalls.startEpoch());
      read = await readPutDesk(context.wallet.address, { rpc: context.rpc });
    }
    const quote = read.desk.quote;
    if (!quote || quote.perShareMicros === null) {
      throw new Blocked(`no put is on sale now: ${quote && "reason" in quote ? quote.reason : final ? "no epoch is live (anyone can start one in the US session; E2E_START_EPOCH=1 lets this harness do it)" : "the desk gives no quote"}`);
    }
    const size = context.amounts.putsMicros;
    const maxCost = withPremiumSlippage(putPremiumCost(size, quote.perShareMicros));
    await sendCall(context, "approve the premium to the put desk", putDeskCalls.approveDollars(maxCost));
    await sendCall(context, "buy puts", putDeskCalls.buyPuts(size, maxCost));
    return expectations.putsBought(context, read.account!.currentPuts, size);
  } },
];
