/**
 * The test ETH drip: enough Base Sepolia gas for about a hundred transactions, once per wallet,
 * so a first visitor can invest without finding a faucet first. Test ETH has no value.
 */
export const FAUCET_TERMS = {
  /** 0.0005 test ETH. */
  dripWei: 500_000_000_000_000n,
  /** Wallets holding less than 0.0001 test ETH can ask for a drip. */
  lowWei: 100_000_000_000_000n,
  perVisitorPerDay: 3,
  perSitePerDay: 50,
} as const;

export const formatTestEth = (wei: bigint) => `${(Number(wei / 1_000_000_000_000n) / 1_000_000).toLocaleString("en-US", { maximumFractionDigits: 6 })} test ETH`;
