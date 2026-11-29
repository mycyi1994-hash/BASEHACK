export interface Env {
  DB: D1Database;
  SUBMITTER: DurableObjectNamespace;

  /** Bearer token the engine presents. Set with `wrangler secret put`. */
  RELAYER_API_TOKEN: string;
  /** Hot key holding the registry's publisher role. Secret. Never the administrator key. */
  RELAYER_PRIVATE_KEY: string;

  /** `base-sepolia` (the default and only rail). See src/chain.ts. */
  SETTLEMENT_CHAIN?: string;
  /**
   * Secret: a private Base Sepolia RPC endpoint (its URL carries the provider's key), used instead of
   * the chain's public RPC for every read and send. See src/rpc.ts.
   */
  BASE_SEPOLIA_RPC_URL?: string;
  /** The older name of BASE_SEPOLIA_RPC_URL, read when that one is unset. */
  SETTLEMENT_RPC_URL?: string;
  NAV_REGISTRY_ADDRESS?: string;
}
