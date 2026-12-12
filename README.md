# Grabit: programmable stock markets on Base

[![CI](https://github.com/mycyi1994-hash/BASEHACK/actions/workflows/ci.yml/badge.svg)](https://github.com/mycyi1994-hash/BASEHACK/actions/workflows/ci.yml)

**Programmable stock markets on Base, built to stay correct when the oracle sleeps.**

Coinbase's NAV feeds for tokenized stocks on Base update only during US market hours and hold their
last value the rest of the week, while the same stocks' pools trade around the clock. Grabit is a set
of contracts built for that gap: the US session computed on chain, a basket NAV feed with no owner,
Uniswap v4 pools that protect liquidity providers while the market is closed, and options that settle
on the first in-session price after expiry. MAG7, lending, the options desks and the index builder
are demonstrations of those primitives, on Base Sepolia with demo funds that have no value.

[Home](https://grabit-base.gana003.workers.dev/) · [When the market closes](https://grabit-base.gana003.workers.dev/weekend) · [Try it in 3 minutes](https://grabit-base.gana003.workers.dev/start) · [Primitives](https://grabit-base.gana003.workers.dev/primitives) · [Pools](https://grabit-base.gana003.workers.dev/pools) · [Options](https://grabit-base.gana003.workers.dev/options) · [Index builder](https://grabit-base.gana003.workers.dev/indexes) · [MAG7](https://grabit-base.gana003.workers.dev/products/mag7) · [Transparency](https://grabit-base.gana003.workers.dev/products/mag7/transparency) · [Status](https://grabit-base.gana003.workers.dev/status) · [Integrations](https://grabit-base.gana003.workers.dev/developers)

![Home: the US session, the Coinbase NAV feeds and the widest pool-to-feed gap read live, then the four primitives and what was built with them](docs/submission/screenshots/home-right-now.png)

> Testnet demo. MAG7 and dUSD on Base Sepolia are demo tokens with no value. The contracts are deployed
> on Base Sepolia since 30 Nov 2026 ([Deployments](#deployments)); the read-only price contracts meant
> for Base mainnet are not deployed. Not available to US persons.
> One part is not a demo: the one-click basket buy, where a visitor buys Coinbase tokenized stocks on
> Aerodrome with their own USDC from their own wallet on Base mainnet (Grabit holds nothing and issues
> nothing).
> Not an offer of any security or fund and not investment advice; no return is promised. Grabit is an
> independent project, not affiliated with or endorsed by Coinbase, Base, Chainlink, Aerodrome, Uniswap
> or any company whose stock is named here.

**Built for Base Builder Quest: Stocks Maxxing Season (Programmable Stock Markets).** Grabit existed before the quest: the first commit (`399c530`) imports the earlier codebase. The quest-period work is listed with its commits in [`docs/BUILD_PERIOD.md`](docs/BUILD_PERIOD.md) and summarized below.

Quest period: 5 November – 12 December 2026; the submission form is due by 23:59 UTC on 12 Dec 2026. Judging weights as reported by Base's official X rules post: 50% traction (real
on-chain usage), 25% product, 25% build in public; the [web rules](https://www.base.org/stocksmaxxing/rules)
weight criteria equally unless the quest page says otherwise, and it does not. Team wallets are counted
apart from usage, and any demo activity by the team is labelled as such (Rules §13).

<table>
<tr>
<td width="50%"><img src="docs/submission/screenshots/weekend.png" alt="When the market closes: the recorded weekend of 27 to 30 November 2026, stop by stop, with each feed's last update"><br><sub>When the market closes: one recorded weekend, stop by stop, every figure from a fixture.</sub></td>
<td width="50%"><img src="docs/submission/screenshots/primitives.png" alt="Primitives: each contract with its state, what goes wrong without it, its source and the tests that prove it"><br><sub>Primitives: each contract's state now, what goes wrong without it, its source and its tests.</sub></td>
</tr>
<tr>
<td width="50%"><img src="docs/submission/screenshots/pools-closed.png" alt="Pools while the US market is closed: the session guard's answer and the closed-market fee rising from 1% to 5%"><br><sub>Pools while the market is closed: the guard's answer and the fee rising from 1% to 5%.</sub></td>
<td width="50%"><img src="docs/submission/screenshots/options.png" alt="Options: a weekly covered call on MAG7 priced on chain, settled on the first NAV record after expiry"><br><sub>Options: a weekly epoch priced on chain, settled on the first in-session record after expiry.</sub></td>
</tr>
</table>

<sub>The live site on 30 November and 1 December 2026: Base Sepolia, demo funds with no value.</sub>

## Try it in 3 minutes

Open **`/start`**, the judge quick start, on the live app:
<https://grabit-base.gana003.workers.dev/start>

1. See MAG7's NAV and where each price comes from (the demo market on the home page, `/`).
2. Compare each stock's Aerodrome price with its NAV feed in the DEX-vs-NAV gauge. On a weekend it
   says "NAV feed frozen since <time> (US market closed)" and adds the "Weekend indicative value":
   the basket at the pools' 30-minute average, labelled indicative and not a NAV. On a weeknight the
   US session is closed too, but the feeds still update, and the label says that instead.
3. Open Pools (`/pools`) to see the US session now and the closed-market fee each direction pays.
4. Build an index (`/indexes`): pick stocks and weights, and see units per share and the value from
   live Base mainnet feeds.
5. Open Options (`/options`) to see the live weekly epoch (the first ones started on 1 Dec 2026 and expire
   on 8 Dec) and how a call, and on the Puts tab a put, is priced from the latest NAV.
6. Open Transparency (`/products/mag7/transparency`) and let the browser re-check the latest record.

No wallet is needed for any of these. A wallet on Base Sepolia, and test ETH from the in-app faucet,
are needed only to invest with demo dollars (steps 2 to 4 of `/start`: connect, get test ETH and
demo dollars, invest in MAG7 on Base Sepolia).

## Why it matters on Base

Base has Coinbase Tokenized Stocks: tokens such as `AAPLc` and `NVDAc`, issued by Coinbase Onchain
SPV Ltd, with a Chainlink NAV feed for 14 of them on Base mainnet
(`fixtures/base-tokenized-stocks/nav-feeds.json`). The feeds update on a 0.5% move or a 24-hour
heartbeat, during US market hours only. Off-hours they hold the last value, and Base's docs say never
to settle or liquidate against a frozen feed, while the tokens and their Aerodrome pools trade around
the clock. On the weekend of 27 to 30 November 2026 the seven feeds MAG7 reads last updated on Friday
between 15:17 and 19:27 UTC; on Saturday morning NVDAc's deepest pool traded 0.90% below its feed, and
by Sunday afternoon 1.30% above it, a 2.22% move the feed never showed (recorded in
`fixtures/base-tokenized-stocks/`, told stop by stop on `/weekend`). A lending market, an options desk
or a pool that reads the feed as it is acts on Friday's price all weekend. Each primitive below is a
piece a protocol on Base needs to avoid that, and each product page is a demonstration of them.

| Primitive | What it does while the feeds are frozen | Demonstrated by |
| --- | --- | --- |
| Session Guard (`GrabitSessionGuard`) | The US session computed on chain; a strict read reverts `MarketClosed` with the next open | `/weekend`, the pools' fee rule |
| Basket NAV feed (`GrabitFeedNav`) | A basket's NAV from the Coinbase feeds as a Chainlink feed, no owner; refuses a feed past 24 h 15 min or a paused stock | MAG7's price, every index (`/indexes`) |
| Weekend-aware pools (two Uniswap v4 hooks) | Keep trading: 1% rising to 5% for a swap away from the last NAV, 0.30% back toward it | Pools (`/pools`) |
| Session-settled options (`GrabitCallDesk`, `GrabitPutDesk`) | Settle on the first NAV record at or after expiry, never on the frozen feed | Options (`/options`) |
| Publisher gates (`lib/stocks/cycle.ts`) | Record a NAV only in session, with fresh feeds, no paused stock and the pools within 1% | MAG7 (`/products/mag7`), Borrow (`/borrow`), Transparency |
| Index factory (`GrabitIndexFactory`) | Anyone creates an index; each is its own basket NAV feed | Build your own index (`/indexes`) |

## Reading the frozen feed, or building on Grabit

The same weekend, read two ways. The left column is what a contract that reads Coinbase's NAV feed as
it is does; the right is what each Grabit primitive does instead. Figures are from the recorded weekend
of 27 to 30 November 2026 (`/weekend`).

| | Reading the NAV feed as it is | With Grabit's primitives |
| --- | --- | --- |
| Saturday's price | Friday's NAV, while NVDAc's pool moved from 0.90% below it to 1.30% above | `GrabitSessionGuard`'s strict read reverts `MarketClosed(state, nextOpen)`; `GrabitIndicativeNav` gives the pools' 30-minute average, labelled indicative, never a NAV |
| A lending market | New loans and liquidations against Friday's price | The Morpho Blue and Aave-style adapters revert while closed; Borrow stops new loans and liquidations once the last NAV record is an hour old |
| An option expiring on a weekend | Settles on the frozen feed | Settles on the first NAV record at or after expiry |
| A pool's liquidity on a weekend | Traded against at a stale price by anyone who has the news | Swaps away from the last NAV pay 1%, rising to 5%; swaps back toward it pay 0.30% |
| A basket's price on chain | Computed off chain and posted by a trusted publisher | `GrabitFeedNav` computes it on chain from the seven feeds, with no owner; it refuses a stale or paused feed |

## Where this code comes from

The first commit (`399c530`, the baseline import) is the pre-existing Grabit codebase; every commit
after it is quest-period work (`git log --date=short 399c530..HEAD`). What it already had, what was
built during the quest, the hardening that followed and the later settlement of the first option
epochs are in [`docs/BUILD_PERIOD.md`](docs/BUILD_PERIOD.md), each with its commits.

## Built during the quest period

| Primitive | What it does | Code |
| --- | --- | --- |
| `GrabitFeedNav` | Basket NAV computed on chain from the Coinbase NAV feeds, served as a Chainlink `AggregatorV3Interface`; optionally refuses a constituent Coinbase's OracleRegistry marks paused (`ConstituentPaused`). No owner, no setters. | [`contracts/GrabitFeedNav.sol`](contracts/GrabitFeedNav.sol) |
| `GrabitSessionGuard` | Wraps any Chainlink feed and computes the US equity session on chain (NYSE holidays and early closes 2026–2028), in one of two modes fixed at deployment: US trading hours (Mon–Fri 04:00–20:00 New York) or the hours the feeds are live (Sun 20:00 to Fri 20:00). Strict read reverts `MarketClosed`. | [`contracts/GrabitSessionGuard.sol`](contracts/GrabitSessionGuard.sol) |
| Session guard adapters | The guard under existing lending protocols: a Morpho Blue `IOracle` and an Aave-style `latestAnswer()` source that revert `MarketClosed` while the US session is closed. One per integration; with an integrator guide. | [`contracts/adapters/`](contracts/adapters/), [`docs/INTEGRATING_SESSION_GUARD.md`](docs/INTEGRATING_SESSION_GUARD.md) |
| `GrabitIndicativeNav` (weekend indicative value) | While the session is closed and the NAV feeds are frozen, the basket's units at each Aerodrome pool's 30-minute TWAP, on chain and in the app. Labelled indicative, never a NAV; refused when a pool's history is too short, its average is far from its last trade, or the value is over 15% from the last NAV. `sessionAwareValue()` answers the official NAV in session and the indicative value outside it. | [`contracts/GrabitIndicativeNav.sol`](contracts/GrabitIndicativeNav.sol), [`lib/stocks/indicative.ts`](lib/stocks/indicative.ts) |
| `GrabitIndexFactory` | Anyone creates an index of 1 to 10 of 13 Coinbase tokenized stocks; each index is its own `GrabitFeedNav`. | [`contracts/GrabitIndexFactory.sol`](contracts/GrabitIndexFactory.sol), [`app/product-ui/Indexes.tsx`](app/product-ui/Indexes.tsx) |
| Weekend-aware v4 hooks | While the session guard says closed, swaps away from the last NAV pay 1% rising to 5%; swaps toward it pay 0.30%. | [`contracts/GrabitRwaLiquidityHook.sol`](contracts/GrabitRwaLiquidityHook.sol), [`contracts/GrabitRangeLiquidityHook.sol`](contracts/GrabitRangeLiquidityHook.sol), [`lib/stocks/closed-market.ts`](lib/stocks/closed-market.ts) |
| `GrabitCallDesk` | Weekly covered calls on MAG7, priced by Black–Scholes on chain, settled on the first NAV record at or after expiry. No administrator. | [`contracts/GrabitCallDesk.sol`](contracts/GrabitCallDesk.sol), [`contracts/GrabitBlackScholes.sol`](contracts/GrabitBlackScholes.sol), [`lib/calls/`](lib/calls/) |
| `GrabitPutDesk` | Weekly cash-secured puts on MAG7: dUSD collateral, puts on at most collateral ÷ strike shares, Black–Scholes on chain, settled in dUSD on the same first record. No administrator. | [`contracts/GrabitPutDesk.sol`](contracts/GrabitPutDesk.sol), [`lib/puts/`](lib/puts/) |
| Base pricing gates | A NAV record is taken only in the US session, with fresh feeds, the Coinbase Tokenized Stocks API agreeing, no constituent paused in Coinbase's on-chain OracleRegistry, and the Base pools within 1%. | [`lib/stocks/cycle.ts`](lib/stocks/cycle.ts), [`lib/stocks/coinbase-api.ts`](lib/stocks/coinbase-api.ts), [`lib/stocks/oracle-registry.ts`](lib/stocks/oracle-registry.ts) |
| DEX-vs-NAV gauge | Each constituent's Aerodrome pool against its NAV feed, and the basket at the pools against the feeds. Labels frozen feeds off-hours. | [`lib/stocks/dex-nav-gauge.ts`](lib/stocks/dex-nav-gauge.ts), [`app/product-ui/DexNavGauge.tsx`](app/product-ui/DexNavGauge.tsx) |
| Base Account and EIP-6963 wallets | One wallet picker: injected wallets found with EIP-6963, plus Base Account (`@base-org/account` 2.6.0). | [`lib/wallet/providers.ts`](lib/wallet/providers.ts), [`app/product-ui/WalletAccount.tsx`](app/product-ui/WalletAccount.tsx) |
| Builder Codes | When `BASE_BUILDER_CODE` is set, every wallet transaction and every MCP-prepared transaction ends with the ERC-8021 suffix. | [`lib/builder-code.ts`](lib/builder-code.ts) |
| US geoblock | HTTP 451 on transacting paths from the US and its territories, plus a one-time attestation before a wallet's first transaction. | [`lib/geoblock.ts`](lib/geoblock.ts), [`lib/attestation.ts`](lib/attestation.ts) |
| MCP tools | Eleven read-only tools at `/mcp`, including `get_index`, `get_session_status`, `get_mag7_calls` and `get_mag7_puts`. None signs or sends. | [`app/mcp/tools.ts`](app/mcp/tools.ts) |
| One confirmation (EIP-5792) | Where the wallet batches (Base Account does), an exact approval and the action it allows go as one `wallet_sendCalls`, simulated first with `eth_simulateV1`, behind the same geoblock and attestation checks. Untested with a real wallet. | [`lib/wallet/batch.ts`](lib/wallet/batch.ts), [`app/product-ui/WalletBatch.ts`](app/product-ui/WalletBatch.ts) |
| Gas sponsorship (off) | A policed proxy to a CDP paymaster on Base Sepolia for the app's own contracts. **Off until `CDP_PAYMASTER_URL` is configured**, which it is not. | [`lib/paymaster/`](lib/paymaster/) |
| One-click basket buy (enabled 29 Nov 2026) | Buying MAG7's seven Coinbase tokenized stocks (or a created index's stocks) on Base mainnet with the wallet's own USDC through the Aerodrome pools, in one batch where the wallet batches. **Enabled by the owner's decision of 29 Nov 2026** (`ONE_CLICK_BUY_ENABLED` is `"true"`), from the visitor's own wallet; Grabit holds nothing and issues nothing. Caps: $25 an order, $50 a wallet a day. US geoblock and attestation. Refused when the US session is closed, a feed is stale, a token is paused (Coinbase API or OracleRegistry) or a pool is more than 1% from its feed. The server's quote, which sets each swap's minimum, reads Base through the operator's own endpoint or Base's RPC, and otherwise only when two public endpoints on different networks return the same block hash and byte-identical answers (decided 1 Dec 2026). Still untested with a real wallet and real USDC until the owner's own first small order. To switch it off, set the var to `"false"` in `vite.config.ts` and redeploy. | [`lib/oneclick/`](lib/oneclick/), [`lib/rpc/agreement.ts`](lib/rpc/agreement.ts), [`app/product-ui/OneClickBuy.tsx`](app/product-ui/OneClickBuy.tsx) |
| Farcaster mini app | A mini app manifest at `/.well-known/farcaster.json` and embed tags; the host's wallet is offered first inside a mini app host. | [`lib/miniapp.ts`](lib/miniapp.ts) |

The hardening, operations and proof that followed (29 Nov – 1 Dec 2026), and the Base port itself, are listed by commit in [`docs/BUILD_PERIOD.md`](docs/BUILD_PERIOD.md).

## Base integrations used

- Coinbase Tokenized Stocks on Base mainnet (seven MAG7 constituents; 13 in the index universe).
- Coinbase's Chainlink NAV feeds on Base mainnet (`latestRoundData`, `description`, `decimals`).
- Coinbase Tokenized Stocks API (`/v1/tokenized-stocks`, `/v1/tokenized-stocks/nav-feeds`), public,
  no key.
- Aerodrome Slipstream c-token/USDC pools on Base mainnet (`slot0`, as the second price check).
- Base Sepolia (84532) as the settlement rail; Base mainnet (8453) for reads and the read-only
  contracts.
- Base Account (`@base-org/account` 2.6.0) and EIP-6963 injected wallets.
- Base Builder Codes (ERC-8021 suffix; Base Account through `attribution.dataSuffix`).
- Uniswap v4 hooks on Base Sepolia (Uniswap's own PoolManager, `0x05E7…3408`).
- `eth_simulateV1` on the public Base node, for the vault against the real B20 tokens and before
  every batch a wallet is asked to send.
- Source verification without an explorer key: Sourcify (`npm run verify:sourcify` in `onchain/`,
  every contract an exact match) and the Basescan files (`npm run verify:export`).

## Real tokens: the in-kind vault on Base mainnet, by simulation

`GrabitBasketVault` creates and redeems a basket share against the stocks themselves. It is **not
deployed**, and a Hardhat fork cannot run it against the real tokens: Coinbase tokenized stocks are B20
tokens, native precompiles of the Base node. The public Base node can simulate them, so the whole path
was run with `eth_simulateV1` against the real AAPLc, MSFTc, NVDAc, AMZNc, METAc, TSLAc and GOOGLc and
their Aerodrome pools. Nothing was signed or sent, and no real funds were used: the simulated account's
USDC is a balance override inside the simulation.

<!-- vault-simulation:start (written by npm run simulate:vault) -->
Recorded at Base mainnet block 63903202 (2026-11-29T16:50:16Z): a simulated account with $200 of simulated USDC
deployed the vault, bought the seven tokens through the Aerodrome router, created 1.96 shares in kind and
redeemed them (0.78 from a second account, the rest from the first). 23 of 23 checks passed.

| Token | Bought on Aerodrome | Delivered to the vault | Returned on redemption | Left in the vault |
| --- | --- | --- | --- | --- |
| AAPLc | 0.07938019 | 0.07816402 | 0.07816398 | 0.00000004 |
| MSFTc | 0.05749880 | 0.05659410 | 0.05659406 | 0.00000004 |
| NVDAc | 0.18855024 | 0.18720764 | 0.18720760 | 0.00000004 |
| AMZNc | 0.11153645 | 0.11007259 | 0.11007255 | 0.00000004 |
| METAc | 0.04524582 | 0.04451027 | 0.04451023 | 0.00000004 |
| TSLAc | 0.07087945 | 0.07018663 | 0.07018659 | 0.00000004 |
| GOOGLc | 0.10221910 | 0.10139806 | 0.10139802 | 0.00000004 |

Gas in the simulation: deployment 1,705,784, the seven swaps 2,492,268, `create` 396,714,
the two `redeem` calls 332,251 and 207,691.

- **Multiplier.** AAPLc's multiplier set from 1.0005 to 2.0010 and NVDAc's multiplier set from 1.0005 to 0.5003 between creation and
  redemption (written to the tokens' storage in the simulation): `balanceOf(vault)` and `holdingsPerShare()` did not
  change (AAPLc 7816402 → 7816402 base units, `balanceOfUI` 7820313 → 15640626; NVDAc 18720764 → 18720764 base units, `balanceOfUI` 18730834 → 9365417),
  and the redemption paid the same amounts. B20 balances are raw units; the multiplier is a display scale (ERC-8056).
- **Transfer policy.** All seven tokens use transfer policy 5 (a blocklist) for sender, receiver and caller, and it
  authorizes the vault's address today. With the vault placed on it in the simulation, a transfer to the vault
  reverted `PolicyForbids` and `redeem` reverted `TransferFailed`: the tokens' issuer could freeze everything such a vault holds.
<!-- vault-simulation:end -->

Reproduce it with `npm run simulate:vault` (after `npm ci` at the root and in `onchain/`; reads only,
no key). The calls are built in [`lib/vault/simulate.ts`](lib/vault/simulate.ts), the node's answers are
recorded in [`fixtures/base-tokenized-stocks/vault-simulation.json`](fixtures/base-tokenized-stocks/vault-simulation.json),
and `tests/vault-simulation.test.mjs` rebuilds every call from the record and reads the answers again
without the network. What it does not show: a real transaction, a real wallet, or how the vault would
behave under a pause of a token's transfers (not simulated).

## Verify it yourself

- **In the browser.** Transparency recomputes the latest NAV record and checks it against the Base
  feeds and pools. Each `/indexes/<address>` page compares the index's on-chain `navStatus()` with
  the NAV recomputed from the feeds at the same block.
- **Evidence file.** Download the evidence file from Integrations (`/developers`), then:

  ```sh
  npm run verify:evidence -- mag7-evidence.json            # document checks + Base Sepolia receipt
  npm run verify:evidence -- mag7-evidence.json --offline  # document checks only
  ```

- **Is it alive right now.** `/status` (and `GET /api/v1/status`) shows the last NAV record and its
  age, the last record attempt and what stopped it, each pricing gate, the scheduled jobs' heartbeats,
  the connection to Base Sepolia, which contracts are deployed and the commit the app was built from.
  `npm run smoke:live` checks a deployed build from outside: every judged page in Chromium at desktop and
  390 px (status, h1, no script error, no horizontal scroll), the public API, the session API, the
  mini app manifest and the MCP tool list, and warns when the serving commit is not `origin/main`.
  Every part is LIVE, STALE with its time or UNAVAILABLE with the reason.
- **End to end with a real test wallet, after deployment.** `E2E_PRIVATE_KEY=0x… E2E_SITE=https://<the
  app> npm run e2e:sepolia` drives the deployed app in Chromium with an injected test wallet pinned to
  Base Sepolia and asserts every step on chain; `E2E_API_ONLY=1` sends the app's own calldata without
  the pages and works from anywhere (the app refuses transacting from the United States, so the
  browser mode is run from elsewhere). Two runs, both with the team's test wallet (team activity,
  counted apart from usage):
  - **The pages, 1 Dec 2026:** Chromium drove the app's own pages through connect (EIP-6963), the
    attestation, invest, Portfolio, Transparency, redeem, collateral and a loan, liquidity, a put
    deposit and a put, a call deposit and a call: **17 steps passed, 19 transactions confirmed on
    Base Sepolia**, each receipt read back
    ([`onchain/rehearsal/e2e-sepolia-browser.json`](onchain/rehearsal/e2e-sepolia-browser.json)).
    The pages were served by this repository's dev server against the deployed contracts, because
    the deployed app shows this US host the region notice; the same clicks on the deployed app from
    a browser outside the United States are the owner's remaining check.
  - **The deployed contracts, 30 Nov 2026:** the API-only mode passed nine steps with 12 transactions
    ([`onchain/rehearsal/e2e-sepolia-live.json`](onchain/rehearsal/e2e-sepolia-live.json)).
  `npm run e2e:local` proves the harness on a local chain ([`onchain/rehearsal/e2e-local.json`](onchain/rehearsal/e2e-local.json)).
- **Live Base mainnet reads.** `npm run stocks:check` reads the pinned tokens, feeds and pools.
- **The in-kind vault against the real tokens.** `npm run simulate:vault` simulates it on the public
  Base node (see "Real tokens" above); nothing is sent.
- **Base mainnet fork runs** (in `onchain/`, no key, nothing sent):

  ```sh
  npm run fork:feed-nav        # GrabitFeedNav vs the app's NAV from the same feed reads
  npm run fork:index-factory   # GrabitIndexFactory: two indexes, units vs the app's preview
  ```

  Recorded results: [`feed-nav-fork-run.json`](fixtures/base-tokenized-stocks/feed-nav-fork-run.json)
  (block 63287574: `latestRoundData()` answered `10000000005`, identical to the app's arithmetic,
  gas estimate 195,016) and
  [`index-factory-fork-run.json`](fixtures/base-tokenized-stocks/index-factory-fork-run.json)
  (two indexes, units identical to the app's preview, `createIndex` gas 1,296,565 for four
  constituents and 1,112,096 for two).

## For integrators

`GrabitFeedNav` is a Chainlink `AggregatorV3Interface` with 8 decimals. `navStatus()` reports
without reverting.

```solidity
interface IGrabitFeedNav {
    function decimals() external view returns (uint8); // 8
    function latestRoundData()
        external view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);
    // status: 0 Ok, 1 FeedCallFailed, 2 WrongDecimals, 3 NonPositiveAnswer, 4 NoUpdateTime,
    //         5 UpdateInFuture, 6 StaleFeed, 7 IncompleteRound, 8 AnswerTooLarge, 9 RoundIdOverflow
    function navStatus()
        external view
        returns (int256 nav, uint256 oldestUpdatedAt, uint8 status, uint256 index, uint80 roundId);
}

contract BasketReader {
    IGrabitFeedNav public immutable nav;
    constructor(address nav_) { nav = IGrabitFeedNav(nav_); }

    /// Reverts with the feed's own error if any constituent is stale or bad.
    function price() external view returns (int256 answer, uint256 updatedAt) {
        (, answer,, updatedAt,) = nav.latestRoundData();
    }

    /// For UIs and keepers: never reverts.
    function priceOrReason() external view returns (int256 value, uint8 status, uint256 failingFeed) {
        (value,, status, failingFeed,) = nav.navStatus();
    }
}
```

`GrabitSessionGuard` wraps any feed (a Coinbase NAV feed or a `GrabitFeedNav`). Its
`latestRoundData()` reverts `MarketClosed(state, nextOpen)` outside Mon–Fri 04:00–20:00 New York,
on NYSE holidays and from 17:00 on NYSE's early-close days, so a settlement never uses a frozen price.
That is its `Extended` mode. A guard deployed in `FeedHours` mode is open whenever the feeds are live,
Sunday 20:00 to Friday 20:00 New York including the nights, which is what a lending market wants;
[`docs/INTEGRATING_SESSION_GUARD.md`](docs/INTEGRATING_SESSION_GUARD.md) says which to choose.

```solidity
interface IGrabitSessionGuard {
    // state: 0 Open, 1 Weekend, 2 Holiday, 3 BeforeOpen, 4 AfterClose, 5 CalendarExpired, 6 EarlyClose
    error MarketClosed(uint8 state, uint256 nextOpen);
    function isSessionOpen() external view returns (bool);
    function sessionStatus() external view returns (uint8 state, uint256 nextOpen, uint256 closesAt);
    function latestRoundData() // reverts MarketClosed while closed
        external view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);
    function latestRoundDataUnchecked() // never checks the session
        external view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);
}

contract Settler {
    IGrabitSessionGuard public immutable guard;
    constructor(address guard_) { guard = IGrabitSessionGuard(guard_); }

    function settlementPrice() external view returns (int256 answer) {
        // Outside the session this reverts MarketClosed(state, nextOpen); the caller learns when to retry.
        (, answer,,,) = guard.latestRoundData();
    }

    function canSettleNow() external view returns (bool) {
        return guard.isSessionOpen(); // about 8,700 gas with the call
    }
}
```

A full example with a staleness check is in
[`contracts/examples/SessionAwareConsumer.sol`](contracts/examples/SessionAwareConsumer.sol).

**A weekend reference.** [`GrabitIndicativeNav`](contracts/GrabitIndicativeNav.sol) values a
`GrabitFeedNav`'s basket at the Aerodrome Slipstream pools' TWAP while the feeds are frozen. It is
shaped like a Chainlink feed (`description()` ends " indicative (DEX TWAP)") so it can be read, and
it is not a NAV: use it for display and quoting bands, never to settle, lend or liquidate.
`indicativeStatus()` gives the value, the frozen NAV, the gap and a reason code without reverting;
`sessionAwareValue()` returns `(value, source, updatedAt)` with `source` 0 for the official NAV (US
session open) and 1 for the indicative TWAP (closed). `GET /api/v1/mag7/dex-gauge` carries the same
figure in `indicative` while the session is closed.

**Lending protocols.** [`docs/INTEGRATING_SESSION_GUARD.md`](docs/INTEGRATING_SESSION_GUARD.md) is the
integrator guide: the session and its limits, gas, and two adapters deployed per integration.
[`GrabitMorphoOracle`](contracts/adapters/GrabitMorphoOracle.sol) is a Morpho Blue `IOracle` (1e36-scaled
`price()`, Morpho's own scale factor) over a guarded feed: while the US session is closed it reverts
`MarketClosed`, so the market's borrows and liquidations wait for the next session.
[`GrabitGuardedAggregator`](contracts/adapters/GrabitGuardedAggregator.sol) adds `latestAnswer()` for
Aave-style oracles, with the same revert and never a zero answer. `npm run fork:guard-adapters` in
`onchain/` runs both around the real Coinbase NVDA feed on a Base mainnet fork.
From 2029-01-01 00:00 New York the guard reports `CalendarExpired` and stays closed; a later calendar
is a new deployment.

Off chain: the read-only REST API is described at `/api/v1/openapi.json` (`GET /api/v1/mag7`,
`/api/v1/mag7/dex-gauge`, `/api/v1/mag7/pools`, `/api/v1/mag7/calls`, `/api/v1/indexes`, …), the MCP
server is at `/mcp`, and `/llms.txt` describes the site for agents.

## Architecture

```mermaid
flowchart LR
  subgraph Mainnet["Base mainnet (8453): reads, and the visitor's own one-click buy"]
    Feeds["Coinbase Chainlink NAV feeds"]
    Pools["Aerodrome Slipstream c-token/USDC pools"]
    MainC["GrabitFeedNav, GrabitSessionGuard,<br/>GrabitIndexFactory (not deployed)"]
  end
  API["Coinbase Tokenized Stocks API"]
  subgraph Worker["App Worker (Cloudflare)"]
    Cron["Crons: NAV record every 5 min,<br/>activity, snapshots"]
    Web["Pages, REST API, MCP"]
    D1[("D1")]
  end
  Relayer["Settlement relayer<br/>(only key holder)"]
  Keeper["Keeper"]
  subgraph Sepolia["Base Sepolia (84532), demo funds"]
    Reg["GrabitNavRegistry"]
    Fund["GrabitBasketFund (MAG7), dUSD"]
    Hooks["v4 hooks + GrabitSessionGuard"]
    Desk["GrabitCallDesk, lending, pools"]
  end
  Browser["Browser verification"]

  Feeds --> Cron
  Pools --> Cron
  API --> Cron
  Cron --> D1
  Cron -->|"signed record request"| Relayer
  Relayer -->|"NAV record"| Reg
  Reg --> Fund
  Reg --> Hooks
  Reg --> Desk
  Keeper --> Hooks
  MainC -. reads .-> Feeds
  Web --> Browser
  Browser -->|"re-reads"| Feeds
  Browser -->|"re-reads"| Pools
  Browser -->|"re-reads"| Reg
  Browser -->|"user's own createIndex"| MainC
```

## Deployments

The Base Sepolia stack was deployed on 30 Nov 2026 from commit `d2644a8`
(record: [`onchain/deployments/base-sepolia.json`](onchain/deployments/base-sepolia.json); an earlier
partial stage of 29 Nov is kept in [`onchain/deployments/archive/`](onchain/deployments/archive/), unused).
Addresses are recorded from the deployment, never by hand; the app's pins
([`lib/deployment-generated.ts`](lib/deployment-generated.ts)) are generated from the record. Every
contract's source is verified on Sourcify as an exact match, and on Blockscout
([`onchain/deployments/verification/base-sepolia/`](onchain/deployments/verification/base-sepolia/README.md));
Basescan's own verification needs an API key and is not done.
Nothing is deployed on Base mainnet.

| Contract or service | Network | Address or URL | Verified source |
| --- | --- | --- | --- |
| App | Cloudflare Worker | <https://grabit-base.gana003.workers.dev> ([status](https://grabit-base.gana003.workers.dev/status)) | |
| `GrabitNavRegistry` | Base Sepolia | [`0x6ca0207434E8c97eE3981AbA9f47DE35245A5760`](https://sepolia.basescan.org/address/0x6ca0207434E8c97eE3981AbA9f47DE35245A5760) | [Sourcify](https://repo.sourcify.dev/84532/0x6ca0207434E8c97eE3981AbA9f47DE35245A5760) |
| `GrabitDemoDollar` (dUSD) | Base Sepolia | [`0x9E9671D355385f29E2c61c9dD332a761E54FB2c6`](https://sepolia.basescan.org/address/0x9E9671D355385f29E2c61c9dD332a761E54FB2c6) | [Sourcify](https://repo.sourcify.dev/84532/0x9E9671D355385f29E2c61c9dD332a761E54FB2c6) |
| `GrabitBasketFund` (MAG7) | Base Sepolia | [`0x710aCBf23636dDbae7eb0c42999deF02a174B9D1`](https://sepolia.basescan.org/address/0x710aCBf23636dDbae7eb0c42999deF02a174B9D1) | [Sourcify](https://repo.sourcify.dev/84532/0x710aCBf23636dDbae7eb0c42999deF02a174B9D1) |
| `GrabitNavFeed` | Base Sepolia | [`0x397C73D4c68F765cf9C7bf01Ea5EBf01F3E0144F`](https://sepolia.basescan.org/address/0x397C73D4c68F765cf9C7bf01Ea5EBf01F3E0144F) | [Sourcify](https://repo.sourcify.dev/84532/0x397C73D4c68F765cf9C7bf01Ea5EBf01F3E0144F) |
| `GrabitSessionGuard` (around `GrabitNavFeed`, US trading hours) | Base Sepolia | [`0xAef72D973052727a6d45b447643091F56CDBa810`](https://sepolia.basescan.org/address/0xAef72D973052727a6d45b447643091F56CDBa810) | [Sourcify](https://repo.sourcify.dev/84532/0xAef72D973052727a6d45b447643091F56CDBa810) |
| `GrabitMag7Pool` | Base Sepolia | [`0xd80db0040b8b0aCf5c0dF8B702b9F1D926585949`](https://sepolia.basescan.org/address/0xd80db0040b8b0aCf5c0dF8B702b9F1D926585949) | [Sourcify](https://repo.sourcify.dev/84532/0xd80db0040b8b0aCf5c0dF8B702b9F1D926585949) |
| `GrabitNavArbitrage` | Base Sepolia | [`0xe5077Ca7C33538b27ae194Ced1605217C34dADF6`](https://sepolia.basescan.org/address/0xe5077Ca7C33538b27ae194Ced1605217C34dADF6) | [Sourcify](https://repo.sourcify.dev/84532/0xe5077Ca7C33538b27ae194Ced1605217C34dADF6) |
| `GrabitLendingMarket` | Base Sepolia | [`0xAcdc39620c9d0908764B6B4db3f0514832Bdd4f3`](https://sepolia.basescan.org/address/0xAcdc39620c9d0908764B6B4db3f0514832Bdd4f3) | [Sourcify](https://repo.sourcify.dev/84532/0xAcdc39620c9d0908764B6B4db3f0514832Bdd4f3) |
| `GrabitCallDesk` | Base Sepolia | [`0xD8F612ab82811188474665CdE66B4aa0c5d6E7B9`](https://sepolia.basescan.org/address/0xD8F612ab82811188474665CdE66B4aa0c5d6E7B9) | [Sourcify](https://repo.sourcify.dev/84532/0xD8F612ab82811188474665CdE66B4aa0c5d6E7B9) |
| `GrabitPutDesk` | Base Sepolia | [`0x99d762F6a6c67B597aE04e1559Afa29B472c59Dd`](https://sepolia.basescan.org/address/0x99d762F6a6c67B597aE04e1559Afa29B472c59Dd) | [Sourcify](https://repo.sourcify.dev/84532/0x99d762F6a6c67B597aE04e1559Afa29B472c59Dd) |
| `GrabitRwaLiquidityHook` (Uniswap v4) | Base Sepolia | [`0xD8C0454300D1381656890BFC5Bce40E52AF6e8c0`](https://sepolia.basescan.org/address/0xD8C0454300D1381656890BFC5Bce40E52AF6e8c0) | [Sourcify](https://repo.sourcify.dev/84532/0xD8C0454300D1381656890BFC5Bce40E52AF6e8c0) |
| `GrabitV4Router` | Base Sepolia | [`0x900EBd70Aca637D32C08034AF99518Ef0c59eC4b`](https://sepolia.basescan.org/address/0x900EBd70Aca637D32C08034AF99518Ef0c59eC4b) | [Sourcify](https://repo.sourcify.dev/84532/0x900EBd70Aca637D32C08034AF99518Ef0c59eC4b) |
| `GrabitRangeLiquidityHook` (Uniswap v4) | Base Sepolia | [`0x0B293ac373690D36167bB9f01A46f88F6d21E8C0`](https://sepolia.basescan.org/address/0x0B293ac373690D36167bB9f01A46f88F6d21E8C0) | [Sourcify](https://repo.sourcify.dev/84532/0x0B293ac373690D36167bB9f01A46f88F6d21E8C0) |
| `GrabitRangeArbitrage` | Base Sepolia | [`0x5D16fe1814e4a42dBdA27448d69E01B6be58FBaE`](https://sepolia.basescan.org/address/0x5D16fe1814e4a42dBdA27448d69E01B6be58FBaE) | [Sourcify](https://repo.sourcify.dev/84532/0x5D16fe1814e4a42dBdA27448d69E01B6be58FBaE) |
| Uniswap v4 `PoolManager` (Uniswap's own) | Base Sepolia | [`0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408`](https://sepolia.basescan.org/address/0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408) | |
| `GrabitFeedNav` (MAG7) | Base mainnet | not deployed | |
| `GrabitSessionGuard` (US trading hours, and feed hours) | Base mainnet | not deployed | |
| `GrabitIndexFactory` | Base mainnet | not deployed | |

Operator wallets on Base Sepolia, all counted as team wallets and apart from usage
([`lib/stocks/team-wallets.ts`](lib/stocks/team-wallets.ts)): administrator
[`0x557029046dFd54Db6627A66618330efe6564371B`](https://sepolia.basescan.org/address/0x557029046dFd54Db6627A66618330efe6564371B), settlement relayer (the registry's publisher) [`0x96f8b0Cb034D0e2FDBF7D5C9C2589F077EF07e8B`](https://sepolia.basescan.org/address/0x96f8b0Cb034D0e2FDBF7D5C9C2589F077EF07e8B), arbitrage keeper
[`0xD99f9dEf9b60324AfE8306F05EfAB2265D82F129`](https://sepolia.basescan.org/address/0xD99f9dEf9b60324AfE8306F05EfAB2265D82F129), test ETH faucet [`0x6b213B91950B0ca1e0785634E266a1a3f1E03233`](https://sepolia.basescan.org/address/0x6b213B91950B0ca1e0785634E266a1a3f1E03233), and the end-to-end test wallet
[`0x15B94d3370194bFA3238F08f467063712079E8Cc`](https://sepolia.basescan.org/address/0x15B94d3370194bFA3238F08f467063712079E8Cc).

Mainnet contracts are read-only: they hold no funds and issue nothing. Deploying them costs real gas
and needs the owner's approval.

## Tests and security

| Suite | Command | Result (1 Dec 2026) |
| --- | --- | --- |
| App (typecheck, clean build, tests) | `npm test` | 501 passing, 0 failing |
| Contracts (Hardhat) | `cd onchain && npm test` | 302 passing, 0 failing |
| Relayer | `cd relayer && npm test` | 46 passing, 0 failing |

- CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs the three suites above and Slither
  on every push and pull request. The tests need no network: Base reads come from recorded fixtures.
- Static analysis: Slither 0.11.6 over every contract (`npm run analyze` in `onchain/`). No High
  finding is open: the nine High results are triaged false positives (`weak-prng` on the session
  guard's calendar arithmetic and `reentrancy-balance` on the undeployed vault's fee-on-transfer
  check), each named by detector, file and function in
  [`onchain/slither-triage.json`](onchain/slither-triage.json); CI fails on any other High. Each
  finding is triaged in [`docs/STATIC_ANALYSIS.md`](docs/STATIC_ANALYSIS.md).
- An internal adversarial review of every contract (29 Nov 2026, not an audit) is in
  [`docs/SECURITY_REVIEW.md`](docs/SECURITY_REVIEW.md): three Medium findings fixed, each with a test
  that failed before the fix (`onchain/test/SecurityReview.test.ts`), and seeded property tests of
  the fund, the lending market, both options desks, both Uniswap v4 hooks and the index factory
  (`onchain/test/Invariants.test.ts`). [`docs/THREAT_MODEL.md`](docs/THREAT_MODEL.md) is the threat
  model, and the **Who can do what** page (`/permissions`, `GET /api/v1/permissions`) lists every
  contract's keys with the test or source line behind each statement.
- The session guard is tested against the app's calendar at every hour boundary from 30 Dec 2025 to
  2 Jan 2028 and one second either side of every open and close.
- The call desk's on-chain premium is within 1 micro of the app's function over 1,620 inputs.
- **The contracts are not audited.** See [`SECURITY.md`](SECURITY.md) for roles, trust and how to
  report a problem.

### Compliance (Official Rules §6)

- No trading for US users. Transacting paths answer HTTP 451 to the US, PR, GU, VI, AS, MP and UM,
  and every visitor confirms "I am not a U.S. person and I am not in the United States" before a
  wallet's first transaction. The country check is a network location; a VPN changes it.
- Demo funds, with one exception. MAG7, dUSD and the call and put desks run on Base Sepolia with demo
  dollars that have no value. Grabit takes no real deposits or withdrawals and has no custody. The
  exception is the one-click basket buy below, where the funds are the visitor's own and never pass
  through Grabit.
- No shareholder rights. Neither MAG7 nor a user-created index is a share of any company, and neither
  gives voting, dividend or other shareholder rights. A user-created index is a price, not a token.
- On Base mainnet the app itself only reads (Coinbase's feeds and the Aerodrome pools) and holds no
  key. It asks a wallet to send there in two cases: a user's own `createIndex`, once the factory is
  deployed, and the one-click basket buy.
- The one-click basket buy is a real-funds path, enabled by the owner's decision of 29 Nov 2026
  (`ONE_CLICK_BUY_ENABLED` is `"true"`). From their own wallet a visitor buys Coinbase tokenized
  stocks with their own USDC on Aerodrome's pools, and the tokens go straight to that wallet. Grabit
  never holds the funds, issues nothing, takes no fee and gives no advice. It is not available to U.S.
  persons: the server check every order needs answers 451 to the US and its territories, and the
  wallet's attestation is required. At most $25 an order and $50 a wallet a day; refused while the US
  session is closed, a feed is stale, a token is paused or a pool is more than 1% from its feed. It
  is still untested with a real wallet and real USDC until the owner's own first small order. To
  switch it off, set the var to `"false"` in `vite.config.ts` and redeploy.
- No affiliation. Grabit reads Coinbase's NAV feeds, the Coinbase Tokenized Stocks API and the
  Aerodrome pools as public data. It has no partnership with, endorsement by or sponsorship from
  Coinbase, Base, Chainlink, Aerodrome, Uniswap or any listed company.
- No offer and no promised return. Nothing here is an offer to buy or sell a security or a fund.
  Pool fees, lending interest and call and put premiums are paid in demo dollars with no value. In
  the one-click basket buy Grabit is not a party to the purchase: the visitor's wallet trades with
  Aerodrome's pools.
- Not investment advice. The audit of the public copy is in [`docs/COMPLIANCE.md`](docs/COMPLIANCE.md),
  and `tests/compliance.test.mjs` scans the rendered pages, llms.txt, OpenAPI, MCP and these docs.

## Prior work and what is different

The pre-existing Grabit codebase, built before the quest period, is the first commit (`399c530`).
It was a demo basket fund on another testnet, priced from another price source. It already had the
NAV registry, a Chainlink-shaped NAV feed of the registry, the basket fund and its demo dollar, an
in-kind vault, a lending market, a constant-product pool and its arbitrage contract, two Uniswap v4
hooks without session awareness and their router, browser verification of NAV records, the evidence
file, the MCP server, the public REST API and the Cloudflare Workers and D1 stack. None of the Base
price source, the Base contracts listed above, the session rules, the wallets, Builder Codes or the
geoblock existed in it.

## Next steps and how it could be paid for (not built)

None of this is built or decided. The next steps are the ones the repository already names:

- **Base mainnet, read-only contracts.** `GrabitFeedNav` for MAG7, its two `GrabitSessionGuard`s and
  `GrabitIndexFactory` are tested on a Base mainnet fork and not deployed (Deployments, above). Each
  deployment needs the owner's approval.
- **The in-kind vault.** `GrabitBasketVault` has run against the real c-tokens only by `eth_simulateV1`;
  it is not deployed.
- **The one-click basket buy** is enabled behind its caps and gates, and is still untested with a real
  wallet and real USDC until the owner's own first small order.
- **Gas sponsorship** is built and off until a paymaster is configured.

How it could be paid for: the primitives are MIT-licensed and free to read, and none of them charges
Grabit a fee. The one direction considered is the For issuers page's: pricing and verification for an
issuer's own basket on Base, agreed individually, where any real-money launch needs a licensed issuer,
custody arrangements and appropriate reviews. No paid service is offered.

## Reproduce locally

Requires Node.js and npm.

```sh
npm ci
npm run dev                          # the app, reading the contracts pinned on Base Sepolia
npm run stocks:check                 # live reads of the Base mainnet tokens, feeds and pools
npm test                             # typecheck, clean build, full suite

cd onchain && npm ci && npm test
npm run fork:feed-nav                # Base mainnet fork runs; no key needed
npm run fork:index-factory

cd ../relayer && npm ci && npm test
```

Configuration is documented in `.env.example`. Never commit a `.env` file or a key.

## License

[MIT](LICENSE), copyright 2026 Grabit contributors. The Solidity contracts carry
`SPDX-License-Identifier: MIT`.
