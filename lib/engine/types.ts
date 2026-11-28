export type EngineEnv = {
  DB: D1Database;
  /** Base Builder Code (lib/builder-code.ts): a code such as bc_xxxxxxxx or its encoded ERC-8021 suffix; empty for none. Not a secret. */
  BASE_BUILDER_CODE?: string;
  /** Bearer token for the operator API (/api/operations/*). */
  OPERATOR_TOKEN?: string;
  OPENAI_API_KEY?: string;
  OPENAI_MODEL?: string;
  /** Sends first-time wallets a little Base Sepolia ETH (lib/faucet.ts); holds test ETH only. */
  FAUCET_PRIVATE_KEY?: string;
  /** Operator emails, comma-separated, accepted from a trusted edge's identity header. */
  OPERATIONS_ALLOW_EMAILS?: string;
  IDENTITY_HEADER_TRUSTED?: string;
  /** `base-sepolia` (the default and only rail). See lib/chains.ts. */
  SETTLEMENT_CHAIN?: string;
  SETTLEMENT_RPC_URL?: string;
  SETTLEMENT_RELAYER_URL?: string;
  SETTLEMENT_RELAYER_TOKEN?: string;
  NAV_REGISTRY_ADDRESS?: string;
  /** Minutes a NAV-feed read may be old before it blocks a record (default 10). See lib/stocks/cycle.ts. */
  STOCKS_MAX_QUOTE_AGE_MINUTES?: string;
};
