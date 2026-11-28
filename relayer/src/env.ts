export interface Env {
  DB: D1Database;
  SUBMITTER: DurableObjectNamespace;

  /** Bearer token the engine presents. Set with `wrangler secret put`. */
  RELAYER_API_TOKEN: string;
  /** Hot key holding issuer + publisher. Secret. Never the administrator key. */
  RELAYER_PRIVATE_KEY: string;

  /** `base-sepolia` (the default and only rail). See src/chain.ts. */
  SETTLEMENT_CHAIN?: string;
  /** Overrides the chain's public RPC. */
  SETTLEMENT_RPC_URL?: string;
  FUND_SHARE_ADDRESS?: string;
  /** Product whose shares FUND_SHARE_ADDRESS holds (default core-20); other products are refused. */
  FUND_SHARE_PRODUCT_ID?: string;
  NAV_REGISTRY_ADDRESS?: string;
}
