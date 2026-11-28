import { defineChain, type Chain } from "viem";

/**
 * Settlement rails the relayer can sign for. Mirrors lib/chains.ts: keep the two in step.
 *
 * Base Sepolia is a test network and is not proof of custody, licensing or a venue relationship.
 */
export const baseSepolia = defineChain({
  id: 84532,
  name: "Base Sepolia",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: ["https://sepolia.base.org"] } },
  blockExplorers: { default: { name: "Basescan", url: "https://sepolia.basescan.org" } },
  testnet: true,
});

export const SETTLEMENT_CHAINS = {
  "base-sepolia": baseSepolia,
} as const satisfies Record<string, Chain>;

export type SettlementChainKey = keyof typeof SETTLEMENT_CHAINS;

export const DEFAULT_SETTLEMENT_CHAIN: SettlementChainKey = "base-sepolia";

export function settlementChain(key: string | undefined): { key: SettlementChainKey; chain: Chain } {
  const resolved = (key || DEFAULT_SETTLEMENT_CHAIN) as SettlementChainKey;
  const chain = SETTLEMENT_CHAINS[resolved];
  if (!chain) {
    throw new Error(`Unknown SETTLEMENT_CHAIN "${key}". Expected one of: ${Object.keys(SETTLEMENT_CHAINS).join(", ")}`);
  }
  return { key: resolved, chain };
}
