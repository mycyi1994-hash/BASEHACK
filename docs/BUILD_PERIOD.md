# Quest-period work

Base Builder Quest: Stocks Maxxing Season ran from 5 November to 12 December 2026. This file separates
the work done for it from the codebase that existed before, so the "what was built during the Quest
Period" question of the official rules (§6(2)) has one answer with its commits. The repository's full
history is public at <https://github.com/mycyi1994-hash/BASEHACK>; every hash below links there.

## Starting point

- The first commit (`399c530`, the baseline import) is the pre-existing Grabit
  codebase, built before the quest period. Nothing in it was built during the quest period.
- Every commit after it is quest-period work. `git log --date=short 399c530..HEAD` lists them.
- The pre-existing codebase already had the NAV registry, the NAV feed, the basket fund, the demo
  dollar, the in-kind vault, the lending market, the constant-product pool and its arbitrage, the two
  Uniswap v4 hooks (without session awareness) and their router, browser verification, the MCP
  server and the public API. It ran on another testnet with another price source and other tokens.

## What was built during the quest period

| Primitive | What it does | Code |
| --- | --- | --- |
| `GrabitFeedNav` | Basket NAV computed on chain from the Coinbase NAV feeds, served as a Chainlink `AggregatorV3Interface`; optionally refuses a constituent Coinbase's OracleRegistry marks paused (`ConstituentPaused`). No owner, no setters. | [`contracts/GrabitFeedNav.sol`](../contracts/GrabitFeedNav.sol) |
| `GrabitSessionGuard` | Wraps any Chainlink feed and computes the US equity session on chain (NYSE holidays and early closes 2026–2028), in one of two modes fixed at deployment: US trading hours (Mon–Fri 04:00–20:00 New York) or the hours the feeds are live (Sun 20:00 to Fri 20:00). Strict read reverts `MarketClosed`. | [`contracts/GrabitSessionGuard.sol`](../contracts/GrabitSessionGuard.sol) |
| Session guard adapters | The guard under existing lending protocols: a Morpho Blue `IOracle` and an Aave-style `latestAnswer()` source that revert `MarketClosed` while the US session is closed. One per integration; with an integrator guide. | [`contracts/adapters/`](../contracts/adapters/), [`docs/INTEGRATING_SESSION_GUARD.md`](../docs/INTEGRATING_SESSION_GUARD.md) |
| `GrabitIndicativeNav` (weekend indicative value) | While the session is closed and the NAV feeds are frozen, the basket's units at each Aerodrome pool's 30-minute TWAP, on chain and in the app. Labelled indicative, never a NAV; refused when a pool's history is too short, its average is far from its last trade, or the value is over 15% from the last NAV. `sessionAwareValue()` answers the official NAV in session and the indicative value outside it. | [`contracts/GrabitIndicativeNav.sol`](../contracts/GrabitIndicativeNav.sol), [`lib/stocks/indicative.ts`](../lib/stocks/indicative.ts) |
| `GrabitIndexFactory` | Anyone creates an index of 1 to 10 of 13 Coinbase tokenized stocks; each index is its own `GrabitFeedNav`. | [`contracts/GrabitIndexFactory.sol`](../contracts/GrabitIndexFactory.sol), [`app/product-ui/Indexes.tsx`](../app/product-ui/Indexes.tsx) |
| Weekend-aware v4 hooks | While the session guard says closed, swaps away from the last NAV pay 1% rising to 5%; swaps toward it pay 0.30%. | [`contracts/GrabitRwaLiquidityHook.sol`](../contracts/GrabitRwaLiquidityHook.sol), [`contracts/GrabitRangeLiquidityHook.sol`](../contracts/GrabitRangeLiquidityHook.sol), [`lib/stocks/closed-market.ts`](../lib/stocks/closed-market.ts) |
| `GrabitCallDesk` | Weekly covered calls on MAG7, priced by Black–Scholes on chain, settled on the first NAV record at or after expiry. No administrator. | [`contracts/GrabitCallDesk.sol`](../contracts/GrabitCallDesk.sol), [`contracts/GrabitBlackScholes.sol`](../contracts/GrabitBlackScholes.sol), [`lib/calls/`](../lib/calls/) |
| `GrabitPutDesk` | Weekly cash-secured puts on MAG7: dUSD collateral, puts on at most collateral ÷ strike shares, Black–Scholes on chain, settled in dUSD on the same first record. No administrator. | [`contracts/GrabitPutDesk.sol`](../contracts/GrabitPutDesk.sol), [`lib/puts/`](../lib/puts/) |
| Base pricing gates | A NAV record is taken only in the US session, with fresh feeds, the Coinbase Tokenized Stocks API agreeing, no constituent paused in Coinbase's on-chain OracleRegistry, and the Base pools within 1%. | [`lib/stocks/cycle.ts`](../lib/stocks/cycle.ts), [`lib/stocks/coinbase-api.ts`](../lib/stocks/coinbase-api.ts), [`lib/stocks/oracle-registry.ts`](../lib/stocks/oracle-registry.ts) |
| DEX-vs-NAV gauge | Each constituent's Aerodrome pool against its NAV feed, and the basket at the pools against the feeds. Labels frozen feeds off-hours. | [`lib/stocks/dex-nav-gauge.ts`](../lib/stocks/dex-nav-gauge.ts), [`app/product-ui/DexNavGauge.tsx`](../app/product-ui/DexNavGauge.tsx) |
| Base Account and EIP-6963 wallets | One wallet picker: injected wallets found with EIP-6963, plus Base Account (`@base-org/account` 2.6.0). | [`lib/wallet/providers.ts`](../lib/wallet/providers.ts), [`app/product-ui/WalletAccount.tsx`](../app/product-ui/WalletAccount.tsx) |
| Builder Codes | When `BASE_BUILDER_CODE` is set, every wallet transaction and every MCP-prepared transaction ends with the ERC-8021 suffix. | [`lib/builder-code.ts`](../lib/builder-code.ts) |
| US geoblock | HTTP 451 on transacting paths from the US and its territories, plus a one-time attestation before a wallet's first transaction. | [`lib/geoblock.ts`](../lib/geoblock.ts), [`lib/attestation.ts`](../lib/attestation.ts) |
| MCP tools | Ten read-only tools at `/mcp`, including `get_index`, `get_mag7_calls` and `get_mag7_puts`. None signs or sends. | [`app/mcp/tools.ts`](../app/mcp/tools.ts) |
| One confirmation (EIP-5792) | Where the wallet batches (Base Account does), an exact approval and the action it allows go as one `wallet_sendCalls`, simulated first with `eth_simulateV1`, behind the same geoblock and attestation checks. Untested with a real wallet. | [`lib/wallet/batch.ts`](../lib/wallet/batch.ts), [`app/product-ui/WalletBatch.ts`](../app/product-ui/WalletBatch.ts) |
| Gas sponsorship (off) | A policed proxy to a CDP paymaster on Base Sepolia for the app's own contracts. **Off until `CDP_PAYMASTER_URL` is configured**, which it is not. | [`lib/paymaster/`](../lib/paymaster/) |
| One-click basket buy (enabled 29 Nov 2026) | Buying MAG7's seven Coinbase tokenized stocks (or a created index's stocks) on Base mainnet with the wallet's own USDC through the Aerodrome pools, in one batch where the wallet batches. **Enabled by the owner's decision of 29 Nov 2026** (`ONE_CLICK_BUY_ENABLED` is `"true"`), from the visitor's own wallet; Grabit holds nothing and issues nothing. Caps: $25 an order, $50 a wallet a day. US geoblock and attestation. Refused when the US session is closed, a feed is stale, a token is paused (Coinbase API or OracleRegistry) or a pool is more than 1% from its feed. The server's quote, which sets each swap's minimum, reads Base through the operator's own endpoint or Base's RPC, and otherwise only when two public endpoints on different networks return the same block hash and byte-identical answers (decided 1 Dec 2026). Still untested with a real wallet and real USDC until the owner's own first small order. To switch it off, set the var to `"false"` in `vite.config.ts` and redeploy. | [`lib/oneclick/`](../lib/oneclick/), [`lib/rpc/agreement.ts`](../lib/rpc/agreement.ts), [`app/product-ui/OneClickBuy.tsx`](../app/product-ui/OneClickBuy.tsx) |
| Farcaster mini app | A mini app manifest at `/.well-known/farcaster.json` and embed tags; the host's wallet is offered first inside a mini app host. | [`lib/miniapp.ts`](../lib/miniapp.ts) |

The Base port itself is also quest-period work: Base Sepolia as the settlement rail, the Coinbase
NAV feeds as the price source, the seven c-token constituents, and the removal of the previous price
source, products and testnet. `docs/submission/FORM.md` lists each item with its commits.

## Hardening, operations and proof

| What | Where | Commits |
| --- | --- | --- |
| Session guard: two modes fixed at deployment (US trading hours, or the hours the feeds are live), the calendar through 2028, early closes at 17:00 New York. Every one of 1,941 recorded feed rounds falls inside the feed-hours mode. | [`contracts/GrabitSessionGuard.sol`](../contracts/GrabitSessionGuard.sol), [`tests/market-session.test.mjs`](../tests/market-session.test.mjs) | [`3b35b74`](https://github.com/mycyi1994-hash/BASEHACK/commit/3b35b74), [`98a13fe`](https://github.com/mycyi1994-hash/BASEHACK/commit/98a13fe) ([#6](https://github.com/mycyi1994-hash/BASEHACK/pull/6)) |
| Session guard adapters for Morpho Blue and Aave-style oracles, with the integrator guide | [`contracts/adapters/`](../contracts/adapters/), [`docs/INTEGRATING_SESSION_GUARD.md`](../docs/INTEGRATING_SESSION_GUARD.md) | [`26c34dc`](https://github.com/mycyi1994-hash/BASEHACK/commit/26c34dc) |
| Weekend indicative value: the basket at the pools' 30-minute TWAP, on chain and in the app, never a NAV | [`contracts/GrabitIndicativeNav.sol`](../contracts/GrabitIndicativeNav.sol) | [`3118a38`](https://github.com/mycyi1994-hash/BASEHACK/commit/3118a38) |
| Security review (internal, not an audit): three Medium findings fixed, each with a test that failed first; seeded property tests | [`docs/SECURITY_REVIEW.md`](../docs/SECURITY_REVIEW.md), [`onchain/test/SecurityReview.test.ts`](../onchain/test/SecurityReview.test.ts) | [`3703cd3`](https://github.com/mycyi1994-hash/BASEHACK/commit/3703cd3), [`7cd52b9`](https://github.com/mycyi1994-hash/BASEHACK/commit/7cd52b9), [`0a094de`](https://github.com/mycyi1994-hash/BASEHACK/commit/0a094de), [`c71d1fe`](https://github.com/mycyi1994-hash/BASEHACK/commit/c71d1fe), [`c25c741`](https://github.com/mycyi1994-hash/BASEHACK/commit/c25c741), [`43caebd`](https://github.com/mycyi1994-hash/BASEHACK/commit/43caebd) |
| Status: whether the system is alive now (`/status`, `GET /api/v1/status`), with cron heartbeats | [`lib/status.ts`](../lib/status.ts) | [`5247bd3`](https://github.com/mycyi1994-hash/BASEHACK/commit/5247bd3) |
| Who can do what: every contract's keys and what nobody can do (`/permissions`) | [`lib/stocks/permissions.ts`](../lib/stocks/permissions.ts) | [`1924630`](https://github.com/mycyi1994-hash/BASEHACK/commit/1924630) |
| The in-kind vault against the real c-tokens, by `eth_simulateV1` on the live Base node | [`lib/vault/simulate.ts`](../lib/vault/simulate.ts) | [`49ce1bd`](https://github.com/mycyi1994-hash/BASEHACK/commit/49ce1bd), [`1e28725`](https://github.com/mycyi1994-hash/BASEHACK/commit/1e28725) |
| Server-side RPC failover for Base and Base Sepolia, with the two-endpoint rule for records and, for the one-click quote, two networks that must agree | [`lib/rpc/`](../lib/rpc/) | [`0f46520`](https://github.com/mycyi1994-hash/BASEHACK/commit/0f46520), [`c3eeb71`](https://github.com/mycyi1994-hash/BASEHACK/commit/c3eeb71), [`4789620`](https://github.com/mycyi1994-hash/BASEHACK/commit/4789620) |
| The story of one recorded weekend, and the primitives page (`/weekend`, `/primitives`) | [`lib/story/weekend-record.ts`](../lib/story/weekend-record.ts), [`lib/primitives.ts`](../lib/primitives.ts) | [`e2a4355`](https://github.com/mycyi1994-hash/BASEHACK/commit/e2a4355), [`e7e6406`](https://github.com/mycyi1994-hash/BASEHACK/commit/e7e6406), [`74ac884`](https://github.com/mycyi1994-hash/BASEHACK/commit/74ac884) |
| One-command, resumable, rehearsed deploys; the Base Sepolia deployment; keyless source verification (Sourcify and Blockscout) | [`onchain/README.md`](../onchain/README.md), [`onchain/deployments/`](../onchain/deployments/) | [`8dce346`](https://github.com/mycyi1994-hash/BASEHACK/commit/8dce346), [`f2478f7`](https://github.com/mycyi1994-hash/BASEHACK/commit/f2478f7), [`9e0d546`](https://github.com/mycyi1994-hash/BASEHACK/commit/9e0d546) |
| End-to-end harness with a real test wallet: API-only on the live deployment, and the pages in a browser | [`scripts/e2e-sepolia.mjs`](../scripts/e2e-sepolia.mjs), [`onchain/rehearsal/`](../onchain/rehearsal/) | [`c2d5aca`](https://github.com/mycyi1994-hash/BASEHACK/commit/c2d5aca), [`34a6a3c`](https://github.com/mycyi1994-hash/BASEHACK/commit/34a6a3c), [`394c101`](https://github.com/mycyi1994-hash/BASEHACK/commit/394c101) |
| The desks' first epochs, and the script that starts and settles them (`npm run desk:status`) | [`scripts/desk-epochs.mjs`](../scripts/desk-epochs.mjs), [`onchain/rehearsal/first-epochs.json`](../onchain/rehearsal/first-epochs.json) | [`a80cce4`](https://github.com/mycyi1994-hash/BASEHACK/commit/a80cce4), [`b9a21c0`](https://github.com/mycyi1994-hash/BASEHACK/commit/b9a21c0) |

## After 1 December

| Date | What | Commit |
| --- | --- | --- |
| 8 Dec 2026 | The option desks' first epochs settled on Base Sepolia on the first MAG7 NAV record at or after expiry ($95.790263): calls (strike $102.607220) out of the money, paying nothing; puts (strike $98.583406) in the money, paying $4.189714. Hashes and payouts in [`onchain/rehearsal/first-epochs.json`](../onchain/rehearsal/first-epochs.json). | [`12b2587`](https://github.com/mycyi1994-hash/BASEHACK/commit/12b2587) |

## By day

Commits after the baseline import, merges aside: 67 on 28 Nov, 35 on 29 Nov, 5 on 30 Nov, 14 on 1 Dec
and 1 on 8 Dec 2026. `git log --no-merges --date=short 399c530..HEAD` lists them.
