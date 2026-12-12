/**
 * The Coinbase tokenized stocks a user can put in their own index (/indexes, GrabitIndexFactory): the
 * 13 tokens that have a Chainlink NAV feed on Base mainnet and are listed by the Coinbase Tokenized
 * Stocks API. Pinned in code, never read from an API response at run time. Each row was taken from
 * `GET /v1/tokenized-stocks/nav-feeds` and `GET /v1/tokenized-stocks` (recorded in
 * fixtures/base-tokenized-stocks/nav-feeds.json and list.json, re-read live on 28 Nov 2026 with the
 * same answers) and confirmed on Base mainnet: the token's `symbol()` and `decimals()` 8, the feed's
 * `description()` and `decimals()` 8 (fixtures/base-tokenized-stocks/index-universe-feeds-read.json).
 *
 * The API's 14th feed, "Coinbase COIN", is left out: its token (0xb200…c85a31389d71f3ecfb answers
 * `symbol()` "COINc" on chain) is not in the API's token list, so no name, multiplier or pause state
 * is published for it. tests/index-builder.test.mjs checks these pins against the fixtures.
 *
 * `underlying` is the code in the feed's description; ANT (Anthropic) and SPCX (SpaceX) are not
 * exchange tickers. Addresses are lowercase.
 */
import type { CoinbaseStock } from "./constituents";

export const INDEX_UNIVERSE: readonly CoinbaseStock[] = [
  { symbol: "AAPLc", underlying: "AAPL", name: "Apple Inc.", token: "0xb200000000000000000000c2e324d24d7eecd1fb", feed: "0x787f13dea48db0897cbcdd985de77809d837f988", description: "Coinbase AAPL", multiplier: "1.0005003893019802" },
  { symbol: "MSFTc", underlying: "MSFT", name: "Microsoft Corporation", token: "0xb200000000000000000000ab99cfa739e253872b", feed: "0xeb10a6c9aa7e537aed766c08c35dae35b321b18c", description: "Coinbase MSFT", multiplier: "1.001392837859284" },
  { symbol: "NVDAc", underlying: "NVDA", name: "NVIDIA Corporation", token: "0xb20000000000000000000078ee7ce2fe4908108c", feed: "0x04689a41629776563e6822f76f2e57d148d28513", description: "Coinbase NVDA", multiplier: "1.0005379395763694" },
  { symbol: "AMZNc", underlying: "AMZN", name: "Amazon.com Inc.", token: "0xb200000000000000000000d9192b6b456483c2e8", feed: "0x06a8e4b3abb3b7543d8396fb2b763d22820cb295", description: "Coinbase AMZN", multiplier: "1" },
  { symbol: "METAc", underlying: "META", name: "Meta Platforms Inc.", token: "0xb2000000000000000000008bc8786b856e61707c", feed: "0x6526ae6797a76123638b863aee4dd27ba4e4b27d", description: "Coinbase META", multiplier: "1.0003137922895982" },
  { symbol: "TSLAc", underlying: "TSLA", name: "Tesla Inc.", token: "0xb2000000000000000000001e800a7f5189430cd0", feed: "0xfaf869185383a24f8cb00e27bda6b63b9905dcb4", description: "Coinbase TSLA", multiplier: "1" },
  { symbol: "GOOGLc", underlying: "GOOGL", name: "Alphabet Inc.", token: "0xb2000000000000000000002d0ba3164cc74f58b7", feed: "0x5bf49e0ffa937ce2fff033c739ad7c634c4d34f2", description: "Coinbase GOOGL", multiplier: "1.0003771186767842" },
  { symbol: "ANTc", underlying: "ANT", name: "Anthropic, PBC", token: "0xb20000000000000000000016e38fd364d271ba28", feed: "0xeedc7412e991a3f2bd693eb2ac7fb0f27d4660da", description: "Coinbase ANT / USD", multiplier: "1" },
  { symbol: "CRCLc", underlying: "CRCL", name: "Circle Internet Group Inc.", token: "0xb20000000000000000000019f6e7c675b73c2e4d", feed: "0x0231cf2635d1e17bb5c2462cc7504ba1fbd61f33", description: "Coinbase CRCL", multiplier: "1" },
  { symbol: "INTCc", underlying: "INTC", name: "Intel Corporation", token: "0xb2000000000000000000004aff16039ba04bdfbc", feed: "0xab657c39bac0d5886250d70849e2e3e008f2eecb", description: "Coinbase INTC", multiplier: "1" },
  { symbol: "MSTRc", underlying: "MSTR", name: "Strategy Inc.", token: "0xb2000000000000000000004884b426556b92883d", feed: "0xb3ce282cd188b35da0e38d8bc7d58e33173d202a", description: "Coinbase MSTR", multiplier: "1" },
  { symbol: "SNDKc", underlying: "SNDK", name: "Sandisk Corporation", token: "0xb200000000000000000000397293cb8cda9a10c5", feed: "0x388b0dc46c0fb05a74bee0994fa5b02c6fcca2ea", description: "Coinbase SNDK", multiplier: "8" },
  { symbol: "SPCXc", underlying: "SPCX", name: "Space Exploration Technologies Corp.", token: "0xb2000000000000000000007b9fcbd005511acbd5", feed: "0x6a634b235903c4ad6376892180d6ff8612e3fa68", description: "Coinbase SPCX", multiplier: "1" },
];

/** The universe member with this feed, case-insensitively; undefined for any other address. */
export const universeByFeed = (feed: string) => INDEX_UNIVERSE.find(stock => stock.feed === feed.toLowerCase());
export const universeBySymbol = (symbol: string) => INDEX_UNIVERSE.find(stock => stock.symbol === symbol);
