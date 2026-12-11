/**
 * The app's pins come from the deployment records, never from a hand edit: `pinsFromSepolia` and
 * `pinsFromMainnet` turn onchain/deployments/<network>.json into the shapes lib/deployment.ts reads,
 * and `writeGeneratedPins` renders both into lib/deployment-generated.ts, which lib/deployment.ts
 * imports. The deploy scripts call it after every successful run; `npm run pins` regenerates it from
 * the records alone.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { encodeAbiParameters, keccak256, type Hex } from "viem";
import type { Deployment as AppDeployment, MainnetDeployment } from "../../lib/deployment";
import type { Deployment as SepoliaRecord } from "./_deployment";

export const GENERATED_PINS_PATH = join(__dirname, "..", "..", "lib", "deployment-generated.ts");
export const SEPOLIA_RECORD_PATH = join(__dirname, "..", "deployments", "base-sepolia.json");
export const MAINNET_RECORD_PATH = join(__dirname, "..", "deployments", "base-mainnet.json");

/** The Base mainnet read-only set (scripts/deploy-mainnet-readonly.ts). */
export interface MainnetRecord {
  chainId: 8453;
  network: "base";
  explorer: string;
  deployer: string;
  deployedAt: string;
  completedAt?: string;
  source?: { commit: string; dirty: boolean; contracts?: string };
  /** The fixing the MAG7 units come from: the app's fixBasket over the feeds read at `block`. */
  fixing?: {
    block: number;
    blockTime: string;
    inceptionNavMicros: string;
    navPerShareMicros: string;
    holdingsHash: string;
    holdings: Array<{ symbol: string; feed: string; description: string; answer: string; updatedAt: string; unitsWad: string; weightBps: number }>;
  };
  steps: Record<string, import("./_deployment").StepRecord>;
  contracts: {
    GrabitFeedNav?: { address: string; block: number; deploymentTransaction: string; constructorArgs: unknown[] };
    GrabitSessionGuard?: { address: string; block: number; deploymentTransaction: string; constructorArgs: unknown[] };
    /** The same contract around the same GrabitFeedNav in SessionMode.FeedHours: open while the feeds are live. */
    GrabitSessionGuardFeedHours?: { address: string; block: number; deploymentTransaction: string; constructorArgs: unknown[] };
    GrabitIndexFactory?: { address: string; block: number; deploymentTransaction: string; constructorArgs: unknown[] };
    /** Optional (`--with-indicative`): the weekend indicative value, a DEX TWAP and never a NAV. */
    GrabitIndicativeNav?: { address: string; block: number; deploymentTransaction: string; constructorArgs: unknown[] };
    /** Optional (`--with-adapters`): a GrabitSessionGuard (Extended) around the Coinbase NVDA feed, for the adapters below. */
    GrabitSessionGuardNvda?: { address: string; block: number; deploymentTransaction: string; constructorArgs: unknown[] };
    /** Optional (`--with-adapters`): GrabitMorphoOracle for NVDAc against USDC over that guard, strict. */
    GrabitMorphoOracle?: { address: string; block: number; deploymentTransaction: string; constructorArgs: unknown[] };
    /** Optional (`--with-adapters`): GrabitGuardedAggregator over that guard, strict. */
    GrabitGuardedAggregator?: { address: string; block: number; deploymentTransaction: string; constructorArgs: unknown[] };
    /** Optional (`--with-adapters`): SessionAwareConsumer around the MAG7 GrabitSessionGuard (Extended). */
    SessionAwareConsumer?: { address: string; block: number; deploymentTransaction: string; constructorArgs: unknown[] };
  };
  /** Optional (`npm run morpho:market`): the Morpho Blue market priced by GrabitMorphoOracle, created by anyone, holding nothing yet. */
  morphoMarket?: { id: string; morpho: string; loanToken: string; collateralToken: string; oracle: string; irm: string; lltv: string; transaction: string; block: number };
}

const lower = (value: string | undefined | null): string | null => (value ? value.toLowerCase() : null);
const stateSlot = (poolId: string) => keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "uint256" }], [poolId as Hex, 6n]));

/** Whether a Sepolia record holds the whole stack the app pins (every step of `npm run deploy:sepolia` done). */
export function sepoliaComplete(record: SepoliaRecord): boolean {
  const c = record.contracts;
  return Boolean(
    record.completedAt && c.GrabitNavRegistry && c.GrabitDemoDollar && c.GrabitBasketFund && c.GrabitNavFeed && c.GrabitSessionGuard && c.GrabitMag7Pool &&
      c.GrabitNavArbitrage && c.GrabitLendingMarket && c.GrabitCallDesk && c.GrabitPutDesk && c.UniswapV4PoolManager && c.GrabitRwaLiquidityHook?.seedTransaction &&
      c.GrabitV4Router && c.GrabitRangeLiquidityHook?.seedTransaction && c.GrabitRangeArbitrage,
  );
}

/** The app's Base Sepolia pins for a complete record (lowercase addresses, the blocks its readers start from). */
export function pinsFromSepolia(record: SepoliaRecord): AppDeployment {
  if (!sepoliaComplete(record)) throw new Error("The Base Sepolia record is not complete: finish `npm run deploy:sepolia` first.");
  const c = record.contracts;
  const steps = record.steps ?? {};
  const block = (id: string) => {
    const value = steps[id]?.block;
    if (value === undefined) throw new Error(`The record has no block for step ${id}.`);
    return value;
  };
  const fund = c.GrabitBasketFund!.address.toLowerCase();
  const dollar = c.GrabitDemoDollar!.address.toLowerCase();
  const assetIsCurrency0 = BigInt(fund) < BigInt(dollar);
  const poolManager = c.UniswapV4PoolManager!.address.toLowerCase();
  const router = c.GrabitV4Router!.address.toLowerCase();
  const v4PoolId = c.GrabitRwaLiquidityHook!.poolId.toLowerCase();
  const rangePoolId = c.GrabitRangeLiquidityHook!.poolId.toLowerCase();
  return {
    registry: c.GrabitNavRegistry.address.toLowerCase(),
    dollar,
    fund,
    feed: c.GrabitNavFeed!.address.toLowerCase(),
    pool: c.GrabitMag7Pool!.address.toLowerCase(),
    arbitrage: c.GrabitNavArbitrage!.address.toLowerCase(),
    lending: c.GrabitLendingMarket!.address.toLowerCase(),
    callDesk: c.GrabitCallDesk!.address.toLowerCase(),
    putDesk: c.GrabitPutDesk!.address.toLowerCase(),
    sessionGuard: c.GrabitSessionGuard!.address.toLowerCase(),
    administrator: record.admin.toLowerCase(),
    relayer: record.relayer.toLowerCase(),
    keeper: lower(record.keeper),
    faucet: lower(record.faucet),
    blocks: { fund: block("fund"), pool: block("pool.seed.add"), v4Hook: block("v4.hook"), callDesk: block("callDesk"), putDesk: block("putDesk") },
    poolLaunchedAt: steps["pool.seed.add"]?.blockTime ?? null,
    v4Pool: { poolManager, hook: c.GrabitRwaLiquidityHook!.address.toLowerCase(), router, asset: fund, dollar, assetIsCurrency0, poolId: v4PoolId, stateSlot: stateSlot(v4PoolId) },
    rangePool: {
      poolManager, hook: c.GrabitRangeLiquidityHook!.address.toLowerCase(), router, asset: fund, dollar, assetIsCurrency0, poolId: rangePoolId, stateSlot: stateSlot(rangePoolId),
      arbitrage: c.GrabitRangeArbitrage!.address.toLowerCase(),
    },
  };
}

/** The app's Base mainnet pins for a complete read-only record. */
export function pinsFromMainnet(record: MainnetRecord): MainnetDeployment {
  const { GrabitSessionGuard: guard, GrabitSessionGuardFeedHours: feedHoursGuard, GrabitIndexFactory: factory } = record.contracts;
  if (!record.completedAt || !guard || !feedHoursGuard || !factory || !record.contracts.GrabitFeedNav) throw new Error("The Base mainnet record is not complete: finish `npm run deploy:mainnet-readonly` first.");
  return { feedNav: record.contracts.GrabitFeedNav.address.toLowerCase(), sessionGuard: guard.address.toLowerCase(), sessionGuardFeedHours: feedHoursGuard.address.toLowerCase(), indexFactory: factory.address.toLowerCase(), indexFactoryBlock: factory.block, indicativeNav: lower(record.contracts.GrabitIndicativeNav?.address),
    ...(record.contracts.GrabitMorphoOracle ? { adapterGuard: lower(record.contracts.GrabitSessionGuardNvda?.address), morphoOracle: lower(record.contracts.GrabitMorphoOracle.address), guardedAggregator: lower(record.contracts.GrabitGuardedAggregator?.address), consumer: lower(record.contracts.SessionAwareConsumer?.address) } : {}),
    ...(record.morphoMarket ? { morphoMarket: record.morphoMarket.id.toLowerCase() } : {}) };
}

const readJson = <T>(path: string): T | null => (existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as T) : null);

/** The source of lib/deployment-generated.ts for these pins (null: not deployed). */
export function renderPins(sepolia: AppDeployment | null, mainnet: MainnetDeployment | null): string {
  const json = (value: unknown) => JSON.stringify(value, null, 2);
  return [
    "/**",
    " * GENERATED by onchain/scripts/_pins.ts from onchain/deployments/base-sepolia.json and",
    " * base-mainnet.json. Do not edit by hand: `npm run deploy:sepolia` and",
    " * `npm run deploy:mainnet-readonly` rewrite it after a complete run, and `npm run pins` in onchain/",
    " * regenerates it from the records. null means the set is not deployed (lib/deployment.ts then pins",
    " * every address as null).",
    " */",
    'import type { Deployment, MainnetDeployment } from "./deployment";',
    "",
    `export const GENERATED_BASE_SEPOLIA: Deployment | null = ${json(sepolia)};`,
    "",
    `export const GENERATED_BASE_MAINNET: MainnetDeployment | null = ${json(mainnet)};`,
    "",
  ].join("\n");
}

/**
 * Rewrites lib/deployment-generated.ts from the two records on disk (or from `records` given), so a
 * deployment of one network keeps the other's pins. Returns the path written.
 */
export function writeGeneratedPins(records: { sepolia?: SepoliaRecord | null; mainnet?: MainnetRecord | null } = {}, path = GENERATED_PINS_PATH): string {
  const sepolia = records.sepolia !== undefined ? records.sepolia : readJson<SepoliaRecord>(SEPOLIA_RECORD_PATH);
  const mainnet = records.mainnet !== undefined ? records.mainnet : readJson<MainnetRecord>(MAINNET_RECORD_PATH);
  const source = renderPins(sepolia && sepoliaComplete(sepolia) ? pinsFromSepolia(sepolia) : null, mainnet?.completedAt ? pinsFromMainnet(mainnet) : null);
  writeFileSync(path, source);
  return path;
}
