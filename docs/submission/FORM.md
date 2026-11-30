# Submission form: draft answers

Draft for the official submission form of Base Builder Quest: Stocks Maxxing Season. Rules §6(2)
asks the form to "clearly describe what was built during the Quest Period". Every fact here comes
from the repository; fill each `FILL` marker before submitting.

The form is due by **11:59 PM UTC on Sat 12 Dec 2026** (quest FAQ); our target is **Thu 10 Dec**,
with the X post (video, @buildonbase) the same day (`CHECKLIST.md`).

## Project name

Grabit

## One-liner

Programmable stock markets on Base, built to stay correct when the oracle sleeps: an on-chain
US-session calendar, an owner-less basket NAV feed, weekend-aware v4 pools and session-settled
options for Coinbase tokenized stocks.

## Track

Programmable Stock Markets

## Description (≤ 150 words)

Programmable stock markets on Base, built to stay correct when the oracle sleeps. Coinbase's NAV
feeds for tokenized stocks on Base update only during US market hours and hold their last value the
rest of the week, while the same stocks' pools trade around the clock. Grabit is a set of contracts
built for that gap. `GrabitSessionGuard` computes the US session on chain and refuses a frozen price.
`GrabitFeedNav` computes a basket's NAV from the feeds as a standard Chainlink feed, with no owner.
Two Uniswap v4 hooks keep pools trading on weekends and charge more to swaps away from the last NAV.
Option desks settle on the first in-session record after expiry. MAG7, lending, options and the
index builder demonstrate those primitives, deployed on Base Sepolia with demo funds that have no
value. No US users. One capped exception: buying the stocks from your own wallet.

## Description (≤ 300 words)

Programmable stock markets on Base, built to stay correct when the oracle sleeps.

Coinbase tokenized stocks on Base (`AAPLc`, `NVDAc` and others) have Chainlink NAV feeds on Base
mainnet for 14 tokens. The feeds update on a 0.5% move or a 24-hour heartbeat, during US market
hours only. Off-hours they hold the last value, while the tokens' Aerodrome pools trade around the
clock. On the weekend of 27 to 30 November 2026 we recorded NVDAc's pool 0.90% below its frozen feed
on Saturday and 1.30% above it on Sunday (`/weekend`). Grabit is a set of contracts built for that
gap:

- `GrabitSessionGuard` computes the US equity session on chain, NYSE holidays included. Its strict
  read reverts `MarketClosed(state, nextOpen)`.
- `GrabitFeedNav` computes a basket's NAV on chain from the Coinbase feeds and serves it as a
  Chainlink feed. No owner, no setters; it refuses a stale or paused feed.
- Two Uniswap v4 hooks keep pools trading while the market is closed: 1% rising to 5% for a swap
  away from the last NAV, 0.30% back toward it.
- `GrabitCallDesk` and `GrabitPutDesk` price weekly options by Black–Scholes on chain and settle on
  the first NAV record at or after expiry, never on the frozen feed.
- The NAV publisher records only in session, with fresh feeds, no paused token and the Base pools
  within 1%. `GrabitIndexFactory` lets anyone create an index with its own on-chain price.

MAG7 (a demo basket), lending, the options desks and the index builder are
demonstrations of those primitives, deployed on Base Sepolia since 30 November 2026 with demo funds
that have no value. The browser re-checks every record against Base mainnet. Ten read-only MCP tools serve
agents.

Closed to US users. Demo funds, except buying the stocks from your own wallet (capped). Not audited.

## What was built during the quest period

The first commit, `399c530`, is the pre-existing codebase. All 46 commits after it (44 excluding
merges) are quest-period work, dated 28 Nov 2026 (`git log --format='%h %ad %s' --date=short
399c530..HEAD`). Together they change 478 files (20,213 lines added, 35,662 removed).

- **Base plan and recorded Base data.** Verified Coinbase API, NAV feed, pool and holiday data
  recorded as fixtures: `7a734c3`, `0740cf4`, `c2b54a2`.
- **Base Sepolia settlement rail.** The relayer and app sign and settle for Base Sepolia only; the
  previous testnet and its products were removed: `ac94784`, `8afd4b4`, `8a8da9b`, `21bfc69`.
- **Base pricing gates and Coinbase Tokenized Stocks API.** MAG7 priced from the seven Coinbase NAV
  feeds, gated by the US session (NYSE calendar 2026–2028), feed age, the Coinbase API and the
  Aerodrome pools: `c2596b1`, `59979d0`, `776a1b8`, `3fd098e`, `4b184ab`, `ef42033`.
- **`GrabitFeedNav`.** On-chain basket NAV in the `AggregatorV3Interface` shape, tested against the
  app's arithmetic and on a Base mainnet fork: `7b3490b`, `7b24795`, `8d824a1`, `f8cb946`, `01c1f7b`.
- **DEX-vs-NAV gauge.** On MAG7, Transparency, `GET /api/v1/mag7/dex-gauge` and MCP: `aa4d1f4`.
- **Wallets.** EIP-6963 discovery and Base Account behind one provider; Base Account can switch to
  Base mainnet for `createIndex`: `8f05c17`, `f3c1ade`, `ce915c1`.
- **US geoblock.** HTTP 451 on transacting paths from the US and its territories, plus an
  attestation: `14eede6`.
- **Builder Codes.** ERC-8021 suffix on wallet and MCP-prepared transactions: `014de27`.
- **`GrabitSessionGuard`.** The US session on chain next to any feed: `a976ad8`.
- **`GrabitIndexFactory` and the index builder.** Build-your-own indexes with an on-chain price,
  `/indexes`, `GET /api/v1/indexes`, MCP `get_index`: `1943625`.
- **`GrabitCallDesk` and `GrabitBlackScholes`.** Weekly covered calls on MAG7, the options desk page
  (`/options`; `/calls` redirects there), `GET /api/v1/mag7/calls`, MCP `get_mag7_calls`: `e80fbec`,
  `de40ab6`.
- **`GrabitPutDesk`.** Weekly cash-secured puts on MAG7 against demo-dollar collateral, the options
  desk's Puts tab (`/options/puts`; `/puts` redirects there), `GET /api/v1/mag7/puts`, MCP
  `get_mag7_puts`: `d069559`, `bef4178`.
- **One confirmation (EIP-5792).** An exact approval and its action as one `wallet_sendCalls` where
  the wallet batches, simulated first, behind the same geoblock and attestation checks: `c072163`.
- **Gas sponsorship, off.** A policed CDP paymaster proxy on Base Sepolia, off until
  `CDP_PAYMASTER_URL` is configured (it is not): `6e0bef6`.
- **One-click basket buy, enabled 29 Nov 2026.** Buying the seven Coinbase tokenized stocks on Base
  mainnet with the wallet's own USDC through the Aerodrome pools, from the visitor's own wallet
  (Grabit holds nothing and issues nothing). Enabled by the owner's decision of 29 Nov 2026
  (`ONE_CLICK_BUY_ENABLED` is `"true"`), with caps of $25 an order and $50 a wallet a day, the US
  geoblock and attestation, and refusals while the US session is closed, a feed is stale, a token is
  paused or a pool is more than 1% from its feed. Still untested with a real wallet and real USDC
  until the owner's own first small order; set the var to `"false"` and redeploy to switch it off:
  `3604c67`, `8923aa9`. <!-- FILL AT SUBMISSION: the enabling commit, and whether the first real order was made. -->
- **Farcaster mini app.** Manifest, embed tags and the host's wallet: `66c48ac`.
- **Coinbase's on-chain pause flag.** `GrabitFeedNav` and the publisher read each constituent's
  pause flag from Coinbase's OracleRegistry on Base (verified source, recorded reads, a fork run that
  pauses a token): `f419734`.
- **Compliance audit and CI.** The public copy audited against Rules §6 and the FAQ, a "Not an offer"
  note on every page, a banned-phrase test; GitHub Actions running the three suites and a Slither
  High gate: `66a855d`, `c2f36d3`, `34af392`, `ae8e260`.
- **Weekend-aware v4 hooks.** Both Uniswap v4 hooks take an optional session guard and apply the
  closed-market rule: `93ec83e`.
- **Renames, cleanup and absence tests.** Contracts, product, CSS and Workers renamed for Grabit on
  Base; the retired paper engine and share ledger removed; tests that the public pages name no
  earlier network: `b560f41`, `2d906f5`, `2c36697`, `ffbea1f`, `dd91a8f`, `c667a53`, `8d97c0e`,
  `ce2fa15`, `073c09b`, `ae58bd3`, `6d2110d`, `12603d2`, `7ec04ac`, `99a251e`, `d9bac11`.
- **Merges** of the parallel branches: `7e776f0`, `eb57c02`.
- **Submission docs** (this folder and the README): <!-- FILL AFTER COMMIT: hashes of the docs commits -->

## What existed before

The pre-existing Grabit codebase, built before the quest period, is the first commit (`399c530`).
It was a demo basket fund on another testnet, priced from another price source. It already had the
NAV registry, a Chainlink-shaped NAV feed of the registry, the basket fund and its demo dollar, an
in-kind vault, a lending market, a constant-product pool and its arbitrage contract, two Uniswap v4
hooks without session awareness and their router, browser verification of NAV records, the evidence
file, the MCP server, the public REST API and the Cloudflare Workers and D1 stack. None of the Base
price source, the Base contracts listed above, the session rules, the wallets, Builder Codes or the
geoblock existed in it.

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
- Uniswap v4 hooks on Base Sepolia.
- Source verification without an explorer key: Sourcify (`npm run verify:sourcify` in `onchain/`,
  every contract an exact match) and the Basescan files (`npm run verify:export`).

## Links

- Live app: https://grabit-base.gana003.workers.dev
- Judge quick start: https://grabit-base.gana003.workers.dev/start
- Is it alive now: https://grabit-base.gana003.workers.dev/status
- Repository: https://github.com/mycyi1994-hash/BASEHACK
- Demo video: <!-- FILL AFTER RECORDING: Loom URL -->
- X post tagging @buildonbase: <!-- FILL AFTER POSTING: X post URL -->
- Base Sepolia contracts (deployed 30 Nov 2026; all 14 in the README's deployments table, each with
  its verified source on Sourcify): [MAG7 fund](https://sepolia.basescan.org/address/0x710aCBf23636dDbae7eb0c42999deF02a174B9D1), [NAV registry](https://sepolia.basescan.org/address/0x6ca0207434E8c97eE3981AbA9f47DE35245A5760), [MAG7 / USD feed](https://sepolia.basescan.org/address/0x397C73D4c68F765cf9C7bf01Ea5EBf01F3E0144F), [session guard](https://sepolia.basescan.org/address/0xAef72D973052727a6d45b447643091F56CDBa810), [v4 hook](https://sepolia.basescan.org/address/0xD8C0454300D1381656890BFC5Bce40E52AF6e8c0), [range hook](https://sepolia.basescan.org/address/0x0B293ac373690D36167bB9f01A46f88F6d21E8C0), [call desk](https://sepolia.basescan.org/address/0xD8F612ab82811188474665CdE66B4aa0c5d6E7B9), [put desk](https://sepolia.basescan.org/address/0x99d762F6a6c67B597aE04e1559Afa29B472c59Dd), [lending market](https://sepolia.basescan.org/address/0xAcdc39620c9d0908764B6B4db3f0514832Bdd4f3).
- Base mainnet contracts: not deployed. <!-- FILL AFTER DEPLOY: Basescan links for GrabitFeedNav, GrabitSessionGuard and GrabitIndexFactory, if approved and deployed -->
- Builder Code: <!-- FILL AFTER REGISTERING: Base Dashboard Builder Code -->

## Team

<!-- FILL: team members, roles, X handles, contact email -->

## Usage and team activity

Usage figures (`GET /api/v1/mag7/usage`, "Usage since launch" on `/start` and the home page) count the
team's wallets (`lib/stocks/team-wallets.ts`) apart. Everything the team did on chain for the demo
(deploy seeding, the first index, the first call desk epoch, the video's orders) is team activity
and is not reported as usage. <!-- FILL AT SUBMISSION: the usage figures outside the team's wallets, with the time read. -->

## Compliance note

- Grabit does not enable trading for US users. Transacting paths (the faucet, the MCP tool that
  prepares orders and the server check every one-click order needs) answer HTTP 451 to the US, PR, GU, VI, AS, MP and UM, the order, lending and
  liquidity controls become a notice there, and every visitor confirms "I am not a U.S. person and I
  am not in the United States" before a wallet's first transaction.
- Every fund, pool, lending and call desk contract runs on Base Sepolia with demo dollars (dUSD)
  that have no value. Grabit takes no real deposits or withdrawals and has no custody or payment
  destination.
- One path uses real funds, enabled by the owner's decision of 29 Nov 2026: the one-click basket
  buy. From their own wallet a visitor buys Coinbase tokenized stocks with their own USDC on
  Aerodrome's pools on Base mainnet, and the tokens go straight to that wallet. Grabit never holds
  the funds, issues nothing, takes no fee and gives no advice. It is closed to the US and its
  territories (HTTP 451 on the server check, plus the attestation), capped at $25 an order and $50 a
  wallet a day, and refused while the US session is closed, a feed is stale, a token is paused or a
  pool is more than 1% from its feed. It is untested with a real wallet and real USDC until the
  owner's own first small order.
- The only contracts meant for Base mainnet are read-only price contracts (`GrabitFeedNav`,
  `GrabitSessionGuard`, `GrabitIndexFactory` and the index feeds it creates). They hold no funds and
  issue no tokens. The app reads Coinbase's feeds and the Aerodrome pools on Base mainnet and sends
  nothing there itself; it asks a wallet to send there only for a user's own `createIndex`, once the
  factory is deployed, and for the visitor's own one-click basket buy.
- MAG7 and user-created indexes give no shareholder rights in any company: no claim on the
  underlying shares, no voting and no dividends.
- Grabit is independent. It reads Coinbase's NAV feeds, the Coinbase Tokenized Stocks API and the
  Aerodrome pools as public data, and is not affiliated with or endorsed by Coinbase, Base,
  Chainlink, Aerodrome, Uniswap or any listed company.
- Nothing is an offer of a security or a fund, and no return is promised.
- The contracts are not audited. Nothing on the site is investment advice.
