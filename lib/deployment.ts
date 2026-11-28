/**
 * The one place the app pins its contracts and operator wallets on the settlement rail (Base
 * Sepolia, lib/chains.ts). Every address is null until its contract is deployed and recorded by
 * `npm run deploy*` in onchain/; nothing is ever accepted from an API response. Nothing is deployed
 * on Base Sepolia yet, so every view, API, cron and MCP tool that needs one of these reports
 * NOT_DEPLOYED instead of reading a chain that has no such contract.
 *
 * The relayer and keeper Workers take the same addresses from their own configuration
 * (relayer/wrangler*.jsonc); keep them in step when a contract is deployed.
 */
import { DEFAULT_SETTLEMENT_CHAIN } from "./chains";
import type { V4Deployment } from "./xstocks/v4-liquidity";
import type { RangeDeployment } from "./xstocks/range-liquidity";

/** What every view, API, cron and tool says while a contract it needs is not deployed. */
export const NOT_DEPLOYED = `Not deployed on ${DEFAULT_SETTLEMENT_CHAIN.name} yet`;

export type DeploymentName =
  /** GanymedeNavRegistry: the NAV records. */
  | "registry"
  /** GanymedeDemoDollar (dUSD). */
  | "dollar"
  /** GanymedeBasketFund: USTX itself. */
  | "fund"
  /** GanymedeNavFeed: the registry's USTX NAV in the Chainlink AggregatorV3Interface. */
  | "feed"
  /** GanymedeUstxPool (USTX/dUSD, constant product) and GanymedeNavArbitrage. */
  | "pool"
  | "arbitrage"
  /** GanymedeLendingMarket. */
  | "lending"
  /** GanymedeFundShare: the retired GMDCORE test share ledger. */
  | "fundShare"
  /** Operator wallets: no role beyond what each contract gives them. */
  | "administrator"
  | "relayer"
  | "keeper"
  | "faucet";

export type Deployment = Record<DeploymentName, string | null> & {
  /** Blocks the market activity, the pool launch and the pools' results are read from. */
  blocks: { fund: number | null; pool: number | null; v4Hook: number | null };
  /** The block time of the USTX/dUSD pool's first deposit (blocks.pool), ISO 8601. */
  poolLaunchedAt: string | null;
  /** The Uniswap v4 pool held at the NAV (GanymedeRwaLiquidityHook), once `npm run deploy:v4` has seeded it. */
  v4Pool: V4Deployment | null;
  /** The range pool of providers' own bins (GanymedeRangeLiquidityHook), once `npm run deploy:range` has seeded it. */
  rangePool: RangeDeployment | null;
};

/** Base Sepolia. Fill in each address (lowercase) and block once `npm run deploy*` records it. */
export const BASE_SEPOLIA_DEPLOYMENT: Deployment = {
  registry: null,
  dollar: null,
  fund: null,
  feed: null,
  pool: null,
  arbitrage: null,
  lending: null,
  fundShare: null,
  administrator: null,
  relayer: null,
  keeper: null,
  faucet: null,
  blocks: { fund: null, pool: null, v4Hook: null },
  poolLaunchedAt: null,
  v4Pool: null,
  rangePool: null,
};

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
 * Tests only: run against `pins` (merged over the pinned deployment), or back on the pinned
 * deployment with null. The app never calls this; the pinned record above is what it serves.
 */
export function setTestDeployment(pins: Partial<Deployment> | null): void {
  active = pins ? { ...BASE_SEPOLIA_DEPLOYMENT, ...pins, blocks: { ...BASE_SEPOLIA_DEPLOYMENT.blocks, ...pins.blocks } } : BASE_SEPOLIA_DEPLOYMENT;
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
