/**
 * The seven Coinbase Tokenized Stocks MAG7 holds on Base mainnet (8453), pinned in code and never
 * read from any API response at run time. Each row was taken from Coinbase's Tokenized Stocks API
 * on 28 November 2026 (`GET /v1/tokenized-stocks` and `/v1/tokenized-stocks/nav-feeds`, recorded in
 * fixtures/base-tokenized-stocks/) and confirmed on chain over https://mainnet.base.org: the token
 * answers `symbol()` with this symbol and `decimals()` 8, and the feed answers `description()` with
 * this description and `decimals()` 8.
 *
 * `multiplier` is the token's share-to-token ratio as the API reported it (corporate actions and
 * reinvested dividends). The NAV feed already publishes the underlying price × this multiplier, so
 * the token's price is the feed's answer and the multiplier is never applied again; it is pinned so
 * a change is noticed (the publisher stops recording) and recorded in each document for transparency.
 *
 * Changes confirmed since: MSFTc 1 → 1.001392837859284 on 11 Dec 2026, as the API and the oracle
 * registry reported it (fixtures/base-tokenized-stocks/corporate-action-MSFTc-2026-12-11.json).
 *
 * Addresses are lowercase; compare case-insensitively.
 */
export type CoinbaseStock = {
  symbol: string;
  underlying: string;
  name: string;
  /** The B20 token on Base mainnet. */
  token: string;
  /** Its Chainlink NAV feed on Base mainnet. */
  feed: string;
  /** What `description()` of the feed must return. */
  description: string;
  /** The API's `multiplier`, as JavaScript prints the JSON number. */
  multiplier: string;
};

export const COINBASE_STOCKS: readonly CoinbaseStock[] = [
  { symbol: "AAPLc", underlying: "AAPL", name: "Apple", token: "0xb200000000000000000000c2e324d24d7eecd1fb", feed: "0x787f13dea48db0897cbcdd985de77809d837f988", description: "Coinbase AAPL", multiplier: "1.0005003893019802" },
  { symbol: "MSFTc", underlying: "MSFT", name: "Microsoft", token: "0xb200000000000000000000ab99cfa739e253872b", feed: "0xeb10a6c9aa7e537aed766c08c35dae35b321b18c", description: "Coinbase MSFT", multiplier: "1.001392837859284" },
  { symbol: "NVDAc", underlying: "NVDA", name: "NVIDIA", token: "0xb20000000000000000000078ee7ce2fe4908108c", feed: "0x04689a41629776563e6822f76f2e57d148d28513", description: "Coinbase NVDA", multiplier: "1.0005379395763694" },
  { symbol: "AMZNc", underlying: "AMZN", name: "Amazon", token: "0xb200000000000000000000d9192b6b456483c2e8", feed: "0x06a8e4b3abb3b7543d8396fb2b763d22820cb295", description: "Coinbase AMZN", multiplier: "1" },
  { symbol: "METAc", underlying: "META", name: "Meta Platforms", token: "0xb2000000000000000000008bc8786b856e61707c", feed: "0x6526ae6797a76123638b863aee4dd27ba4e4b27d", description: "Coinbase META", multiplier: "1.0003137922895982" },
  { symbol: "TSLAc", underlying: "TSLA", name: "Tesla", token: "0xb2000000000000000000001e800a7f5189430cd0", feed: "0xfaf869185383a24f8cb00e27bda6b63b9905dcb4", description: "Coinbase TSLA", multiplier: "1" },
  { symbol: "GOOGLc", underlying: "GOOGL", name: "Alphabet", token: "0xb2000000000000000000002d0ba3164cc74f58b7", feed: "0x5bf49e0ffa937ce2fff033c739ad7c634c4d34f2", description: "Coinbase GOOGL", multiplier: "1.0003771186767842" },
];

/** Base mainnet, where the constituents, their feeds and their pools live. Reads only. */
export const BASE_MAINNET = { chainId: 8453, name: "Base", rpcUrl: "https://mainnet.base.org", explorerUrl: "https://basescan.org" } as const;

/** Every c-token has 8 decimals (API `decimals` and on-chain `decimals()`). */
export const CTOKEN_DECIMALS = 8;
