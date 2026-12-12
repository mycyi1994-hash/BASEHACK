/**
 * The one place the app pins its contracts and operator wallets on the settlement rail (Base
 * Sepolia, lib/chains.ts). Every address is null until its contract is deployed and recorded:
 * `npm run deploy:sepolia` and `npm run deploy:mainnet-readonly` in onchain/ write the records in
 * onchain/deployments/ and regenerate lib/deployment-generated.ts from them, which this module
 * reads. Never edit a pin by hand, and nothing is ever accepted from an API response. Nothing is
 * deployed on Base Sepolia yet, so every view, API, cron and MCP tool that needs one of these reports
 * NOT_DEPLOYED instead of reading a chain that has no such contract.
 *
 * The relayer and keeper Workers take the same addresses from their own configuration
 * (relayer/wrangler*.jsonc); `npm run deploy:check` at the root compares them with these pins.
 */
import { DEFAULT_SETTLEMENT_CHAIN } from "./chains";
import { GENERATED_BASE_MAINNET, GENERATED_BASE_SEPOLIA } from "./deployment-generated";
import type { V4Deployment } from "./stocks/v4-liquidity";
import type { RangeDeployment } from "./stocks/range-liquidity";

/** What every view, API, cron and tool says while a contract it needs is not deployed. */
export const NOT_DEPLOYED = `Not deployed on ${DEFAULT_SETTLEMENT_CHAIN.name} yet`;

export type DeploymentName =
  /** GrabitNavRegistry: the NAV records. */
  | "registry"
  /** GrabitDemoDollar (dUSD). */
  | "dollar"
  /** GrabitBasketFund: MAG7 itself. */
  | "fund"
  /** GrabitNavFeed: the registry's MAG7 NAV in the Chainlink AggregatorV3Interface. */
  | "feed"
  /** GrabitMag7Pool (MAG7/dUSD, constant product) and GrabitNavArbitrage. */
  | "pool"
  | "arbitrage"
  /** GrabitLendingMarket. */
  | "lending"
  /** GrabitCallDesk: weekly covered calls on MAG7, sold for dUSD. */
  | "callDesk"
  /** GrabitPutDesk: weekly cash-secured puts on MAG7, written against dUSD collateral and sold for dUSD. */
  | "putDesk"
  /**
   * GrabitSessionGuard around the feed: the US session computed on chain, which both Uniswap v4
   * hooks take at construction (the closed-market rule, lib/stocks/closed-market.ts). The pools
   * read their own guard from the hook; this pin is for links and the integrations page.
   */
  | "sessionGuard"
  /** Operator wallets: no role beyond what each contract gives them. */
  | "administrator"
  | "relayer"
  | "keeper"
  | "faucet";

export type Deployment = Record<DeploymentName, string | null> & {
  /** Blocks the market activity, the pool launch and the pools' results are read from. */
  blocks: { fund: number | null; pool: number | null; v4Hook: number | null; callDesk: number | null; putDesk: number | null };
  /** The block time of the MAG7/dUSD pool's first deposit (blocks.pool), ISO 8601. */
  poolLaunchedAt: string | null;
  /** The Uniswap v4 pool held at the NAV (GrabitRwaLiquidityHook), once `npm run deploy:v4` has seeded it. */
  v4Pool: V4Deployment | null;
  /** The range pool of providers' own bins (GrabitRangeLiquidityHook), once `npm run deploy:range` has seeded it. */
  rangePool: RangeDeployment | null;
};

/** Base Sepolia with nothing deployed: every pin null (also what tests pass to setTestDeployment for that state). */
export const UNDEPLOYED_DEPLOYMENT: Deployment = {
  registry: null,
  dollar: null,
  fund: null,
  feed: null,
  pool: null,
  arbitrage: null,
  lending: null,
  callDesk: null,
  putDesk: null,
  sessionGuard: null,
  administrator: null,
  relayer: null,
  keeper: null,
  faucet: null,
  blocks: { fund: null, pool: null, v4Hook: null, callDesk: null, putDesk: null },
  poolLaunchedAt: null,
  v4Pool: null,
  rangePool: null,
};

/** Base Sepolia: the pins generated from onchain/deployments/base-sepolia.json, or none (null) yet. */
export const BASE_SEPOLIA_DEPLOYMENT: Deployment = GENERATED_BASE_SEPOLIA ?? UNDEPLOYED_DEPLOYMENT;

let active: Deployment = BASE_SEPOLIA_DEPLOYMENT;

/** The deployment the app reads. */
export const deployment = (): Deployment => active;

export class NotDeployedError extends Error {
  readonly code: "not_deployed";
  /** The contracts that are not deployed. */
  readonly names: DeploymentName[];
  constructor(names: DeploymentName[]) {
    super(NOT_DEPLOYED);
    this.name = "NotDeployedError";
    this.code = "not_deployed";
    this.names = names;
  }
}

export const isNotDeployed = (error: unknown): error is NotDeployedError => error instanceof NotDeployedError;

/** Whether every one of `names` is deployed. */
export const isDeployed = (...names: DeploymentName[]): boolean => names.every(name => active[name] !== null);

/** The settlement contracts every wallet order and NAV read needs. */
export const isFundDeployed = (): boolean => isDeployed("registry", "fund", "dollar");

/** The address of `name`; throws NotDeployedError while it is not deployed. */
export function requireDeployed(name: DeploymentName): string {
  const address = active[name];
  if (address === null) throw new NotDeployedError([name]);
  return address;
}

/** Throws NotDeployedError unless every one of `names` is deployed. */
export function assertDeployed(...names: DeploymentName[]): void {
  const missing = names.filter(name => active[name] === null);
  if (missing.length) throw new NotDeployedError(missing);
}

/** The block `name` was deployed at; throws NotDeployedError while it is not recorded. */
export function requireBlock(name: keyof Deployment["blocks"]): number {
  const block = active.blocks[name];
  if (block === null) throw new NotDeployedError([name === "v4Hook" ? "pool" : name]);
  return block;
}

/**
 * Tests only: run against `pins` alone (merged over the undeployed state, so a test's deployment
 * never inherits a contract from the live record), or back on the pinned deployment with null.
 * The app never calls this; the pinned record above is what it serves.
 */
export function setTestDeployment(pins: Partial<Deployment> | null): void {
  active = pins ? { ...UNDEPLOYED_DEPLOYMENT, ...pins, blocks: { ...UNDEPLOYED_DEPLOYMENT.blocks, ...pins.blocks } } : BASE_SEPOLIA_DEPLOYMENT;
}

/**
 * Base mainnet (8453): the read-only contracts meant for it, which read the real Coinbase NAV feeds.
 * Each is null until it is deployed (with the user's approval, since it costs real gas) and recorded.
 * Nothing that transacts with value is ever pinned here.
 */
export type MainnetDeployment = {
  /** GrabitFeedNav: the MAG7 NAV from the seven Coinbase feeds, served as a Chainlink feed (the guards wrap it). Absent in records pinned before it was. */
  feedNav?: string | null;
  /** GrabitSessionGuard in SessionMode.Extended around GrabitFeedNav: US trading hours computed on chain. */
  sessionGuard: string | null;
  /** The same in SessionMode.FeedHours: open while the NAV feeds are live (Sunday 20:00 to Friday 20:00 New York). */
  sessionGuardFeedHours: string | null;
  /** GrabitIndexFactory: user-created indexes of Coinbase tokenized stocks with on-chain NAVs. */
  indexFactory: string | null;
  /** The block the index factory was deployed at, where its IndexCreated events start. */
  indexFactoryBlock: number | null;
  /**
   * GrabitIndicativeNav: MAG7's units at the Aerodrome pools' TWAP while the US market is closed. An
   * indicative value, not a NAV; optional (`npm run deploy:mainnet-readonly -- --with-indicative`).
   */
  indicativeNav: string | null;
  /**
   * The reference integrations, optional (`npm run deploy:mainnet-readonly -- --with-adapters`):
   * GrabitSessionGuard around the Coinbase NVDA feed, GrabitMorphoOracle (NVDAc / USDC) and
   * GrabitGuardedAggregator over it, and SessionAwareConsumer around the MAG7 guard. Absent: not deployed.
   */
  adapterGuard?: string | null;
  morphoOracle?: string | null;
  guardedAggregator?: string | null;
  consumer?: string | null;
  /** The Morpho Blue market id (NVDAc / USDC) priced by morphoOracle, once created (`npm run morpho:market`). Absent: none. */
  morphoMarket?: string | null;
};

/** Base mainnet with nothing deployed. */
export const UNDEPLOYED_MAINNET: MainnetDeployment = { sessionGuard: null, sessionGuardFeedHours: null, indexFactory: null, indexFactoryBlock: null, indicativeNav: null };

/** Generated from onchain/deployments/base-mainnet.json once `npm run deploy:mainnet-readonly` has run; none (null) yet. */
export const BASE_MAINNET_DEPLOYMENT: MainnetDeployment = GENERATED_BASE_MAINNET ?? UNDEPLOYED_MAINNET;

let mainnetActive: MainnetDeployment = BASE_MAINNET_DEPLOYMENT;
/** What `setTestMainnetDeployment(null)` returns to: the live pins, or the tests' baseline (tests/fixtures/deployment.mjs). */
let mainnetBaseline: MainnetDeployment = BASE_MAINNET_DEPLOYMENT;

/** The Base mainnet pins the app reads. */
export const mainnetDeployment = (): MainnetDeployment => mainnetActive;

/** What a view says while a Base mainnet contract it needs is not deployed. */
export const NOT_DEPLOYED_MAINNET = "Not deployed on Base yet";

/** Tests only: the Base mainnet pins to run against (merged over the undeployed state, never the live record), or back with null. */
export function setTestMainnetDeployment(pins: Partial<MainnetDeployment> | null): void {
  mainnetActive = pins ? { ...UNDEPLOYED_MAINNET, ...pins } : mainnetBaseline;
}

/**
 * Tests only: the Base mainnet state the unit tests start from and return to, whatever the build
 * pins. The fixture sets it to UNDEPLOYED_MAINNET, as it pins TEST_DEPLOYMENT for Base Sepolia, so a
 * mainnet deploy does not change what a unit test sees; a test that needs pins sets them itself.
 */
export function setTestMainnetBaseline(pins: MainnetDeployment): void {
  mainnetBaseline = pins;
  mainnetActive = pins;
}

/** The body a public API serves while what it reads is not deployed. */
export const notDeployedBody = () => ({ error: NOT_DEPLOYED, code: "not_deployed", network: DEFAULT_SETTLEMENT_CHAIN.name, chainId: DEFAULT_SETTLEMENT_CHAIN.chainId });

/** The address of `name`, or null while it is not deployed: for links and labels that show either. */
export const deployedAddress = (name: DeploymentName): string | null => active[name];

/** Basescan's page for `name` (an address page, or a token page with `token`), or null while it is not deployed. */
export function explorerUrlOf(name: DeploymentName, kind: "address" | "token" = "address"): string | null {
  const address = active[name];
  return address === null ? null : `${DEFAULT_SETTLEMENT_CHAIN.explorerUrl}/${kind}/${address}`;
}
