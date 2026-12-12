# Submission form: draft answers

Draft for the official submission form of Base Builder Quest: Stocks Maxxing Season. Rules §6(2)
asks the form to "clearly describe what was built during the Quest Period". Every fact here comes
from the repository; fill each `FILL` marker before submitting.

The form is due by **11:59 PM UTC on Sat 12 Dec 2026** (quest FAQ); our target is **Thu 10 Dec**,
with the X post (video, @buildonbase) the same day (`CHECKLIST.md`).

## Project name

Basegate

## One-liner

Programmable stock markets on Base, built to stay correct when the oracle sleeps: an on-chain
US-session calendar, an owner-less basket NAV feed, weekend-aware v4 pools and session-settled
options for Coinbase tokenized stocks.

## Track

Programmable Stock Markets

## Description (≤ 150 words)

Programmable stock markets on Base, built to stay correct when the oracle sleeps. Coinbase's NAV
feeds for tokenized stocks on Base update only during US market hours and hold their last value the
rest of the week, while the same stocks' pools trade around the clock. Basegate is a set of contracts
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
on Saturday and 1.30% above it on Sunday (`/weekend`). Basegate is a set of contracts built for that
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
that have no value. The browser re-checks every record against Base mainnet. Eleven read-only MCP tools serve
agents.

Closed to US users. Demo funds, except buying the stocks from your own wallet (capped). Not audited.

## What was built during the quest period

The first commit, `399c530`, is the pre-existing codebase. Every commit after it is quest-period
work, dated 28 Nov to 1 Dec 2026: more than 110 commits, merges aside (`git log --no-merges
--format='%h %ad %s' --date=short 399c530..HEAD` lists them; `git diff --shortstat 399c530 HEAD`
measures them: about 700 files changed).

**State on 1 Dec 2026.** Live at https://grabit-base.gana003.workers.dev. Deployed on Base Sepolia
since 30 Nov (14 contracts, every source verified on Sourcify and Blockscout), recording a MAG7 NAV
every five minutes in the US session; both option desks' first epochs live since 1 Dec, expiring
8 Dec. **Not deployed:** the read-only contracts for Base mainnet (`GrabitFeedNav`, the two session
guards, `GrabitIndexFactory`), so an index can be previewed and not yet created. Tests on 1 Dec:
app 501, contracts 302, relayer 46, all passing; CI runs them and a Slither High gate on every push.
<!-- FILL AT SUBMISSION: update this paragraph if the mainnet contracts were deployed, and the counts if they changed. -->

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
  (Basegate holds nothing and issues nothing). Enabled by the owner's decision of 29 Nov 2026
  (`ONE_CLICK_BUY_ENABLED` is `"true"`), with caps of $25 an order and $50 a wallet a day, the US
  geoblock and attestation, and refusals while the US session is closed, a feed is stale, a token is
  paused or a pool is more than 1% from its feed. The server's quote, which sets each swap's
  minimum, reads Base through the operator's own endpoint or Base's RPC, and otherwise only when two
  public endpoints on different networks agree on every read (1 Dec 2026). Still untested with a real
  wallet and real USDC until the owner's own first small order; set the var to `"false"` and
  redeploy to switch it off: `3604c67`, `8923aa9`, `a9ccbfa` (enabled), `4789620` (the agreement
  rule). <!-- FILL AT SUBMISSION: whether the first real order was made. -->
- **Farcaster mini app.** Manifest, embed tags and the host's wallet: `66c48ac`.
- **Coinbase's on-chain pause flag.** `GrabitFeedNav` and the publisher read each constituent's
  pause flag from Coinbase's OracleRegistry on Base (verified source, recorded reads, a fork run that
  pauses a token): `f419734`.
- **Compliance audit and CI.** The public copy audited against Rules §6 and the FAQ, a "Not an offer"
  note on every page, a banned-phrase test; GitHub Actions running the three suites and a Slither
  High gate: `66a855d`, `c2f36d3`, `34af392`, `ae8e260`.
- **Weekend-aware v4 hooks.** Both Uniswap v4 hooks take an optional session guard and apply the
  closed-market rule: `93ec83e`.
- **Renames, cleanup and absence tests.** Contracts, product, CSS and Workers renamed for Basegate on
  Base; the retired paper engine and share ledger removed; tests that the public pages name no
  earlier network: `b560f41`, `2d906f5`, `2c36697`, `ffbea1f`, `dd91a8f`, `c667a53`, `8d97c0e`,
  `ce2fa15`, `073c09b`, `ae58bd3`, `6d2110d`, `12603d2`, `7ec04ac`, `99a251e`, `d9bac11`.
- **Session guard: two modes, the calendar through 2028, early closes.** A guard is deployed for US
  trading hours or for the hours the feeds are live (Sunday 20:00 to Friday 20:00 New York); all
  1,941 recorded rounds of the seven feeds fall inside the second: `3b35b74`, `98a13fe`.
- **Session guard adapters.** A Morpho Blue `IOracle` and an Aave-style `latestAnswer()` source over
  a guarded feed, with an integrator guide; run around the real Coinbase NVDA feed on a fork: `26c34dc`.
- **Weekend indicative value.** `GrabitIndicativeNav` and the app's own computation: the basket at
  the pools' 30-minute TWAP while the session is closed, labelled indicative, never a NAV: `3118a38`.
- **Security review** (internal, not an audit). Three Medium findings fixed, each with a test that
  failed first (a record dated ahead of the chain; option settlement on a later record; lender
  interest on a dust supply), seeded property tests, a function-by-function permissions test:
  `3703cd3`, `7cd52b9`, `0a094de`, `c71d1fe`, `c25c741`, `d9f4e6d`, `43caebd`.
- **Status and permissions.** `/status` and `GET /api/v1/status` (the last record, each gate, cron
  heartbeats; LIVE, STALE or UNAVAILABLE with the reason); `/permissions` (every contract's keys and
  what nobody can do): `5247bd3`, `1924630`.
- **The in-kind vault against the real tokens.** `GrabitBasketVault` created and redeemed against the
  real c-tokens by `eth_simulateV1` on the live Base node (B20 tokens do not run on a fork); nothing
  sent, not deployed: `49ce1bd`, `1e28725`.
- **RPC failover.** Server reads of Base and Base Sepolia fail over along pinned endpoints, a record
  priced through a fallback is read again from a second endpoint, and no URL is ever published:
  `0f46520`, `c3eeb71`, `243a2f8`.
- **The story and the primitives.** One recorded weekend told stop by stop from fixtures
  (`/weekend`), the primitives page, the home page's "Right now" tiles: `e2a4355`, `e7e6406`, `74ac884`.
- **Deploy tooling and the deployment.** One-command, resumable, rehearsed deploys; the Base Sepolia
  stack (30 Nov); pins generated from the records; keyless source verification: `8dce346`,
  `f85e8d4`, `f2478f7`, `9e0d546`.
- **End-to-end proof with a real test wallet** (team activity). The deployed contracts through the
  app's own calldata (nine steps, 12 transactions), and the pages themselves in a browser (17 steps,
  19 transactions, each receipt read back): `c2d5aca`, `34a6a3c`, `394c101`.
- **The desks' first epochs** (team activity), the script that starts and settles them, and the two
  faults that run found, fixed the same day: `a80cce4`, `b9a21c0`.
- **Final QA pass, 1 Dec.** The session guard on Base Sepolia read live on the home page; truthful
  weeknight wording (feeds live, session closed); the keeper's reasons; a suite that no longer
  touches the network; the MIT license: `2c3ccb1`, `d60fe85`, `748a799`, `61a0a47`.
- **Merges** of the parallel branches and of the pull requests.
- **Submission docs** (this folder and the README), last revised 1 Dec 2026.

## What existed before

The pre-existing Basegate codebase, built before the quest period, is the first commit (`399c530`).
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
- Uniswap v4 hooks on Base Sepolia (Uniswap's own PoolManager, `0x05E7…3408`).
- `eth_simulateV1` on the public Base node, for the vault against the real B20 tokens and before
  every batch a wallet is asked to send.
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
(deploy seeding, the keeper's arbitrage, the end-to-end runs, both desks' first epochs, the video's
orders) is team activity and is not reported as usage. On 1 Dec 2026 the count outside the team's
wallets is 0. <!-- FILL AT SUBMISSION: the usage figures outside the team's wallets, with the time read. -->

## Compliance note

- Basegate does not enable trading for US users. Transacting paths (the faucet, the MCP tool that
  prepares orders and the server check every one-click order needs) answer HTTP 451 to the US, PR, GU, VI, AS, MP and UM, the order, lending and
  liquidity controls become a notice there, and every visitor confirms "I am not a U.S. person and I
  am not in the United States" before a wallet's first transaction.
- Every fund, pool, lending and option desk contract runs on Base Sepolia with demo dollars (dUSD)
  that have no value. Basegate takes no real deposits or withdrawals and has no custody or payment
  destination.
- One path uses real funds, enabled by the owner's decision of 29 Nov 2026: the one-click basket
  buy. From their own wallet a visitor buys Coinbase tokenized stocks with their own USDC on
  Aerodrome's pools on Base mainnet, and the tokens go straight to that wallet. Basegate never holds
  the funds, issues nothing, takes no fee and gives no advice. It is closed to the US and its
  territories (HTTP 451 on the server check, plus the attestation), capped at $25 an order and $50 a
  wallet a day, and refused while the US session is closed, a feed is stale, a token is paused or a
  pool is more than 1% from its feed. Its server quote reads Base through the operator's endpoint or
  Base's own RPC, or else only when two networks agree on every read. It is untested with a real
  wallet and real USDC until the owner's own first small order.
- The only contracts meant for Base mainnet are read-only price contracts (`GrabitFeedNav`,
  `GrabitSessionGuard`, `GrabitIndexFactory` and the index feeds it creates). They hold no funds and
  issue no tokens. The app reads Coinbase's feeds and the Aerodrome pools on Base mainnet and sends
  nothing there itself; it asks a wallet to send there only for a user's own `createIndex`, once the
  factory is deployed, and for the visitor's own one-click basket buy.
- MAG7 and user-created indexes give no shareholder rights in any company: no claim on the
  underlying shares, no voting and no dividends.
- Basegate is independent. It reads Coinbase's NAV feeds, the Coinbase Tokenized Stocks API and the
  Aerodrome pools as public data, and is not affiliated with or endorsed by Coinbase, Base,
  Chainlink, Aerodrome, Uniswap or any listed company.
- Nothing is an offer of a security or a fund, and no return is promised.
- The contracts are not audited. Nothing on the site is investment advice.
