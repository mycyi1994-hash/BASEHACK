# Coinbase Tokenized Stocks on Base: recorded responses (28 Nov 2026, ~05:30 UTC)

- `list.json`: `GET https://api.coinbase.com/v1/tokenized-stocks?page_size=500` (435 tokens)
- `nav-feeds.json`: `GET https://api.coinbase.com/v1/tokenized-stocks/nav-feeds` (14 mappings)
- `chains.json`: `GET https://api.coinbase.com/v1/tokenized-stocks/chains`
- `chainlink-feeds-read.json`: `description()`, `decimals()`, `latestRoundData()` of eight NAV feeds via `https://mainnet.base.org`
- `dex-<token>.json`: `GET https://api.dexscreener.com/token-pairs/v1/base/<token>` for NVDAc, AAPLc, TSLAc

Public, unauthenticated data. No keys were used.

Added in phase 2 (28 Nov 2026, ~06:30 UTC):

- `dex-<token>.json` for MSFTc, AMZNc, METAc and GOOGLc: same DexScreener endpoint.
- `pools-onchain-read.json`: `eth_call` over `https://mainnet.base.org` of `token0()`, `token1()`, `slot0()`, `factory()`, `tickSpacing()`, `fee()`, `liquidity()` of the deepest c-token/USDC `aero` (Aerodrome Slipstream) pool of each constituent, the factory's `getPool(token0, token1, tickSpacing)`, USDC `decimals()`, and each c-token's `decimals()`, `symbol()` and `eth_getCode` (B20 tokens answer `0xef`).
- `b20-balance-and-feed-batch.json`: one batched JSON-RPC request (chain id, block, AAPLc `balanceOf` and `decimals`, the AAPL feed's `latestRoundData`, `description`, `decimals`) with the request and response, showing a B20 token answers standard ERC-20 reads.
- `list-page-size-2.json`, `list-page-size-2-page-2.json`: `GET /v1/tokenized-stocks?page_size=2`, then the same with `page_token=<next_page_token>`. The request parameter is `page_token`; the response field is `next_page_token`, absent on the last page (`page_size=500` returns all 435 tokens with no `next_page_token`). No token in any response carries a `paused_features` field.
- `nyse-holidays.json`: the 2026 and 2027 NYSE holiday table and early-close footnotes from `https://www.nyse.com/trade/hours-calendars`.
- Rate limit seen on `https://mainnet.base.org` (28 Nov 2026, ~06:40 UTC): with feed and pool reads sent in parallel, calls in a batch past 25 a second came back as `{"code":-32007,"message":"25/second request limit reached"}` inside an HTTP 200 batch response. `lib/stocks/mainnet.ts` now sends batches one at a time and retries a refused batch after a pause.

Added for `GanymedeFeedNav` (28 Nov 2026, ~07:45 UTC):

- `feed-nav-fork-run.json`: `npm run fork:feed-nav` in `onchain/` on a Hardhat fork of Base mainnet at block 63287574 (06:38:10 UTC): each feed's round, answer and update time as the app's reader and the contract saw them, the app's $100 fixing (units per holding), the contract's `latestRoundData()` and gas estimate, the app's NAV, the per-holding rounding gap between the app's micro-dollar NAV and the contract's 8-decimal NAV, and the stale-feed check one second past the oldest feed's limit. Only `eth_call` reads of the public RPC; nothing was sent.
