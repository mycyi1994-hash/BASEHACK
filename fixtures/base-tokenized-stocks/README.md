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

Added for `GrabitFeedNav` (28 Nov 2026, ~07:45 UTC):

- `feed-nav-fork-run.json`: `npm run fork:feed-nav` in `onchain/` on a Hardhat fork of Base mainnet at block 63287574 (06:38:10 UTC): each feed's round, answer and update time as the app's reader and the contract saw them, the app's $100 fixing (units per holding), the contract's `latestRoundData()` and gas estimate, the app's NAV, the per-holding rounding gap between the app's micro-dollar NAV and the contract's 8-decimal NAV, and the stale-feed check one second past the oldest feed's limit. Only `eth_call` reads of the public RPC; nothing was sent.

Added for the index builder (28 Nov 2026, ~11:55 UTC):

- `index-universe-feeds-read.json`: for all 14 entries of `nav-feeds.json` (re-read live, unchanged, as was `list.json`'s 435 tokens), over `https://mainnet.base.org`: each feed's `description()`, `decimals()` and `latestRoundData()`, and each token's `symbol()` and `decimals()`. The ANT feed describes itself as "Coinbase ANT / USD", unlike the others. The COIN feed's token answers `symbol()` "COINc" but is still not in the API's token list, so the universe (`lib/stocks/index-universe.ts`) leaves it out.
- `getlogs-refused.json`: the public RPC refuses `eth_getLogs` (code -32011, "request limit reached") for any range tried, down to 10 blocks, so the app lists indexes from the factory's views, not its events.
- `index-factory-fork-run.json`: `npm run fork:index-factory` in `onchain/` on a fork at block 63287574: `GrabitIndexFactory` deployed with the 13 feeds as its allowlist, two indexes created ("AI chips and cloud": NVDAc 50%, MSFTc 20%, GOOGLc 15%, METAc 15%; "Crypto equities": MSTRc 50%, CRCLc 50%), the units and launch NAV compared with the app's preview from the same feed reads (identical), each index's `latestRoundData()` and `navStatus()` read back, and the gas used. Nothing was sent.

Added for the one-click basket buy (28 Nov 2026, recorded by `scripts/one-click-record.mjs`, read-only over `https://mainnet.base.org`):

- `aero-router-read.json`: the Aero (Metadex) Slipstream router `0x9ee35bf1…d418`'s `factory()` (the pinned pools' factory `0x9cb22058…7a76`) and `WETH9()`, and each pinned pool's `factory()`, `tickSpacing()`, `fee()` and `slot0()` at the same block. The router and factory are listed in `dromos-labs/metadex-slipstream-public` `deployment-addresses/cl-base.json`; the three deployments in `aerodrome-finance/slipstream`'s README serve other factories.
- `aero-quotes.json`: the metaquoter `0x1ddfec50…7868`'s `quoteExactInputSingleV3` for $1 and for $25/7 of USDC into each pool, and an `eth_simulateV1` (nothing sent) of `approve(router, amount)` + `exactInputSingle` + `balanceOf(recipient)` from another pinned pool's address (a USDC holder): for all seven, the router paid exactly the quoted amount and the B20 c-token reached the recipient. Hardhat forks cannot run B20 tokens; the public node's simulation can.

Added for Coinbase's on-chain pause flag (28 Nov 2026, ~17:40 UTC):

- `oracle-registry-source.json`: Sourcify's record of `0x3f3E8cf41cdd3b1D118c16471aB0113DfDDd5CaD` on chain 8453 (`GET https://sourcify.dev/server/v2/contract/8453/<address>?fields=all`): exact match, the deployment transaction and block, the compiler, the ABI, the two Coinbase sources (`src/OracleRegistry.sol`, `src/interfaces/IOracleRegistry.sol`) and the storage layout (`_roles` slot 0, `_paused` slot 1), with the SHA-256 of the runtime code `eth_getCode` returned at block 63485803, equal to Sourcify's on-chain bytecode.
- `oracle-registry-read.json`: one JSON-RPC batch of `eth_call`s over `https://mainnet.base.org` at block 63485803, request and response for each: `getOracleParams(token)` and the token's own `multiplier()` for the seven MAG7 tokens (none paused; the two multipliers equal), `PAUSER_ROLE()`, and `getOracleParams` of USDC and of address(0) (both revert).
- `oracle-registry-fork-run.json`: `npm run fork:oracle-registry` in `onchain/` on a fork at block 63287574: the registry's `getOracleParams` on Base and on the fork (identical, with stand-ins for the B20 tokens answering their live `multiplier()`), the app's gate, `GrabitFeedNav` with the registry (answer identical to the app's arithmetic, gas), and NVDAc paused in the registry's storage (`navStatus` ConstituentPaused at index 2, `latestRoundData` reverts, the app's gate blocks). Only `eth_call` reads; nothing was sent.

Added for the server's RPC failover (29 Nov 2026, `lib/rpc/`):

- `rpc-refusals.json`: one JSON-RPC batch (`eth_chainId`, `eth_blockNumber` and, on Base mainnet, `eth_call` of USDC `decimals()`) sent from the build host to the endpoints pinned in `lib/rpc/server.ts` (answering chain `0x2105` / `0x14a34`) and to other public endpoints, with each HTTP status and body. The refusals come in every shape: HTTP 429 with an error in each entry (dRPC), HTTP 200 with one error object in place of the batch (1rpc: a plan limit; Ankr: no key), HTTP 402/403/410 (Tatum: no batches on the free plan; ZAN; Lava: discontinued), HTTP 525 with plain text (LlamaRPC).
- `rpc-cloudflare-egress.json`: the same question asked from a Cloudflare Worker (a `wrangler dev --remote` preview session, colo ORD, never deployed), because a Worker leaves Cloudflare from addresses shared with other Workers and per-address limits treat them as one caller. `load`: eight batches of ten `eth_call`s, one at a time, twice, per endpoint. `mainnet.base.org` answered 0-2 of 8 (HTTP 429 with a bare `{"code":-32007,"message":"25/second request limit reached"}`), `base-rpc.publicnode.com` 0-2 of 8 (429, about three seconds each), `base.gateway.tenderly.co` and `base.meowrpc.com` 0 of 8; `base.rpc.blxrbdn.com`, `base-pokt.nodies.app` and `base.api.pocket.network` 8 of 8 in every pass. `once`: one `eth_chainId` and one small batch per endpoint, Base Sepolia included (all three of its endpoints answered).

Added for the story page `/weekend` (29 Nov 2026, `lib/story/weekend-record.ts`):

- `dex-gauge-2026-11-29.json`: `GET /api/v1/mag7/dex-gauge` on the deployed app (public, read-only), served Sunday 2026-11-29T16:41:39Z: the seven NAV feeds (Base block 63900611) and the seven pinned pools (block 63900592), read through the endpoints the answer names in `rpc.hosts`. Every feed still returned its answer and `updatedAt` of Friday 27 Nov, the same as `chainlink-feeds-read.json` (read Saturday 05:32 UTC); all seven pools were above their feed, the widest NVDAc at +130.37 bps, against -89.58 bps in `pools-onchain-read.json` (Saturday 06:28 UTC). Nothing was sent.
