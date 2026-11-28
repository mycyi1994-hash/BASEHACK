/**
 * Settlement rails, shared by the engine and the browser wallet UI. Mirrors
 * relayer/src/chain.ts — keep the two in step.
 *
 * Base Sepolia is a test network. It is not proof of custody, licensing or a
 * venue relationship.
 */
export type SettlementChain = {
  key: "base-sepolia";
  chainId: number;
  name: string;
  /** Upper-case label for badges. */
  label: string;
  rpcUrl: string;
  explorerUrl: string;
  nativeCurrency: { name: string; symbol: string; decimals: number };
  /** Seconds between blocks, for turning a span of time into a span of blocks. */
  blockSeconds: number;
};

export const SETTLEMENT_CHAINS: Record<SettlementChain["key"], SettlementChain> = {
  "base-sepolia": {
    key: "base-sepolia",
    chainId: 84532,
    name: "Base Sepolia",
    label: "BASE SEPOLIA",
    rpcUrl: "https://sepolia.base.org",
    explorerUrl: "https://sepolia.basescan.org",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    blockSeconds: 2,
  },
};

/** The rail the investor UI presents. The engine follows SETTLEMENT_CHAIN. */
export const DEFAULT_SETTLEMENT_CHAIN = SETTLEMENT_CHAINS["base-sepolia"];

export function resolveSettlementChain(key: string | undefined): SettlementChain {
  if (!key) return DEFAULT_SETTLEMENT_CHAIN;
  const chain = SETTLEMENT_CHAINS[key as SettlementChain["key"]];
  if (!chain) throw new Error(`Unknown SETTLEMENT_CHAIN "${key}". Expected one of: ${Object.keys(SETTLEMENT_CHAINS).join(", ")}`);
  return chain;
}
