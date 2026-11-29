/**
 * The whole Base Sepolia stack in one resumable run, shared by `npm run deploy:sepolia` (Base Sepolia)
 * and `npm run rehearse` (a local Hardhat chain). Order:
 *
 *   GrabitNavRegistry (administrator ADMIN, publisher RELAYER) → GrabitDemoDollar → GrabitBasketFund
 *   (MAG7) → dUSD minter = fund → GrabitNavFeed → GrabitSessionGuard(feed) → GrabitLendingMarket
 *   (paused) → GrabitCallDesk → GrabitPutDesk → Uniswap v4 PoolManager (Uniswap's own on Base Sepolia, checked on
 *   chain; deployed from v4-core's artifact only on a local chain) → GrabitMag7Pool +
 *   GrabitNavArbitrage → [a NAV record under 30 minutes old] → seed the pool at the NAV →
 *   GrabitRwaLiquidityHook (CREATE2, with the guard) + GrabitV4Router → seed → GrabitRangeLiquidityHook
 *   (CREATE2, with the guard) + GrabitRangeArbitrage → seed one position of each shape → unpause the
 *   lending market → supply its first demo dollars → read every wiring back.
 *
 * Every transaction is a step with an id. Its hash is written to the record the moment it is sent
 * and its receipt when it lands, so a run that stops anywhere resumes where it stopped: a step
 * already done is skipped, a sent one is looked up (and sent again only if it never landed), and a
 * contract already recorded is reused after its code is checked. Every transaction carries its own
 * nonce and gas limit, because a node behind the load-balanced public RPC can lag the last receipt.
 *
 * Seeding uses one claim of 10,000 demo dollars (the demo dollar allows one a day): $4,000 into the
 * MAG7/dUSD pool, $3,000 into the v4 pool, $1,800 into the range pool and $1,000 lent out. Demo
 * dollars and MAG7 have no value.
 */
import { execSync } from "node:child_process";
import { contractsHash } from "./_operator";
import type { HardhatRuntimeEnvironment } from "hardhat/types";
import {
  concat, encodeDeployData, encodeFunctionData, getAddress, parseEventLogs,
  type Abi, type Address, type Hash, type Hex, type PublicClient, type TransactionReceipt, type WalletClient,
} from "viem";
import { productKey } from "../../relayer/src/ids";
import type { Deployment, StepRecord } from "./_deployment";
import { CREATE2_PROXY, RWA_HOOK_FLAGS, isPoolManagerCode, mineSalt, poolManagerArtifact, readSlot0 } from "./_v4";
import type { PlannedTx } from "./_gas";

export const PRODUCT_ID = "mag7";
export const FUND_NAME = "Grabit MAG7 Basket";
export const FUND_SYMBOL = "MAG7";
export const FEED_DESCRIPTION = "MAG7 / USD";
export const LP_NAME = "Grabit MAG7-dUSD v4 LP";
export const LP_SYMBOL = "MAG7-V4LP";
/** The call desk's terms (CALL_DESK_TERMS in lib/calls/desk.ts): strike +2%, 30% volatility, 4% rate. */
export const DESK_TERMS = { strikeBps: 200n, volatilityWad: 300_000_000_000_000_000n, rateWad: 40_000_000_000_000_000n } as const;
/** The put desk's terms (PUT_DESK_TERMS in lib/puts/desk.ts): strike −2%, 30% volatility, 4% rate. */
export const PUT_DESK_TERMS = { strikeBps: 200n, volatilityWad: 300_000_000_000_000_000n, rateWad: 40_000_000_000_000_000n } as const;

/**
 * Uniswap's v4 PoolManager on Base Sepolia: docs.uniswap.org/contracts/v4/deployments, section
 * "Base Sepolia: 84532" (read 28 Nov 2026). Its runtime code over sepolia.base.org matched v4-core
 * 1.0.2's PoolManager apart from its immutable (isPoolManagerCode) on the same day; the deploy checks
 * both again at run time and refuses without them.
 */
export const BASE_SEPOLIA_POOL_MANAGER: Address = "0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408";
export const POOL_MANAGER_SOURCE = "docs.uniswap.org/contracts/v4/deployments (Base Sepolia: 84532, PoolManager)";
/** Multicall3, which the app's batched reads rely on; the same address on every chain that has it. */
export const MULTICALL3: Address = "0xcA11bde05977b3631167028862bE2a173976CA11";

const USD = 1_000_000n;
const ONE_SHARE = 1_000_000n;
/** One claim of the demo dollar. */
export const CLAIM_DOLLARS = 10_000n * USD;
export const SEED = {
  poolInvest: 2_000n * USD,
  poolDollars: 2_000n * USD,
  v4Invest: 1_500n * USD,
  v4Dollars: 1_500n * USD,
  /** Per range position and side, for each of the three shapes. */
  rangeSide: 300n * USD,
  lendingSupply: 1_000n * USD,
} as const;
const RANGE_SHAPES = [{ id: "spot", shape: 0 }, { id: "curve", shape: 1 }, { id: "bidask", shape: 2 }] as const;
// Each seed position: bins of 20 ticks (0.2%), ten either side, as scripts/deploy-range.ts seeds it.
const SEED_BIN_TICKS = 20;
const SEED_BINS = 10;
const SEED_TICK_SLACK = 10;
/** A record older than this is refreshed before a step that prices at the NAV (the hooks and the fund allow an hour). */
export const NAV_MAX_AGE_SECONDS = 1_800n;

/**
 * Gas limits, at least 1.3× what `npm run rehearse` measured for each transaction (the rehearsal
 * fails if one comes closer). Deploys through a lagging node cannot rely on eth_estimateGas.
 */
/** GrabitSessionGuard.SessionMode: which hours a guard counts as open, fixed at its deployment. */
export const SESSION_MODE = { Extended: 0, FeedHours: 1 } as const;

export const GAS = {
  registry: 1_400_000n, dollar: 1_400_000n, fund: 2_400_000n, minter: 80_000n, feed: 1_100_000n, guard: 2_400_000n,
  lending: 2_600_000n, callDesk: 3_400_000n, putDesk: 3_400_000n, poolManager: 7_000_000n, pool: 2_000_000n, arbitrage: 1_500_000n,
  claim: 120_000n, approve: 80_000n, invest: 250_000n, addLiquidity: 350_000n,
  v4Hook: 7_500_000n, router: 1_500_000n, v4Deposit: 900_000n,
  rangeHook: 7_500_000n, rangeArbitrage: 2_500_000n, rangeOpen: 4_500_000n,
  unpause: 80_000n, supply: 200_000n,
} as const;

export class StopAfterError extends Error {
  constructor(readonly step: string) {
    super(`stopped after step ${step} (rehearsal of an interrupted run)`);
    this.name = "StopAfterError";
  }
}

/** A step that cannot go on until something outside the script happens (a NAV record). */
export class PausedError extends Error {
  constructor(message: string, readonly step: string) {
    super(message);
    this.name = "PausedError";
  }
}

type Artifact = { abi: Abi; bytecode: Hex };

export interface StackOptions {
  hre: HardhatRuntimeEnvironment;
  publicClient: PublicClient;
  /** The deployer, which is also every contract's administrator. */
  admin: WalletClient;
  record: Deployment;
  save: (record: Deployment) => void;
  log: (line: string) => void;
  /** Base Sepolia: retry reads and wait for code, since the public RPC is load-balanced. */
  live: boolean;
  /** Uniswap's PoolManager at `address`, checked on chain; or a new one from v4-core's artifact (local chains only). */
  poolManager: { mode: "official"; address: Address; source: string } | { mode: "deploy"; owner: Address };
  /** Called when the latest NAV record is older than NAV_MAX_AGE_SECONDS: make a fresh one exist, or throw PausedError. */
  freshNav: (context: { registry: Address; productKey: Hex; ageSeconds: bigint | null; step: string }) => Promise<void>;
  /** Rehearsal only: stop (StopAfterError) once this step is done. */
  stopAfter?: string;
}

/** The record a first run starts from. */
export function newRecord(options: { chainId: number; network: string; explorer: string; admin: Address; relayer: Address; keeper: Address | null; faucet: Address | null }): Deployment {
  return {
    chainId: options.chainId,
    network: options.network,
    explorer: options.explorer,
    deployedAt: new Date().toISOString(),
    admin: getAddress(options.admin),
    relayer: getAddress(options.relayer),
    keeper: options.keeper ? getAddress(options.keeper) : null,
    faucet: options.faucet ? getAddress(options.faucet) : null,
    source: gitSource(),
    steps: {},
    contracts: {} as Deployment["contracts"],
  };
}

/**
 * The commit the contracts are built from, whether the tree has changes, and the SHA-256 of the
 * contract sources as they are now (contractsHash), so a resumed deployment can tell whether it is
 * still building from the sources it started with.
 */
export function gitSource(): { commit: string; dirty: boolean; contracts: string } {
  const contracts = contractsHash();
  try {
    const commit = execSync("git rev-parse HEAD", { encoding: "utf8" }).trim();
    const dirty = execSync("git status --porcelain -- ../contracts .", { encoding: "utf8", cwd: __dirname }).trim() !== "";
    return { commit, dirty, contracts };
  } catch {
    return { commit: "unknown", dirty: true, contracts };
  }
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Sends, records and resumes the stack's transactions. */
export class Runner {
  private nonce: number | null = null;
  private readonly artifacts = new Map<string, Artifact>();
  /** Transactions this run sent (not the ones it skipped). */
  readonly sent: Array<{ id: string; label: string; gasUsed: bigint }> = [];
  readonly skipped: string[] = [];
  /** Steps an earlier run sent without recording the receipt, found by their hash and not sent again. */
  readonly recovered: string[] = [];

  constructor(readonly o: StackOptions) {}

  get steps(): Record<string, StepRecord> {
    return (this.o.record.steps ??= {});
  }

  get account(): Address {
    return this.o.admin.account!.address;
  }

  save() {
    this.o.save(this.o.record);
  }

  async artifact(name: string): Promise<Artifact> {
    let artifact = this.artifacts.get(name);
    if (!artifact) {
      const read = await this.o.hre.artifacts.readArtifact(name);
      artifact = { abi: read.abi as Abi, bytecode: read.bytecode as Hex };
      this.artifacts.set(name, artifact);
    }
    return artifact;
  }

  done(id: string): boolean {
    return this.steps[id]?.status === "done";
  }

  data(id: string, key: string): string {
    const value = this.steps[id]?.data?.[key];
    if (value === undefined) throw new Error(`Step ${id} recorded no ${key}.`);
    return value;
  }

  private async nextNonce(): Promise<number> {
    if (this.nonce === null) this.nonce = await this.o.publicClient.getTransactionCount({ address: this.account, blockTag: "pending" });
    return this.nonce++;
  }

  /** Reads a view, retrying on a live chain while a lagging node errors or answers something else. */
  async read<T>(address: Address, contract: string, functionName: string, args: readonly unknown[] = [], options: { blockNumber?: bigint; until?: (value: T) => boolean } = {}): Promise<T> {
    const { abi } = await this.artifact(contract);
    const attempts = this.o.live ? 15 : 1;
    let last: T | undefined;
    let lastError: unknown;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      try {
        last = (await this.o.publicClient.readContract({ address, abi, functionName: functionName as never, args: args as never, blockNumber: options.blockNumber })) as T;
        if (!options.until || options.until(last)) return last;
      } catch (error) {
        lastError = error;
      }
      if (attempt < attempts - 1) await sleep(1_000);
    }
    if (last !== undefined) return last;
    throw lastError;
  }

  async waitForCode(address: Address) {
    for (let attempt = 0; attempt < (this.o.live ? 30 : 1); attempt += 1) {
      const code = await this.o.publicClient.getCode({ address });
      if (code && code !== "0x") return;
      await sleep(1_000);
    }
    throw new Error(`No code at ${address}.`);
  }

  private async receiptOf(hash: Hash): Promise<TransactionReceipt | null> {
    try {
      return await this.o.publicClient.getTransactionReceipt({ hash });
    } catch {
      return null;
    }
  }

  /**
   * One transaction as step `id`: skipped when done; otherwise sent with its own nonce and `gas`, its
   * hash recorded at once and its receipt when it lands. `landed` says whether an earlier run's
   * transaction took effect though its receipt cannot be found (a contract at a CREATE2 address).
   */
  async tx(
    id: string,
    label: string,
    gas: bigint,
    send: (options: { nonce: number; gas: bigint }) => Promise<Hash>,
    extra: { data?: (receipt: TransactionReceipt) => Promise<Record<string, string>> | Record<string, string>; landed?: () => Promise<boolean> } = {},
  ): Promise<StepRecord> {
    const prior = this.steps[id];
    if (prior?.status === "done") {
      this.skipped.push(id);
      this.o.log(`  skip  ${label.padEnd(34)} (done in ${prior.hash ?? "an earlier run"})`);
      return prior;
    }
    let receipt: TransactionReceipt | null = null;
    let recovered = false;
    if (prior?.status === "sent" && prior.hash) {
      // An earlier run sent this and stopped before its receipt: find what became of it.
      this.o.log(`  look  ${label.padEnd(34)} ${prior.hash} (sent by an earlier run)`);
      receipt = await this.receiptOf(prior.hash as Hash);
      if (!receipt) {
        const pending = await this.o.publicClient.getTransaction({ hash: prior.hash as Hash }).catch(() => null);
        if (pending) receipt = await this.o.publicClient.waitForTransactionReceipt({ hash: prior.hash as Hash, timeout: 300_000 });
      }
      if (receipt && receipt.status !== "success") receipt = null; // reverted: send it again
      recovered = receipt !== null;
      if (!receipt && extra.landed && (await extra.landed())) {
        this.steps[id] = { ...prior, status: "done", at: new Date().toISOString() };
        this.save();
        return this.steps[id];
      }
      if (!receipt) this.nonce = null;
    }
    if (!receipt) {
      let hash: Hash;
      try {
        hash = await send({ nonce: await this.nextNonce(), gas });
      } catch (error) {
        this.nonce = null;
        throw error;
      }
      this.steps[id] = { status: "sent", label, hash, gasLimit: gas.toString(), at: new Date().toISOString() };
      this.save();
      receipt = await this.o.publicClient.waitForTransactionReceipt({ hash, timeout: this.o.live ? 300_000 : 60_000 });
      if (receipt.status !== "success") {
        this.nonce = null;
        throw new Error(`${label} reverted: ${hash} (step ${id}; rerun to send it again)`);
      }
    }
    const transaction = await this.o.publicClient.getTransaction({ hash: receipt.transactionHash });
    const block = await this.o.publicClient.getBlock({ blockNumber: receipt.blockNumber });
    const l1Fee = (receipt as unknown as { l1Fee?: bigint | null }).l1Fee;
    this.steps[id] = {
      status: "done",
      label,
      hash: receipt.transactionHash,
      block: Number(receipt.blockNumber),
      blockTime: new Date(Number(block.timestamp) * 1000).toISOString(),
      gasUsed: receipt.gasUsed.toString(),
      gasLimit: gas.toString(),
      effectiveGasPrice: receipt.effectiveGasPrice?.toString(),
      ...(l1Fee !== undefined && l1Fee !== null ? { l1Fee: l1Fee.toString() } : {}),
      inputBytes: (transaction.input.length - 2) / 2,
      at: new Date().toISOString(),
      ...(extra.data ? { data: await extra.data(receipt) } : {}),
    };
    this.save();
    if (recovered) this.recovered.push(id);
    else this.sent.push({ id, label, gasUsed: receipt.gasUsed });
    this.o.log(`  ${recovered ? "found" : "sent "} ${label.padEnd(34)} ${receipt.transactionHash}  gas ${receipt.gasUsed}`);
    if (this.o.stopAfter === id) throw new StopAfterError(id);
    return this.steps[id];
  }

  /** Deploys `name` as step `id` (or reuses the address the step recorded) and waits for its code. */
  async deploy(id: string, name: string, args: readonly unknown[], gas: bigint): Promise<{ address: Address; step: StepRecord }> {
    const artifact = await this.artifact(name);
    const step = await this.tx(id, `deploy ${name}`, gas, options =>
      this.o.admin.deployContract({ account: this.o.admin.account!, chain: this.o.admin.chain, abi: artifact.abi, bytecode: artifact.bytecode, args: args as never, ...options }),
    { data: receipt => ({ address: getAddress(receipt.contractAddress!) }) });
    const address = getAddress(step.data!.address) as Address;
    await this.waitForCode(address);
    return { address, step };
  }

  /** Deploys `name` through the CREATE2 proxy at an address whose low bits carry the hook's permissions. */
  async deployHook(id: string, name: string, args: readonly unknown[], gas: bigint): Promise<{ address: Address; salt: Hex; step: StepRecord }> {
    const artifact = await this.artifact(name);
    const initCode = encodeDeployData({ abi: artifact.abi, bytecode: artifact.bytecode, args: args as never });
    const recorded = this.steps[id]?.data;
    const { salt, address } = recorded?.salt ? { salt: recorded.salt as Hex, address: getAddress(recorded.address) as Address } : mineSalt(initCode, RWA_HOOK_FLAGS);
    const hasCode = async () => ((await this.o.publicClient.getCode({ address })) ?? "0x") !== "0x";
    if (!this.steps[id]) {
      // Record the mined address first, so a resumed run looks for the same contract.
      this.steps[id] = { status: "sent", label: `deploy ${name} (CREATE2)`, at: new Date().toISOString(), data: { address, salt } };
      this.save();
    }
    if (!this.done(id) && !this.steps[id].hash && (await hasCode())) {
      // Deployed by a run that stopped before it could record the hash: the code at the mined address is the proof.
      this.steps[id] = { ...this.steps[id], status: "done", at: new Date().toISOString() };
      this.save();
    }
    const step = await this.tx(id, `deploy ${name} (CREATE2)`, gas, options =>
      this.o.admin.sendTransaction({ account: this.o.admin.account!, chain: this.o.admin.chain, to: CREATE2_PROXY, data: concat([salt, initCode]), ...options }),
    { data: () => ({ address, salt }), landed: hasCode });
    await this.waitForCode(address);
    return { address, salt, step };
  }

  /** Calls `functionName` on `address` as step `id`. */
  async call(id: string, label: string, address: Address, contract: string, functionName: string, args: readonly unknown[], gas: bigint, data?: (receipt: TransactionReceipt, abi: Abi) => Record<string, string>) {
    const { abi } = await this.artifact(contract);
    return this.tx(id, label, gas, options =>
      this.o.admin.sendTransaction({ account: this.o.admin.account!, chain: this.o.admin.chain, to: address, data: encodeFunctionData({ abi, functionName: functionName as never, args: args as never }), ...options }),
    data ? { data: receipt => data(receipt, abi) } : {});
  }

  async now(): Promise<bigint> {
    return (await this.o.publicClient.getBlock()).timestamp;
  }
}

/** Every transaction the stack sends, with its gas limit and the size of its input, for the pre-flight estimate. */
export async function plannedTransactions(hre: HardhatRuntimeEnvironment, measured: Record<string, { gasUsed?: string; inputBytes?: number }> = {}): Promise<PlannedTx[]> {
  const size = async (name: string, argsBytes = 320) => ((await hre.artifacts.readArtifact(name)).bytecode.length - 2) / 2 + argsBytes;
  const rows: Array<[string, string, bigint, number]> = [
    ["registry", "deploy GrabitNavRegistry", GAS.registry, await size("GrabitNavRegistry", 64)],
    ["dollar", "deploy GrabitDemoDollar", GAS.dollar, await size("GrabitDemoDollar", 32)],
    ["fund", "deploy GrabitBasketFund", GAS.fund, await size("GrabitBasketFund")],
    ["dollar.minter", "setMinter(fund)", GAS.minter, 36],
    ["feed", "deploy GrabitNavFeed", GAS.feed, await size("GrabitNavFeed", 160)],
    ["sessionGuard", "deploy GrabitSessionGuard", GAS.guard, await size("GrabitSessionGuard", 64)],
    ["lending", "deploy GrabitLendingMarket", GAS.lending, await size("GrabitLendingMarket", 96)],
    ["callDesk", "deploy GrabitCallDesk", GAS.callDesk, await size("GrabitCallDesk", 128)],
    ["putDesk", "deploy GrabitPutDesk", GAS.putDesk, await size("GrabitPutDesk", 128)],
    ["pool", "deploy GrabitMag7Pool", GAS.pool, await size("GrabitMag7Pool", 32)],
    ["arbitrage", "deploy GrabitNavArbitrage", GAS.arbitrage, await size("GrabitNavArbitrage", 32)],
    ["seed.claim", "claim 10,000 dUSD", GAS.claim, 4],
    ["seed.approveFund", "approve fund dUSD", GAS.approve, 68],
    ["pool.seed.invest", "invest (pool seed)", GAS.invest, 68],
    ["pool.seed.approveDollar", "approve pool dUSD", GAS.approve, 68],
    ["pool.seed.approveShares", "approve pool MAG7", GAS.approve, 68],
    ["pool.seed.add", "add liquidity at the NAV", GAS.addLiquidity, 164],
    ["v4.hook", "deploy GrabitRwaLiquidityHook (CREATE2)", GAS.v4Hook, await size("GrabitRwaLiquidityHook", 480)],
    ["v4.router", "deploy GrabitV4Router", GAS.router, await size("GrabitV4Router", 32)],
    ["v4.seed.invest", "invest (v4 seed)", GAS.invest, 68],
    ["v4.seed.approveDollar", "approve hook dUSD", GAS.approve, 68],
    ["v4.seed.approveShares", "approve hook MAG7", GAS.approve, 68],
    ["v4.seed.deposit", "first deposit into the v4 pool", GAS.v4Deposit, 100],
    ["range.hook", "deploy GrabitRangeLiquidityHook (CREATE2)", GAS.rangeHook, await size("GrabitRangeLiquidityHook", 192)],
    ["range.arbitrage", "deploy GrabitRangeArbitrage", GAS.rangeArbitrage, await size("GrabitRangeArbitrage", 64)],
    ["range.seed.invest", "invest (range seed)", GAS.invest, 68],
    ["range.seed.approveDollar", "approve range hook dUSD", GAS.approve, 68],
    ["range.seed.approveShares", "approve range hook MAG7", GAS.approve, 68],
    ...RANGE_SHAPES.map(({ id }) => [`range.seed.open.${id}`, `open a ${id} position`, GAS.rangeOpen, 292] as [string, string, bigint, number]),
    ["lending.unpause", "unpause the lending market", GAS.unpause, 4],
    ["lending.seed.approve", "approve lending dUSD", GAS.approve, 68],
    ["lending.seed.supply", "supply the first dUSD", GAS.supply, 36],
  ];
  return rows.map(([id, label, gasLimit, inputBytes]) => ({
    id, label, gasLimit,
    gasUsed: measured[id]?.gasUsed ? BigInt(measured[id].gasUsed!) : undefined,
    inputBytes: measured[id]?.inputBytes ?? inputBytes,
  }));
}

/** The transactions of `planned` the record has not done yet. */
export const remaining = (planned: PlannedTx[], record: Deployment | null) => planned.filter(tx => record?.steps?.[tx.id]?.status !== "done");

/** The latest NAV record's age at the chain's time, or null when there is none. */
export async function navAge(runner: Runner, registry: Address): Promise<bigint | null> {
  const [, , , effectiveAt] = await runner.read<readonly [bigint, bigint, Hex, bigint, bigint]>(registry, "GrabitNavRegistry", "latestNav", [productKey(PRODUCT_ID)]);
  if (effectiveAt === 0n) return null;
  const now = await runner.now();
  return now > effectiveAt ? now - effectiveAt : 0n;
}

/** Runs (or resumes) the whole stack and returns the record. */
export async function runSepoliaStack(o: StackOptions): Promise<{ record: Deployment; runner: Runner }> {
  const r = new Runner(o);
  const { record, log } = o;
  const c = record.contracts;
  const admin = getAddress(r.account);
  if (!same(admin, record.admin)) throw new Error(`The deployer is ${admin}, but the record's administrator is ${record.admin}. Use the same ADMIN_PRIVATE_KEY, or move the record aside to start over.`);
  const relayer = getAddress(record.relayer);
  const key = productKey(PRODUCT_ID);
  const at = () => new Date().toISOString();
  /** Reuses a contract an earlier run (or an older single-step script) recorded, after checking its code. */
  async function recorded(address: string | undefined): Promise<Address | null> {
    if (!address) return null;
    await r.waitForCode(getAddress(address));
    return getAddress(address);
  }

  log("contracts");
  const registry = (await recorded(c.GrabitNavRegistry?.address)) ?? await (async () => {
    const { address, step } = await r.deploy("registry", "GrabitNavRegistry", [admin, relayer], GAS.registry);
    c.GrabitNavRegistry = { address, constructorArgs: [admin, relayer], block: step.block, deploymentTransaction: step.hash };
    r.save();
    return address;
  })();
  const dollar = (await recorded(c.GrabitDemoDollar?.address)) ?? await (async () => {
    const { address } = await r.deploy("dollar", "GrabitDemoDollar", [admin], GAS.dollar);
    c.GrabitDemoDollar = { address, deployedAt: at(), constructorArgs: [admin] };
    r.save();
    return address;
  })();
  const fundArgs = [FUND_NAME, FUND_SYMBOL, dollar, registry, key, admin] as const;
  const fund = (await recorded(c.GrabitBasketFund?.address)) ?? await (async () => {
    const { address } = await r.deploy("fund", "GrabitBasketFund", fundArgs, GAS.fund);
    c.GrabitBasketFund = { address, deployedAt: at(), productId: PRODUCT_ID, name: FUND_NAME, symbol: FUND_SYMBOL, constructorArgs: [...fundArgs] };
    r.save();
    return address;
  })();
  if (!r.done("dollar.minter") && !same(await r.read<Address>(dollar, "GrabitDemoDollar", "minter"), fund)) {
    await r.call("dollar.minter", "setMinter(fund)", dollar, "GrabitDemoDollar", "setMinter", [fund], GAS.minter);
  }
  const feedArgs = [registry, key, FEED_DESCRIPTION] as const;
  const feed = (await recorded(c.GrabitNavFeed?.address)) ?? await (async () => {
    const { address, step } = await r.deploy("feed", "GrabitNavFeed", feedArgs, GAS.feed);
    c.GrabitNavFeed = { address, deployedAt: at(), deploymentTransaction: step.hash!, productId: PRODUCT_ID, description: FEED_DESCRIPTION, constructorArgs: [...feedArgs] };
    r.save();
    return address;
  })();
  const guard = (await recorded(c.GrabitSessionGuard?.address)) ?? await (async () => {
    // Extended (0): US trading hours, the session the pools' closed-market rule and the publisher use.
    const { address, step } = await r.deploy("sessionGuard", "GrabitSessionGuard", [feed, SESSION_MODE.Extended], GAS.guard);
    c.GrabitSessionGuard = { address, deployedAt: at(), deploymentTransaction: step.hash!, constructorArgs: [feed, SESSION_MODE.Extended] };
    r.save();
    return address;
  })();
  if (!same(await r.read<Address>(guard, "GrabitSessionGuard", "feed"), feed)) throw new Error(`The session guard ${guard} wraps another feed than ${feed}.`);
  const lendingArgs = [dollar, fund, admin] as const;
  const lending = (await recorded(c.GrabitLendingMarket?.address)) ?? await (async () => {
    const { address, step } = await r.deploy("lending", "GrabitLendingMarket", lendingArgs, GAS.lending);
    c.GrabitLendingMarket = { address, deployedAt: at(), deploymentTransaction: step.hash, constructorArgs: [...lendingArgs] };
    r.save();
    return address;
  })();
  const deskArgs = [fund, DESK_TERMS.strikeBps, DESK_TERMS.volatilityWad, DESK_TERMS.rateWad] as const;
  const desk = (await recorded(c.GrabitCallDesk?.address)) ?? await (async () => {
    const { address, step } = await r.deploy("callDesk", "GrabitCallDesk", deskArgs, GAS.callDesk);
    c.GrabitCallDesk = { address, deployedAt: at(), deploymentTransaction: step.hash!, block: step.block!, constructorArgs: deskArgs.map(String) };
    r.save();
    return address;
  })();
  const putDeskArgs = [fund, PUT_DESK_TERMS.strikeBps, PUT_DESK_TERMS.volatilityWad, PUT_DESK_TERMS.rateWad] as const;
  const putDesk = (await recorded(c.GrabitPutDesk?.address)) ?? await (async () => {
    const { address, step } = await r.deploy("putDesk", "GrabitPutDesk", putDeskArgs, GAS.putDesk);
    c.GrabitPutDesk = { address, deployedAt: at(), deploymentTransaction: step.hash!, block: step.block!, constructorArgs: putDeskArgs.map(String) };
    r.save();
    return address;
  })();

  // The Uniswap v4 PoolManager: Uniswap's own, checked on chain, or a new one on a local chain.
  let poolManager: Address;
  if (o.poolManager.mode === "official") {
    poolManager = getAddress(o.poolManager.address);
    const code = await o.publicClient.getCode({ address: poolManager });
    if (!code || code === "0x") throw new Error(`No code at the Uniswap v4 PoolManager ${poolManager} (${o.poolManager.source}). Refusing to deploy the v4 pools.`);
    if (!isPoolManagerCode(code)) throw new Error(`The code at ${poolManager} is not v4-core 1.0.2's PoolManager, which the hooks are built against. Refusing to deploy the v4 pools.`);
    if (!c.UniswapV4PoolManager) {
      c.UniswapV4PoolManager = { address: poolManager, deployedAt: at(), source: o.poolManager.source, constructorArgs: [], codeMatchesV4Core: true, checkedAt: at() };
      r.save();
    }
    log(`  ok    Uniswap v4 PoolManager ${poolManager}: code matches v4-core 1.0.2 (${o.poolManager.source})`);
  } else {
    const owner = o.poolManager.owner;
    poolManager = (await recorded(c.UniswapV4PoolManager?.address)) ?? await (async () => {
      const pm = poolManagerArtifact();
      const step = await r.tx("poolManager", "deploy PoolManager (v4-core 1.0.2)", GAS.poolManager, options =>
        o.admin.deployContract({ account: o.admin.account!, chain: o.admin.chain, abi: pm.abi, bytecode: pm.bytecode, args: [owner], ...options }),
      { data: receipt => ({ address: getAddress(receipt.contractAddress!) }) });
      const address = getAddress(step.data!.address);
      c.UniswapV4PoolManager = { address, deployedAt: at(), deploymentTransaction: step.hash, source: "@uniswap/v4-core 1.0.2 out/PoolManager.sol, deployed on a local chain by the rehearsal", constructorArgs: [owner] };
      r.save();
      return address;
    })();
  }
  if (((await o.publicClient.getCode({ address: CREATE2_PROXY })) ?? "0x") === "0x") throw new Error(`No CREATE2 proxy at ${CREATE2_PROXY}; the hooks cannot be deployed at an address carrying their permissions.`);

  const pool = (await recorded(c.GrabitMag7Pool?.address)) ?? await (async () => {
    const { address, step } = await r.deploy("pool", "GrabitMag7Pool", [fund], GAS.pool);
    c.GrabitMag7Pool = { address, deployedAt: at(), deploymentTransaction: step.hash!, seedTransaction: "", constructorArgs: [fund] };
    r.save();
    return address;
  })();
  const arbitrage = (await recorded(c.GrabitNavArbitrage?.address)) ?? await (async () => {
    const { address, step } = await r.deploy("arbitrage", "GrabitNavArbitrage", [pool], GAS.arbitrage);
    c.GrabitNavArbitrage = { address, deployedAt: at(), deploymentTransaction: step.hash!, constructorArgs: [pool] };
    r.save();
    return address;
  })();

  /** A NAV record under NAV_MAX_AGE_SECONDS old, before a step that prices at the NAV. */
  async function ensureNav(step: string) {
    let age = await navAge(r, registry);
    if (age !== null && age <= NAV_MAX_AGE_SECONDS) return;
    await o.freshNav({ registry, productKey: key, ageSeconds: age, step });
    age = await navAge(r, registry);
    if (age === null || age > NAV_MAX_AGE_SECONDS) throw new PausedError(`The latest MAG7 NAV record is ${age === null ? "missing" : `${age} s old`}; step ${step} needs one under ${NAV_MAX_AGE_SECONDS} s.`, step);
  }
  const deadline = async () => (await r.now()) + 900n;
  const sharesFrom = (receipt: TransactionReceipt, abi: Abi) => {
    const [event] = parseEventLogs({ abi, logs: receipt.logs, eventName: "Invested" as never }) as unknown as Array<{ args: { shares: bigint; navPerShareMicros: bigint } }>;
    if (!event) throw new Error(`The investment ${receipt.transactionHash} issued no MAG7.`);
    return { shares: event.args.shares.toString(), nav: event.args.navPerShareMicros.toString() };
  };
  const invest = async (id: string, label: string, dollars: bigint) => {
    if (r.done(id)) return BigInt(r.data(id, "shares"));
    const [nav] = await r.read<readonly [bigint, bigint]>(fund, "GrabitBasketFund", "currentNav");
    const step = await r.call(id, label, fund, "GrabitBasketFund", "invest", [dollars, (dollars * ONE_SHARE / nav) * 99n / 100n], GAS.invest, sharesFrom);
    return BigInt(step.data!.shares);
  };
  const assetIsCurrency0 = BigInt(fund) < BigInt(dollar);
  const pair = (shares: bigint, dollars: bigint): [bigint, bigint] => (assetIsCurrency0 ? [shares, dollars] : [dollars, shares]);

  log("seeding (demo dollars and MAG7, no value)");
  const totalInvest = SEED.poolInvest + SEED.v4Invest + 3n * SEED.rangeSide;
  const totalDollars = totalInvest + SEED.poolDollars + SEED.v4Dollars + 3n * SEED.rangeSide + SEED.lendingSupply;
  if (!r.done("seed.claim")) {
    const balance = await r.read<bigint>(dollar, "GrabitDemoDollar", "balanceOf", [admin]);
    const nextClaimAt = await r.read<bigint>(dollar, "GrabitDemoDollar", "nextClaimAt", [admin]);
    if (balance >= totalDollars) {
      log(`  ok    the administrator already holds ${balance / USD} dUSD`);
    } else if (nextClaimAt > (await r.now())) {
      throw new PausedError(`The administrator holds ${balance / USD} dUSD; seeding needs ${totalDollars / USD} and the next claim opens ${new Date(Number(nextClaimAt) * 1000).toISOString()}. Rerun then.`, "seed.claim");
    } else {
      await r.call("seed.claim", "claim 10,000 dUSD", dollar, "GrabitDemoDollar", "claim", [], GAS.claim);
    }
  }
  await r.call("seed.approveFund", "approve fund dUSD", dollar, "GrabitDemoDollar", "approve", [fund, totalInvest], GAS.approve);

  // MAG7/dUSD pool at the NAV.
  if (!r.done("pool.seed.add")) await ensureNav("pool.seed.invest");
  const poolShares = await invest("pool.seed.invest", "invest (pool seed)", SEED.poolInvest);
  const poolNav = BigInt(r.data("pool.seed.invest", "nav"));
  const poolDollars = (poolShares * poolNav) / ONE_SHARE;
  await r.call("pool.seed.approveDollar", "approve pool dUSD", dollar, "GrabitDemoDollar", "approve", [pool, poolDollars], GAS.approve);
  await r.call("pool.seed.approveShares", "approve pool MAG7", fund, "GrabitBasketFund", "approve", [pool, poolShares], GAS.approve);
  if (!r.done("pool.seed.add")) {
    await r.call("pool.seed.add", "add liquidity at the NAV", pool, "GrabitMag7Pool", "addLiquidity", [poolShares, poolDollars, poolShares, poolDollars, await deadline()], GAS.addLiquidity);
    c.GrabitMag7Pool!.seedTransaction = r.steps["pool.seed.add"].hash!;
    r.save();
  }

  // Uniswap v4 pool held at the NAV, with the session guard.
  const hookArgs = [poolManager, fund, dollar, feed, LP_NAME, LP_SYMBOL, guard] as const;
  let hook = c.GrabitRwaLiquidityHook ? getAddress(c.GrabitRwaLiquidityHook.address) : null;
  if (!hook) {
    await ensureNav("v4.hook");
    const deployed = await r.deployHook("v4.hook", "GrabitRwaLiquidityHook", hookArgs, GAS.v4Hook);
    hook = deployed.address;
    c.GrabitRwaLiquidityHook = {
      address: hook, deployedAt: at(), deploymentTransaction: deployed.step.hash!, create2Deployer: CREATE2_PROXY, salt: deployed.salt,
      poolId: await r.read<Hex>(hook, "GrabitRwaLiquidityHook", "poolId", [], { until: value => /^0x[0-9a-f]{64}$/i.test(value) }),
      constructorArgs: [...hookArgs],
    };
    r.save();
  }
  const router = (await recorded(c.GrabitV4Router?.address)) ?? await (async () => {
    const { address, step } = await r.deploy("v4.router", "GrabitV4Router", [poolManager], GAS.router);
    c.GrabitV4Router = { address, deployedAt: at(), deploymentTransaction: step.hash!, constructorArgs: [poolManager] };
    r.save();
    return address;
  })();
  if (!c.GrabitRwaLiquidityHook!.seedTransaction) {
    if (!r.done("v4.seed.deposit")) await ensureNav("v4.seed.invest");
    const shares = await invest("v4.seed.invest", "invest (v4 seed)", SEED.v4Invest);
    await r.call("v4.seed.approveDollar", "approve hook dUSD", dollar, "GrabitDemoDollar", "approve", [hook, SEED.v4Dollars], GAS.approve);
    await r.call("v4.seed.approveShares", "approve hook MAG7", fund, "GrabitBasketFund", "approve", [hook, shares], GAS.approve);
    await ensureNav("v4.seed.deposit");
    await r.call("v4.seed.deposit", "first deposit into the v4 pool", hook, "GrabitRwaLiquidityHook", "deposit", [...pair(shares, SEED.v4Dollars), await deadline()], GAS.v4Deposit);
    c.GrabitRwaLiquidityHook!.seedTransaction = r.steps["v4.seed.deposit"].hash!;
    r.save();
  }

  // The range pool of providers' own positions, with the same guard.
  const rangeArgs = [poolManager, fund, dollar, feed, guard] as const;
  let rangeHook = c.GrabitRangeLiquidityHook ? getAddress(c.GrabitRangeLiquidityHook.address) : null;
  if (!rangeHook) {
    await ensureNav("range.hook");
    const deployed = await r.deployHook("range.hook", "GrabitRangeLiquidityHook", rangeArgs, GAS.rangeHook);
    rangeHook = deployed.address;
    c.GrabitRangeLiquidityHook = {
      address: rangeHook, deployedAt: at(), deploymentTransaction: deployed.step.hash!, create2Deployer: CREATE2_PROXY, salt: deployed.salt,
      poolId: await r.read<Hex>(rangeHook, "GrabitRangeLiquidityHook", "poolId", [], { until: value => /^0x[0-9a-f]{64}$/i.test(value) }),
      constructorArgs: [...rangeArgs],
    };
    r.save();
  }
  const rangeArbitrage = (await recorded(c.GrabitRangeArbitrage?.address)) ?? await (async () => {
    const { address, step } = await r.deploy("range.arbitrage", "GrabitRangeArbitrage", [rangeHook, fund], GAS.rangeArbitrage);
    c.GrabitRangeArbitrage = { address, deployedAt: at(), deploymentTransaction: step.hash!, constructorArgs: [rangeHook, fund] };
    r.save();
    return address;
  })();
  if (!c.GrabitRangeLiquidityHook!.seedTransaction) {
    if (!r.done(`range.seed.open.${RANGE_SHAPES[0].id}`)) await ensureNav("range.seed.invest");
    const shares = await invest("range.seed.invest", "invest (range seed)", 3n * SEED.rangeSide);
    const perPosition = shares / 3n;
    await r.call("range.seed.approveDollar", "approve range hook dUSD", dollar, "GrabitDemoDollar", "approve", [rangeHook, 3n * SEED.rangeSide], GAS.approve);
    await r.call("range.seed.approveShares", "approve range hook MAG7", fund, "GrabitBasketFund", "approve", [rangeHook, perPosition * 3n], GAS.approve);
    const poolId = c.GrabitRangeLiquidityHook!.poolId as Hex;
    for (const { id, shape } of RANGE_SHAPES) {
      const stepId = `range.seed.open.${id}`;
      if (r.done(stepId)) continue;
      await ensureNav(stepId);
      const { tick } = await readSlot0(o.publicClient, poolManager, poolId);
      await r.call(stepId, `open a ${id} position`, rangeHook, "GrabitRangeLiquidityHook", "open",
        [shape, SEED_BIN_TICKS, SEED_BINS, SEED_BINS, ...pair(perPosition, SEED.rangeSide), tick - SEED_TICK_SLACK, tick + SEED_TICK_SLACK, await deadline()], GAS.rangeOpen);
    }
    c.GrabitRangeLiquidityHook!.seedTransaction = r.steps[`range.seed.open.${RANGE_SHAPES[0].id}`].hash!;
    r.save();
  }

  // The lending market: activated, with its first demo dollars to lend.
  if (!r.done("lending.unpause") && (await r.read<boolean>(lending, "GrabitLendingMarket", "paused"))) {
    await r.call("lending.unpause", "unpause the lending market", lending, "GrabitLendingMarket", "unpause", [], GAS.unpause);
    c.GrabitLendingMarket!.activatedAt = at();
    c.GrabitLendingMarket!.unpauseTransaction = r.steps["lending.unpause"].hash;
    r.save();
  }
  await r.call("lending.seed.approve", "approve lending dUSD", dollar, "GrabitDemoDollar", "approve", [lending, SEED.lendingSupply], GAS.approve);
  await r.call("lending.seed.supply", "supply the first dUSD", lending, "GrabitLendingMarket", "supply", [SEED.lendingSupply], GAS.supply);

  log("wiring, read back from the chain");
  const checks = await checkWiring(r, { registry, dollar, fund, feed, guard, lending, desk, putDesk, poolManager, pool, arbitrage, hook, router, rangeHook, rangeArbitrage, admin, relayer, assetIsCurrency0 });
  for (const line of checks) log(`  ok    ${line}`);
  record.completedAt ??= at();
  r.save();
  return { record, runner: r };
}

/** Reads every role and link back from the chain; throws on the first that differs. Returns what it checked. */
export async function checkWiring(r: Runner, a: Record<"registry" | "dollar" | "fund" | "feed" | "guard" | "lending" | "desk" | "putDesk" | "poolManager" | "pool" | "arbitrage" | "hook" | "router" | "rangeHook" | "rangeArbitrage" | "admin" | "relayer", Address> & { assetIsCurrency0: boolean }): Promise<string[]> {
  const key = productKey(PRODUCT_ID);
  const expectations: Array<[string, Address, string, string, string]> = [
    ["registry.administrator", a.registry, "GrabitNavRegistry", "administrator", a.admin],
    ["registry.publisher", a.registry, "GrabitNavRegistry", "publisher", a.relayer],
    ["dollar.administrator", a.dollar, "GrabitDemoDollar", "administrator", a.admin],
    ["dollar.minter", a.dollar, "GrabitDemoDollar", "minter", a.fund],
    ["fund.administrator", a.fund, "GrabitBasketFund", "administrator", a.admin],
    ["fund.dollar", a.fund, "GrabitBasketFund", "dollar", a.dollar],
    ["fund.registry", a.fund, "GrabitBasketFund", "registry", a.registry],
    ["fund.productId", a.fund, "GrabitBasketFund", "productId", key],
    ["feed.registry", a.feed, "GrabitNavFeed", "registry", a.registry],
    ["feed.productId", a.feed, "GrabitNavFeed", "productId", key],
    ["feed.description", a.feed, "GrabitNavFeed", "description", FEED_DESCRIPTION],
    ["sessionGuard.feed", a.guard, "GrabitSessionGuard", "feed", a.feed],
    ["lending.dollar", a.lending, "GrabitLendingMarket", "dollar", a.dollar],
    ["lending.fund", a.lending, "GrabitLendingMarket", "fund", a.fund],
    ["lending.administrator", a.lending, "GrabitLendingMarket", "administrator", a.admin],
    ["lending.paused", a.lending, "GrabitLendingMarket", "paused", "false"],
    ["callDesk.fund", a.desk, "GrabitCallDesk", "fund", a.fund],
    ["callDesk.dollar", a.desk, "GrabitCallDesk", "dollar", a.dollar],
    ["callDesk.registry", a.desk, "GrabitCallDesk", "registry", a.registry],
    ["callDesk.strikeBps", a.desk, "GrabitCallDesk", "strikeBps", String(DESK_TERMS.strikeBps)],
    ["callDesk.volatilityWad", a.desk, "GrabitCallDesk", "volatilityWad", String(DESK_TERMS.volatilityWad)],
    ["callDesk.rateWad", a.desk, "GrabitCallDesk", "rateWad", String(DESK_TERMS.rateWad)],
    ["putDesk.fund", a.putDesk, "GrabitPutDesk", "fund", a.fund],
    ["putDesk.dollar", a.putDesk, "GrabitPutDesk", "dollar", a.dollar],
    ["putDesk.registry", a.putDesk, "GrabitPutDesk", "registry", a.registry],
    ["putDesk.strikeBps", a.putDesk, "GrabitPutDesk", "strikeBps", String(PUT_DESK_TERMS.strikeBps)],
    ["putDesk.volatilityWad", a.putDesk, "GrabitPutDesk", "volatilityWad", String(PUT_DESK_TERMS.volatilityWad)],
    ["putDesk.rateWad", a.putDesk, "GrabitPutDesk", "rateWad", String(PUT_DESK_TERMS.rateWad)],
    ["pool.fund", a.pool, "GrabitMag7Pool", "fund", a.fund],
    ["pool.dollar", a.pool, "GrabitMag7Pool", "dollar", a.dollar],
    ["arbitrage.pool", a.arbitrage, "GrabitNavArbitrage", "pool", a.pool],
    ["arbitrage.fund", a.arbitrage, "GrabitNavArbitrage", "fund", a.fund],
    ["v4Hook.poolManager", a.hook, "GrabitRwaLiquidityHook", "poolManager", a.poolManager],
    ["v4Hook.asset", a.hook, "GrabitRwaLiquidityHook", "asset", a.fund],
    ["v4Hook.dollar", a.hook, "GrabitRwaLiquidityHook", "dollar", a.dollar],
    ["v4Hook.navFeed", a.hook, "GrabitRwaLiquidityHook", "navFeed", a.feed],
    ["v4Hook.sessionGuard", a.hook, "GrabitRwaLiquidityHook", "sessionGuard", a.guard],
    ["router.poolManager", a.router, "GrabitV4Router", "poolManager", a.poolManager],
    ["rangeHook.poolManager", a.rangeHook, "GrabitRangeLiquidityHook", "poolManager", a.poolManager],
    ["rangeHook.navFeed", a.rangeHook, "GrabitRangeLiquidityHook", "navFeed", a.feed],
    ["rangeHook.sessionGuard", a.rangeHook, "GrabitRangeLiquidityHook", "sessionGuard", a.guard],
    ["rangeArbitrage.hook", a.rangeArbitrage, "GrabitRangeArbitrage", "hook", a.rangeHook],
    ["rangeArbitrage.fund", a.rangeArbitrage, "GrabitRangeArbitrage", "fund", a.fund],
  ];
  const lines: string[] = [];
  for (const [label, address, contract, functionName, expected] of expectations) {
    const actual = String(await r.read<unknown>(address, contract, functionName, [], { until: value => same(String(value), expected) }));
    if (!same(actual, expected)) throw new Error(`wiring failed: ${label} is ${actual}, expected ${expected}`);
    lines.push(`${label} = ${actual}`);
  }
  const key4 = await r.read<{ hooks: Address }>(a.hook, "GrabitRwaLiquidityHook", "poolKey");
  if (!same(key4.hooks, a.hook)) throw new Error(`wiring failed: the v4 pool key names hook ${key4.hooks}`);
  lines.push(`v4 poolKey.hooks = ${key4.hooks}`);
  for (const [label, hook, contract] of [["v4", a.hook, "GrabitRwaLiquidityHook"], ["range", a.rangeHook, "GrabitRangeLiquidityHook"]] as const) {
    const flags = BigInt(hook) & ((1n << 14n) - 1n);
    if (flags !== RWA_HOOK_FLAGS) throw new Error(`${label} hook ${hook} carries permission bits ${flags}, not ${RWA_HOOK_FLAGS}`);
    const supply = contract === "GrabitRwaLiquidityHook" ? await r.read<bigint>(hook, contract, "totalSupply") : BigInt((await r.read<readonly bigint[]>(hook, contract, "positionsOf", [a.admin])).length);
    if (supply === 0n) throw new Error(`The ${label} pool holds no liquidity.`);
    lines.push(`${label} hook permissions ${flags} and liquidity ${supply}`);
  }
  const reserves = await r.read<readonly [bigint, bigint]>(a.pool, "GrabitMag7Pool", "getReserves");
  if (reserves[0] === 0n || reserves[1] === 0n) throw new Error("The MAG7/dUSD pool is empty.");
  lines.push(`pool reserves ${reserves.join(" / ")}`);
  return lines;
}
