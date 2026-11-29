export type EngineEnv = {
  DB: D1Database;
  /** The build's version, written by vite.config.ts at build time: the git commit, whether the tree had uncommitted changes ("true"), and the build time. Not secrets; shown on /status. */
  APP_COMMIT?: string;
  APP_COMMIT_DIRTY?: string;
  APP_BUILT_AT?: string;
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
  /**
   * Secrets: private RPC endpoints the Worker's reads try first (lib/rpc/server.ts), for Base mainnet
   * (8453) and Base Sepolia (84532). Each URL carries its provider's key: never a var, never sent to
   * the browser, never logged. Unset: the pinned public endpoints. SETTLEMENT_RPC_URL is the older
   * name of BASE_SEPOLIA_RPC_URL and is read only when that one is unset.
   */
  BASE_MAINNET_RPC_URL?: string;
  BASE_SEPOLIA_RPC_URL?: string;
  SETTLEMENT_RPC_URL?: string;
  SETTLEMENT_RELAYER_URL?: string;
  SETTLEMENT_RELAYER_TOKEN?: string;
  NAV_REGISTRY_ADDRESS?: string;
  /** Minutes a NAV-feed read may be old before it blocks a record (default 10). See lib/stocks/cycle.ts. */
  STOCKS_MAX_QUOTE_AGE_MINUTES?: string;
  /**
   * Secret: the CDP paymaster endpoint for Base Sepolia (https://api.developer.coinbase.com/rpc/v1/base-sepolia/<client key>),
   * used only by the proxy (lib/paymaster/proxy.ts). Unset: no gas sponsorship is offered.
   */
  CDP_PAYMASTER_URL?: string;
  /** Sponsored operations per wallet and per site per UTC day (defaults 20 and 500; lib/paymaster/policy.ts). */
  PAYMASTER_DAILY_PER_WALLET?: string;
  PAYMASTER_DAILY_SITE?: string;
  /** The one-click basket buy on Base mainnet (lib/oneclick/): "true" (the build's value since the owner's decision of 29 Nov 2026) enables sending; anything else leaves the preview only. */
  ONE_CLICK_BUY_ENABLED?: string;
  /** Per-order and per-wallet daily caps in US dollars (defaults 25 and 50), and the largest slippage in basis points (default 50). */
  ONE_CLICK_MAX_USD?: string;
  ONE_CLICK_DAILY_USD?: string;
  ONE_CLICK_MAX_SLIPPAGE_BPS?: string;
  /** The Farcaster mini app manifest (lib/miniapp.ts): the signed account association, absent until the owner signs it. */
  MINIAPP_ACCOUNT_ASSOCIATION_HEADER?: string;
  MINIAPP_ACCOUNT_ASSOCIATION_PAYLOAD?: string;
  MINIAPP_ACCOUNT_ASSOCIATION_SIGNATURE?: string;
  /** The public origin the manifest names (https://…, no path); defaults to the request's own origin. */
  MINIAPP_HOME_URL?: string;
  /** https origins allowed to frame the pages (a Farcaster web client), comma separated; empty refuses every frame. */
  MINIAPP_FRAME_ANCESTORS?: string;
};
