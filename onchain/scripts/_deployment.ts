import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Settlement rails, keyed by Hardhat network name. `key` matches
 * SETTLEMENT_CHAIN in the app and the relayer (lib/chains.ts,
 * relayer/src/chain.ts) and names the deployment record.
 */
export const RAILS = {
  baseSepolia: {
    key: "base-sepolia",
    name: "Base Sepolia",
    chainId: 84532,
    rpcUrl: "https://sepolia.base.org",
    explorer: "https://sepolia.basescan.org",
    gasToken: "ETH",
  },
} as const;

/** Base mainnet, which the fork scripts fork into Hardhat's in-process network. Nothing is sent to it. */
export const BASE_MAINNET = {
  name: "Base",
  chainId: 8453,
  rpcUrl: process.env.BASE_MAINNET_RPC_URL || "https://mainnet.base.org",
  explorer: "https://basescan.org",
} as const;

export type Rail = (typeof RAILS)[keyof typeof RAILS];

export function railFor(network: string): Rail {
  const rail = RAILS[network as keyof typeof RAILS];
  if (!rail) {
    throw new Error(`Network "${network}" is not a settlement rail. Use --network ${Object.keys(RAILS).join(" | ")}.`);
  }
  return rail;
}

/** One transaction of an orchestrated deployment (scripts/_stack.ts), recorded as it is sent and when it lands. */
export interface StepRecord {
  status: "sent" | "done";
  label: string;
  hash?: string;
  block?: number;
  /** The block's time, ISO 8601. */
  blockTime?: string;
  gasUsed?: string;
  gasLimit?: string;
  effectiveGasPrice?: string;
  /** The OP-stack L1 data fee the receipt reports, in wei. */
  l1Fee?: string;
  /** Bytes of the transaction's input (calldata or init code). */
  inputBytes?: number;
  at: string;
  /** What later steps need from this one (a contract address, shares issued). */
  data?: Record<string, string>;
}

export interface Deployment {
  chainId: number;
  network: string;
  explorer: string;
  deployedAt: string;
  admin: string;
  relayer: string;
  /** The keeper and faucet wallets: no role on any contract, recorded for the app's pins. */
  keeper?: string | null;
  faucet?: string | null;
  /** The orchestrated deployment's transactions by step id (`npm run deploy:sepolia`). */
  steps?: Record<string, StepRecord>;
  /** The commit the contracts were compiled from, and whether the tree had changes. */
  /** The commit the record was started on, whether the tree had changes, and the SHA-256 of the contract sources then. */
  source?: { commit: string; dirty: boolean; contracts?: string };
  completedAt?: string;
  contracts: {
    GrabitNavRegistry: { address: string; constructorArgs: unknown[]; block?: number; deploymentTransaction?: string };
    // Wallet investing on Base Sepolia (scripts/deploy-fund.ts), deployed later.
    GrabitDemoDollar?: { address: string; deployedAt: string; constructorArgs: unknown[] };
    GrabitBasketFund?: {
      address: string;
      deployedAt: string;
      productId: string;
      name: string;
      symbol: string;
      constructorArgs: unknown[];
    };
    // The MAG7 NAV in the AggregatorV3Interface shape (scripts/deploy-feed.ts).
    GrabitNavFeed?: {
      address: string;
      deployedAt: string;
      deploymentTransaction: string;
      productId: string;
      description: string;
      constructorArgs: unknown[];
    };
    // The MAG7 secondary market (scripts/deploy-pool.ts).
    GrabitMag7Pool?: {
      address: string;
      deployedAt: string;
      deploymentTransaction: string;
      seedTransaction: string;
      constructorArgs: unknown[];
    };
    GrabitNavArbitrage?: { address: string; deployedAt: string; deploymentTransaction: string; constructorArgs: unknown[] };
    // Lending against MAG7 (scripts/deploy-lending.ts). Written and tested; not deployed.
    GrabitLendingMarket?: { address: string; deployedAt: string; deploymentTransaction?: string; constructorArgs: unknown[]; activatedAt?: string; unpauseTransaction?: string };
    // Weekly covered calls on MAG7 (scripts/deploy-call-desk.ts). Written and tested; not deployed.
    GrabitCallDesk?: { address: string; deployedAt: string; deploymentTransaction: string; block: number; constructorArgs: unknown[] };
    // Weekly cash-secured puts on MAG7 (deployed by scripts/_stack.ts with the rest). Written and tested; not deployed.
    GrabitPutDesk?: { address: string; deployedAt: string; deploymentTransaction: string; block: number; constructorArgs: unknown[] };
    // MAG7 liquidity on Uniswap v4 (scripts/deploy-v4.ts): Uniswap's pool manager, the hook that
    // runs the pool around the NAV and holds its liquidity, and a router. Written and tested on a
    // fork; not deployed.
    UniswapV4PoolManager?: { address: string; deployedAt: string; deploymentTransaction?: string; source: string; constructorArgs: unknown[]; codeMatchesV4Core?: boolean; checkedAt?: string };
    GrabitRwaLiquidityHook?: {
      address: string;
      deployedAt: string;
      deploymentTransaction: string;
      create2Deployer: string;
      salt: string;
      poolId: string;
      seedTransaction?: string;
      constructorArgs: unknown[];
    };
    GrabitV4Router?: { address: string; deployedAt: string; deploymentTransaction: string; constructorArgs: unknown[] };
    // The US session computed on chain around the recorded GrabitNavFeed (scripts/deploy-v4.ts or
    // deploy-range.ts, whichever runs first); both hooks take it at construction.
    GrabitSessionGuard?: { address: string; deployedAt: string; deploymentTransaction: string; constructorArgs: unknown[] };
    // MAG7 liquidity in positions of one's own, Spot, Curve or Bid-Ask, on the same pool manager
    // (scripts/deploy-range.ts), and the arbitrage that brings that pool back to the NAV.
    GrabitRangeLiquidityHook?: {
      address: string;
      deployedAt: string;
      deploymentTransaction: string;
      create2Deployer: string;
      salt: string;
      poolId: string;
      seedTransaction?: string;
      constructorArgs: unknown[];
      /** Earlier range hooks this one replaced, oldest first, with their arbitrage and the closing of their seed positions. */
      replaced?: Array<{ address: string; poolId: string; deployedAt: string; seedTransaction?: string; arbitrage?: string; replacedAt: string; closeTransactions?: string[] }>;
    };
    GrabitRangeArbitrage?: { address: string; deployedAt: string; deploymentTransaction: string; constructorArgs: unknown[] };
  };
}

export function deploymentPath(rail: Rail): string {
  return join(__dirname, "..", "deployments", `${rail.key}.json`);
}

export function loadDeployment(rail: Rail): Deployment {
  const path = deploymentPath(rail);
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Deployment;
  } catch {
    throw new Error(`No deployment record at ${path}. Run \`npm run deploy\` first.`);
  }
}
