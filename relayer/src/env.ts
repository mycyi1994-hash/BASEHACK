export interface Env {
  DB: D1Database;
  SUBMITTER: DurableObjectNamespace;

  /** Bearer token the engine presents. Set with `wrangler secret put`. */
  RELAYER_API_TOKEN: string;
  /** Hot key holding the registry's publisher role. Secret. Never the administrator key. */
  RELAYER_PRIVATE_KEY: string;

  /** `base-sepolia` (the default and only rail). See src/chain.ts. */
  SETTLEMENT_CHAIN?: string;
  /** Overrides the chain's public RPC. */
  SETTLEMENT_RPC_URL?: string;
  NAV_REGISTRY_ADDRESS?: string;
}
