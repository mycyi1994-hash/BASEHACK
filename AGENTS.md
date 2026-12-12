# Basegate development and release

## Product and scope

MAG7 (Magnificent 7 Basket) is a demo basket fund of seven Coinbase tokenized stocks on Base: AAPLc,
MSFTc, NVDAc, AMZNc, METAc, TSLAc and GOOGLc (`lib/stocks/constituents.ts`). The basket is equal
weight with fixed units per share, re-fixed each quarter at the prevailing NAV (`lib/stocks/basket.ts`).

Two chains are involved:

- **Base mainnet (8453): reads, and the visitor's own one-click buy.** Prices come from Coinbase's Chainlink NAV feeds for each
  token (`lib/stocks/chainlink-prices.ts`, `lib/stocks/prices.ts`); the deepest c-token/USDC
  Aerodrome Slipstream pools are the second check (`lib/stocks/pool-prices.ts`); Portfolio values
  any wallet's c-tokens there (`lib/stocks/wallet.ts`, `lib/stocks/mainnet.ts`). The public RPC
  allows 25 calls a second, so batches go one at a time; the browser reads it directly, and the
  Worker reads through its failover transport ("Base RPC endpoints" below), because that RPC refuses
  Cloudflare's shared addresses. The app sends nothing to Base mainnet itself
  and holds no key for it. It asks a wallet to send there in two cases: a user's own `createIndex`
  (Indexes, below), only once the factory is deployed, and the one-click basket buy (below), which
  asks the visitor's wallet to buy c-tokens with its own USDC. The one-click buy is **enabled by the
  owner's decision of 29 Nov 2026**, behind its caps and gates, and is still untested with a real
  wallet and real USDC until the owner's own first small order.
- **Base Sepolia (84532), the settlement rail** (`lib/chains.ts`). The NAV registry, demo dollar
  (dUSD), fund, NAV feed, pools, arbitrage, lending market, option desks and Uniswap v4 hooks run
  here. **The whole stack is deployed since Mon 30 Nov 2026** (14 contracts, from commit `d2644a8`;
  record `onchain/deployments/base-sepolia.json`, addresses in the README's deployments table, every
  source an exact match on Sourcify, "Source verification" below): all 12 Base Sepolia pins of
  `lib/deployment.ts` are filled, the NAV cron records through the relayer every five minutes in the
  US session (the publisher's first record: 09:35:05 UTC that day, MAG7 $99.681235, transaction
  `0x54de33f8…0980`) and the keeper runs. **Nothing is deployed on Base mainnet**: its pins are
  `null`. A view, API, cron or MCP tool whose contract is not pinned says "Not deployed on Base
  Sepolia yet" (`NOT_DEPLOYED`, code `not_deployed`), or "Not deployed on Base yet", instead of a
  figure. Never fill in a pin by hand: the
  deploy scripts write the records in `onchain/deployments/` and regenerate
  `lib/deployment-generated.ts` from them, which `lib/deployment.ts` reads (`npm run pins` in
  `onchain/` regenerates it; `onchain/test/DeployTooling.test.ts` fails if it differs from the
  records). Tests that need the undeployed state pass `UNDEPLOYED_DEPLOYMENT` /
  `UNDEPLOYED_MAINNET` to `setTestDeployment` / `setTestMainnetDeployment`. A test's deployment is
  merged over the undeployed state, never over the live pins, so it holds only the contracts the
  test names. The tests that run the built Worker (`tests/rendered-html.test.mjs`, the two cron
  tests) see the live pins the build compiles in and assert the deployed pages: an address only
  where it is one of the pins, and no figure before the browser has read the chain.

### Pricing gates (`lib/stocks/cycle.ts`)

A NAV record is taken only when all of these hold; otherwise the cycle records why and publishes
nothing:

- The US equity session is open: Mon–Fri 04:00–20:00 New York time, except NYSE full-day holidays,
  and only to 17:00 on NYSE's early-close days (`lib/stocks/market-session.ts`, calendar for
  2026–2028 only; a date outside it is closed).
- Every feed has updated within 24 h 15 min (`FEED_MAX_AGE_MS`), and the Base block the feeds were
  read at is younger than `STOCKS_MAX_QUOTE_AGE_MINUTES` (default 10). The record's time is that
  block's time, not the feeds' `updatedAt`.
- The Coinbase Tokenized Stocks API (`lib/stocks/coinbase-api.ts`, public, no key) lists every
  constituent with the pinned address, decimals, multiplier and NAV feed and no pause. An
  unreachable API stops the record (`COINBASE_API_FAIL_CLOSED`). The publisher
  (`publisherListingGate`) reads `/nav-feeds` (1.9 KB) every cycle and the token list (1.04 MB for
  435 tokens, about 60 KB gzipped) at most every 30 minutes (`COINBASE_LISTING_TTL_MS`), keeping the
  seven pinned rows in D1 `engine_state` (`stocks:coinbase-listing`) in between. Only a list that
  passes is kept; an expired, unreadable or mismatched one is never used; a kept list that would
  block is read again first; when the list is due and the API fails, the record stops. The API has
  nothing smaller with the gate's fields and no conditional requests
  (`fixtures/base-tokenized-stocks/api-load-probe.json`, `node scripts/coinbase-api-probe.mjs`).
  The one-click buy's server check still reads both endpoints for every order (`coinbaseListingGate`).
- Coinbase's OracleRegistry on Base (`lib/stocks/oracle-registry.ts`,
  `0x3f3E8cf41cdd3b1D118c16471aB0113DfDDd5CaD`, the contract the NAV feeds read) says no constituent
  is paused and each multiplier is the pinned one (within 1e-14), read with `getOracleParams(token)`
  at the feeds' block every cycle. A paused constituent, a changed multiplier, or a registry that
  cannot be read, stops the record: this is what covers a corporate action between two list reads.
- The basket valued at the Base pools is within 1% of the feed NAV (`POOL_TOLERANCE`). An
  unreadable pool RPC leaves a warning, not a block.
- When a fallback RPC endpoint served the feeds, a second, different endpoint returns the same
  `latestRoundData()` for all seven at the same block (`lib/stocks/feed-source.ts`; see "Base RPC
  endpoints"). A difference stops the record; no second endpoint leaves a warning.

The feed answer is used as it stands: it already includes the multiplier, which is checked but
never applied again (see `docs/BASE_PLAN.md` §1). The fund and the lending market refuse a NAV more
than one hour old, so outside the session cash orders and new loans close until the next record.
`npm run stocks:check` reads the pinned tokens, feeds and pools live.

### Base RPC endpoints (`lib/rpc/`)

`https://mainnet.base.org` limits requests per caller address, and a Worker leaves Cloudflare from
addresses it shares with every other Worker: on 29 Nov 2026 the deployed app's server-side reads
were all refused (HTTP 429, `-32007`), while a visitor's browser read the same RPC without trouble.
So every **server-side** read of Base (8453) and Base Sepolia (84532) goes through one transport:

- `lib/rpc/transport.ts` is a slot and `rpcFetch`, the default fetch of every chain reader (feeds,
  pools, oracle registry, gauge, wallet and index reads, the one-click quote, `fundRpc`, the
  registry and receipt reads, the settlement health check, the faucet's sender). In the browser the
  slot is empty: readers use the page's fetch and the public RPC they name, and the bundle carries no
  endpoint list and no secret name (tested). `worker/index.ts` fills the slot with
  `installServerRpc(env)` before each request and cron. New readers must default to `rpcFetch`, never
  a bare `fetch` (`tests/rpc-failover.test.mjs` scans `lib/`, `app/api/`, `app/mcp/` and `worker/`).
- `lib/rpc/server.ts` gives the order per chain: a private endpoint from a Worker **secret** when
  set (`BASE_MAINNET_RPC_URL`; `BASE_SEPOLIA_RPC_URL`, or the older `SETTLEMENT_RPC_URL`), then the
  chain's own public RPC, then pinned public fallbacks: `base.rpc.blxrbdn.com` (bloXroute),
  `base-pokt.nodies.app` and `base.api.pocket.network` (two gateways of the Pocket network) for
  Base; `base-sepolia-rpc.publicnode.com` and `base-sepolia.gateway.tenderly.co` for Base Sepolia. A
  secret must be an https URL without credentials, else it is ignored and the log names the variable.
- `lib/rpc/failover.ts`: a rate limit, a refusal, an HTTP error, a timeout (5 s an endpoint) or an
  answer that is not the JSON-RPC answer to the request moves on to the next endpoint and leaves the
  failing one alone for 60 s; a revert is an answer and goes back as it is. Each endpoint must first
  answer `eth_chainId` with the chain's id (kept for the isolate), so a wrong-chain endpoint is never
  read. One upstream request at a time; when every endpoint is rate limited the reader gets a 429
  and its own pause-and-retry runs as before. A request that sends a transaction (the faucet) goes
  to a second endpoint only after a plain refusal, never after a timeout or a server error.
- **No URL is ever published or logged**: a private endpoint's URL carries its key. Errors, logs and
  answers carry labels: a public endpoint's host, or `private:<provider's domain>` (for example
  `private:alchemy.com`). `GET /api/v1/mag7/dex-gauge` says which endpoint(s) served it
  (`rpc.hosts`), `/api/health` which served the Base Sepolia check (`settlement.rpcHost`), and the NAV
  state and each publication carry `feedSource` (`hosts`, `fallback`, `crossCheck`), served by
  `/api/stocks`.
- **Trust.** A third-party endpoint can answer anything. The publisher's defences: the pools within
  1%, the browser's own re-check against Base, and the two-endpoint rule above (one batch of seven
  calls). With bloXroute serving, the second read comes from a Pocket gateway; if only the two Pocket
  gateways answer, the two reads come from the same network, which is weaker. The **one-click server
  quote** sets the minimum a visitor's real swap must return, so its read is stricter
  (`readServerQuote` in `lib/oneclick/server.ts`; the owner's delegated decision of 1 Dec 2026, see
  the one-click section): the private endpoint when one is set, else Base's own RPC, and only when
  that refuses the Worker the public fallbacks under the **two-endpoint agreement rule** of
  `lib/rpc/agreement.ts`: every read of the quote at one block number, from two endpoints on
  different networks (`RPC_FALLBACK_NETWORKS` in `lib/rpc/server.ts`: bloXroute against a Pocket
  gateway, never the two Pocket gateways as the pair), with the same block hash and byte-identical
  call results. That is part of the one-click gates: do not loosen it without the owner's approval.
- **What answers a Worker** (measured 29 Nov 2026 from a remote preview session, eight batches of ten
  calls, several passes; `fixtures/base-tokenized-stocks/rpc-cloudflare-egress.json`):
  `mainnet.base.org` 0–2 of 8, `base-rpc.publicnode.com` 0–2 of 8 (and about three seconds for each
  refusal), `base.gateway.tenderly.co` and `base.meowrpc.com` 0 of 8, the three pinned fallbacks 8 of
  8 every pass; Base Sepolia's three endpoints all answer. Public endpoints change their limits
  without notice: **the owner should set `BASE_MAINNET_RPC_URL`** to a private Base endpoint (a CDP or
  Alchemy node, for example) with `npx wrangler secret put BASE_MAINNET_RPC_URL --name grabit-base`.
  Until then the gauge, the indexes and the NAV publisher run on the public fallbacks, and the
  one-click server quote, when Base's own RPC refuses the Worker, is served only if bloXroute and a
  Pocket gateway agree on every read (its answer says so: `quote.rpc.mode` is `agreement` with the
  two hosts); otherwise it answers 503 ("Base could not be read") and no order is prepared.
- The relayer and the keeper use one endpoint each (`relayer/src/rpc.ts`): the public Base Sepolia
  RPC, or the secret `BASE_SEPOLIA_RPC_URL` (older name `SETTLEMENT_RPC_URL`). No rotation there: the
  nonce queue relies on one node's counts, and a timed-out send must not go out again elsewhere.

### Pages

**The one sentence** (`lib/positioning.ts`): "Programmable stock markets on Base, built to stay
correct when the oracle sleeps." Coinbase's NAV feeds freeze outside US market hours while the pools
trade around the clock; Basegate is the set of primitives built for that gap (`lib/primitives.ts`: the
session guard, the basket NAV feed, the weekend-aware pools, the session-settled options, the
publisher's gates, the index factory), and MAG7, Borrow, the options desks and the index builder are
the demonstrations of them, not separate products. The line and its three-sentence explanation are
the same on the home page, the page title and description, `/start`, the README's first lines,
`public/llms.txt`, the mini app manifest and `docs/submission/` (`tests/positioning.test.mjs`): change
them in `lib/positioning.ts` and in those files together.

The header carries one testnet notice ("You are on Base Sepolia. Balances are demo funds with no
real value.") and "Connect wallet". The sidebar groups pages around that story
(`app/product-ui/ProductShell.tsx`): Start here (Overview, Try it in 3 minutes, When the market
closes), Primitives (Session Guard & feeds, Weekend-aware pools, Options desk, Index builder), Demo
market (MAG7, Borrow, Portfolio), Verify (Transparency; Status and Permissions only when
`app/status/page.tsx` and `app/permissions/page.tsx` exist in the build, which `app/layout.tsx` checks
with `import.meta.glob`) and About (Methodology, Risks, Integrations, For issuers). Below 931px the
header's menu button lists the same groups and the bottom bar has Home, Weekend, Pools, MAG7 and
Portfolio. The styles of the home, story and primitives pages are `app/product-ui/story.css`.

- **Home** (`/`, `app/product-ui/Home.tsx`): the line and its explanation; "Right now"
  (`app/product-ui/MarketNow.tsx`, `lib/story/market-now.ts`): the US session with the time to the
  next open or close (the app's calendar, beside what the `GrabitSessionGuard` deployed on Base Sepolia
  answers now, read by the browser with `readSettlementGuard`, and whether the two agree; the Base
  mainnet guard instead once it is pinned), the NAV feeds from their own hours and `updatedAt`
  (`feedsHeadline`: "Last update … ago" in session; on a weeknight, when the US session is closed and
  the feeds still update, "US session closed; feeds live (24/5)"; "Frozen for …" only while the feeds'
  own hours are closed) and the widest pool-to-feed gap of the seven stocks,
  read from `GET /api/v1/mag7/dex-gauge` (LIVE, or STALE with its time) or, when the API cannot
  answer, by the browser from Base, else UNAVAILABLE with the reason; four primitive cards with what
  is deployed (`app/product-ui/Primitives.tsx`, from the pins); "Built with them"; then the MAG7 demo
  market (`MarketSection` in `ProductScreens.tsx`, what the page used to be).
- **What happens when the market closes** (`/weekend`, `app/product-ui/Weekend.tsx`): one recorded
  weekend, Friday 27 to Monday 30 Nov 2026, in four stops. Every figure is a recording in
  `fixtures/base-tokenized-stocks/` copied into `lib/story/weekend-record.ts`
  (`tests/weekend-record.test.mjs` compares each with its file), shown with the time it was read; a
  hypothetical case is marked "Example"; each rule links to its source and its test on GitHub. Monday's
  stop is one answer of the gauge API served at 09:37 UTC, 37 minutes after the open
  (`dex-gauge-2026-11-30.json`: every feed updated again, the oldest of the seven latest updates at
  Sunday 20:00 New York, all seven pools back within 1%), and the registry's first two records on Base
  Sepolia read from its events (`nav-first-records-2026-11-30.json`: the deploy's seed record, then the
  publisher's first at 09:35:05 UTC with its Basescan link); the page says the first record came after
  the open, not at it, because the contracts were deployed that morning. "If this were now" is the live reading with what
  each primitive's rule gives at that moment. Add a figure there only from a fixture or a live read.
- **Primitives** (`/primitives`): all eight primitives with their state, source and tests (the six
  of `lib/primitives.ts` before, plus "Session guard adapters" and "Weekend indicative value"). The
  Session Guard is LIVE with the Base Sepolia guard's address (the one both v4 hooks read) and still
  says the two Base mainnet guards are not deployed.

- **Try it in 3 minutes** (`/start`, `app/product-ui/Start.tsx`): the judge's quick start, linked from
  the home page and the sidebar. Six steps in order (what MAG7 is with the seven feeds read live from Base;
  a wallet on Base Sepolia; test ETH and demo dollars; invest; Portfolio and Transparency; one
  programmable piece), each marked done, to do or unavailable from the wallet, the chains and the pins
  now, never from anything stored; unavailable steps give the reason (not deployed, US geoblock, market
  closed and when it reopens). It ends with "Usage since launch" (`app/product-ui/Usage.tsx`), also on the home page.
- **The MAG7 market on the home page** (`/#demo-market`): MAG7 with its NAV, the price source, the
  two-source price comparison, the market's latest activity and a detail panel for each constituent.
- **MAG7** (`/products/mag7`): order panel (wallet only; routed to the fund or the pools at the
  best price), fund overview, market activity from the contracts' events, holdings, About. While
  the fund is not deployed it says so and shows no figures.
- **Pools** (`/pools`): the MAG7/dUSD constant-product pool, the Uniswap v4 pool held at the NAV
  (`lib/stocks/v4-liquidity.ts`) and the range pool of providers' own bins
  (`lib/stocks/range-liquidity.ts`), with strategies in `lib/stocks/lp-strategy.ts`. It shows
  the two v4 pools' closed-market rule with the session by the
  app's calendar (`app/product-ui/PoolSession.tsx`; see "Weekend-aware v4 pools" below).
- **Borrow** (`/borrow`, `lib/stocks/lending.ts`): dUSD loans against MAG7.
- **Options** (`/options` and `/options/puts`, `app/product-ui/Options.tsx`): one page, two tabs that are
  links. Calls (`app/product-ui/CoveredCalls.tsx`, `lib/calls/`): MAG7 deposits for a weekly epoch and
  calls on them bought with dUSD (see "Covered call desk" below). Puts (`app/product-ui/CashSecuredPuts.tsx`,
  `lib/puts/`): dUSD collateral for a weekly epoch and puts against it bought with dUSD (see
  "Cash-secured put desk" below). While a desk is not deployed its tab says so and still explains the
  pricing from the latest MAG7 NAV the page has (LIVE, STALE with its time, or UNAVAILABLE with the
  reason), or from a NAV the reader types. `/calls` and `/puts` redirect to the two tabs.
- **Portfolio** (`/portfolio`): a connected or any public address; values its Coinbase tokenized
  stocks on Base mainnet read-only, with no payment or signature, and its MAG7 once the fund is
  deployed.
- **Transparency** (`/products/mag7/transparency`): the latest record recomputed and checked in the
  browser against the Base feeds and pools.
- **DEX-vs-NAV gauge** (MAG7 page and Transparency, `app/product-ui/DexNavGauge.tsx`,
  `lib/stocks/dex-nav-gauge.ts`): each constituent's pinned Aerodrome pool against its NAV feed now,
  and the basket's units valued at the pools against the feeds (`comparePrices`, the publisher's
  own comparison; no second pool reader). Outside the US session it still shows the gaps, labelled
  "NAV feed frozen since <time> (US market closed)" while the feeds' own hours are closed, and "US
  session closed; feeds live (24/5), last update <time>" on a weeknight (`feedsLive`, from
  `marketSession(at, "feed_hours")`; the API carries the same flag and label); an unreadable feed or pool makes it
  UNAVAILABLE with the reason; with no basket fixing yet only the basket line is unavailable. The
  fund's own pool-vs-NAV gauge (`PremiumGauge`) is separate and unchanged. While the session is
  closed it adds the **weekend indicative value** ("Weekend indicative value", or "Closed-market
  indicative value" at other closed hours, with the badge "Indicative, not a NAV"): the basket's units
  at each pool's 30-minute average price beside the frozen NAV (see "Weekend indicative value" below).
- **Who can do what** (`/permissions`, `app/product-ui/Permissions.tsx`, `lib/stocks/permissions.ts`; linked from Risks, Integrations, the footer and the sidebar's Verify group, as "Permissions"): every contract, deployed or not, with the keys that exist for it, what each can do, and what nobody can do with the test or source line behind it. Holders and pause flags are read from Base Sepolia in the browser for deployed contracts; the rest say "Not deployed on Base Sepolia yet". `GET /api/v1/permissions` serves the same (200 with `status: "not_deployed"` per contract while nothing is pinned), reading through `fundRpc`, so through the server's RPC failover.
- **Status** (`/status`, `app/product-ui/Status.tsx`, `lib/status.ts`; also `GET /api/v1/status`):
  whether the system is alive now. The last NAV record and its age (from the once-a-minute registry
  snapshot, else this server's log of confirmed records), the last record attempt with its outcome
  (recorded, market closed, Base RPC, a feed, the Coinbase API, the oracle registry, a pool gap,
  nothing new, or the settlement's state) and each gate's verdict as that attempt stored it in
  `stocks:latest` (`gates`, with the session computed now), the Coinbase API payload of that attempt,
  the scheduled jobs' heartbeats, the Base Sepolia RPC (with the endpoint that answered, as the
  failover labels it: a public host or `private:<provider's domain>`) and the relayer's `/v1/health`
  (two live checks kept 60 s in memory), which endpoints served the last attempt's feed read
  (`feedSource`), this server's settlement log, every pin filled or not, the build's
  commit and three switches. Every part is LIVE, STALE with its time, or UNAVAILABLE with the
  reason; the API always answers 200. It serves no key, token, RPC or relayer URL (only whether one
  is configured), and every stored message passes `publicText`, which removes URLs. A public request
  never writes. Linked from the sidebar (Verify), which lists it because `app/status/page.tsx` exists.
- **Methodology** (`/methodology`), **Risks** (`/limitations`), **Integrations** (`/developers`:
  the technical checks, the tamper experiment on a local copy and the evidence download, re-checked
  by `npm run verify:evidence`, opened by "What's new on Base", `app/product-ui/BasePrimitives.tsx`: each Base primitive with its state now and how another protocol reads it), **For issuers** (`/issuers`), and the frameable badge `/embed/mag7`.
- `/proof` redirects to Transparency and `/?app=select|portfolio` to MAG7 and Portfolio. The
  retired won-denominated paper Lab, its ETF pages and the GRBCORE share-ledger activity pages
  (`/lab*`, `/etfs/*`, `/activity*`) were removed with their engine and answer 404. The operator API
  is `POST /api/operations/run` (one MAG7 NAV record attempt now) and `GET /api/operations/status`
  (the latest attempt and the relayer settlements), behind `operatorIdentity` in
  `lib/engine/api-helpers.ts`: the bearer `OPERATOR_TOKEN`, or a trusted edge's email that is on
  `OPERATIONS_ALLOW_EMAILS`.

Keep pitch and developer material off the customer screens; it belongs on `/developers`.
Public pages show US dollars only (tested in `tests/rendered-html.test.mjs`).

Ask Basegate (`app/product-ui/AskGrabit.tsx`, `POST /api/assistant`, `lib/assistant/ask.ts`) answers on
every product screen with an OpenAI model (Worker secret `OPENAI_API_KEY`, optional
`OPENAI_MODEL`), reads only through the MCP tools except `prepare_mag7_order`, gives no investment
advice, and is limited to 30 questions per visitor and 400 per site a day.

`POST /api/faucet` (`lib/faucet.ts`) sends a first-time wallet holding under 0.0001 test ETH a
single 0.0005 test ETH on Base Sepolia from the Worker secret `FAUCET_PRIVATE_KEY`, a key used for
nothing else with no role on any contract.

### Wallets (`lib/wallet/providers.ts`, `app/product-ui/WalletAccount.tsx`)

One provider abstraction serves every wallet flow (connect, switch/add Base Sepolia, invest, redeem,
lending, liquidity, portfolio): `useWalletAccount().provider` / `useWalletProvider()`. Nothing reads
`window.ethereum` directly except discovery. "Connect wallet" opens a picker listing the injected
wallets found with EIP-6963 (name and data-URI icon), a legacy `window.ethereum` that announces
nothing, and **Base Account**, Coinbase's smart wallet, from `@base-org/account` 2.6.0 (pinned;
published 29 Oct 2026), created with `createBaseAccountSDK({ appName, appLogoUrl, appChainIds:
[84532, 8453] }).getProvider()`: Base Sepolia first (the default chain), then Base mainnet, since the
SDK switches only to the chains it was created with and the Index Builder sends `createIndex` on Base.
Every chain switch goes through `switchWalletChain` (`lib/stocks/wallet-send.ts`): "Switch to Base
Sepolia", "Switch wallet to Base", and `sendFromWalletOnBase`, which (through `sendOnBase`) asks the
wallet to switch to Base when it is elsewhere and reads the chain again before sending. **Untested
with a real Base Account:** the switch to 8453 and `createIndex` through it are checked only against
mocked providers (`tests/wallet-send.test.mjs`, `tests/wallet-providers.test.mjs`). The SDK (about 1.1 MB) is loaded only when Base Account is picked, or on a
later visit that picked it. It needs no app id or key (docs.cdp.coinbase.com, "createBaseAccountSDK":
the only input is the options object). The choice is kept in localStorage (`grabit-wallet-choice`).
A smart wallet cannot sign a raw transaction, so `sendWalletTransaction` asks it to send the call
with no fee or nonce of the app's; injected wallets keep the sign-then-broadcast path.

### Builder Codes (`lib/builder-code.ts`)

`BASE_BUILDER_CODE` (Worker var, not a secret, empty by default; `vite.config.ts` takes it from the
build's environment, and `.env.example` documents it) is the project's Base Builder Code from the
Base Dashboard (Settings → Project Settings → Builder Code, for example `bc_xxxxxxxx`) or its encoded
suffix. When set, every transaction the app asks a wallet to send (`sendFromWallet`) and every
transaction `prepare_mag7_order` returns ends with the ERC-8021 schema-0 suffix
(`codes ∥ length ∥ 0x00 ∥ 0x8021×8`); Base Account gets it through the SDK's
`preference.attribution.dataSuffix` instead, which puts it on the smart account's calldata. Empty
means no suffix anywhere. The page learns it from `GET /api/eligibility` (`builderDataSuffix`).
Solidity ignores the trailing bytes: `onchain/test/BuilderCodeSuffix.test.ts` fills `invest()` with
and without the suffix and finds the same events and state. **The user must register the project on
the Base Dashboard to get a code**, then set `BASE_BUILDER_CODE` on the Worker.

### One confirmation: EIP-5792 batches (`lib/wallet/batch.ts`, `app/product-ui/WalletBatch.ts`)

Where the wallet answers `wallet_getCapabilities` with `atomic` `supported` or `ready` on Base
Sepolia (Base Account does), an approval and the action it allows go to the wallet as one
`wallet_sendCalls` (version `2.0.0`, `atomicRequired: true`, every call with value `0x0`), and the
panel shows one step ("Approve demo dollars and invest in MAG7"): invest and the pools
(`WalletInvest`), lending (`Lending`), the call desk's and the put desk's deposit and purchase
(`CoveredCalls`, `CashSecuredPuts`) and the
liquidity plans (`runPlan` in `LiquidityParts`: the approvals just before each action go with it).
The batch is first simulated in order with `eth_simulateV1` (both public Base RPCs answer it; checked
28 Nov 2026), then sent, then polled with `wallet_getCallsStatus` (100 pending, 200 confirmed,
400/500/600 failed; v1 "PENDING"/"CONFIRMED" too) and the last receipt read as before. Approvals stay
exact amounts. A wallet without the method, or one that answers `unsupported`, keeps the sequential
path through `sendFromWallet`. `createIndex` is a single call and stays on `sendFromWalletOnBase`.
Builder Code in a batch: the ERC-8021 `dataSuffix` capability `{ value, optional: true }`
(docs.base.org "Builder Codes" for app developers; docs.cdp.coinbase.com Coinbase Wallet SDK reference,
capabilities/dataSuffix: "appended to the end of the calldata for each call in the batch" / "to
`userOp.callData`"; viem 2.57 `sendCalls` sends the same). Base Account is not sent it, because the
SDK's `preference.attribution.dataSuffix` already appends it "to the initCode and executeBatch
calldata" (`@base-org/account` 2.6.0 `core/provider/interface.d.ts`); a wallet that reports
`dataSuffix: { supported: false }` gets the suffix on each call's own calldata instead. The geoblock
and attestation checks are the same as `sendFromWallet`'s. **Untested with a real wallet**: only
mocked providers (`tests/wallet-batch.test.mjs`).

### Gas sponsorship on Base Sepolia (`lib/paymaster/`, `/api/paymaster/<ticket>`)

Off unless the Worker secret `CDP_PAYMASTER_URL` is set. Then `GET /api/eligibility` says
`paymaster: true` (never the URL); for a wallet that reports `paymasterService.supported` on Base
Sepolia, the page asks `POST /api/paymaster-ticket` (same-site, US geoblock 451, `attested: true` and
the `x-grabit-attested: 1` header) for a URL `https://<site>/api/paymaster/<ticket>` (an HMAC of the
wallet and the UTC day keyed from the CDP URL) and passes it as the EIP-5792/ERC-7677
`paymasterService` capability (optional) of the batch; a single call goes through `wallet_sendCalls`
too when it can be sponsored. The wallet then calls our proxy (`lib/paymaster/proxy.ts`, CORS open,
geoblocked), which forwards to CDP only: `pm_getPaymasterStubData` / `pm_getPaymasterData`, one at a
time; the ticket's wallet equals `userOp.sender`; chain 84532; the account's calldata decodes as
Coinbase Smart Wallet `execute` / `executeBatch` and every inner call goes to a contract pinned in
`lib/deployment.ts` with one of the app's selectors, carries no ETH, and approves only our contracts
for less than the unlimited amount (`lib/paymaster/policy.ts`); 30 requests per visitor a minute;
`PAYMASTER_DAILY_PER_WALLET` (20) operations per wallet and `PAYMASTER_DAILY_SITE` (500) per site per
UTC day, counted on the stub request in D1 `engine_state`. A refusal or a paymaster error resends the
batch with the wallet paying. The review says "gas sponsored by Basegate (no test ETH needed)" only
when both sides support it, and "gas paid by your wallet in test ETH" otherwise.

**What the user must create (none of it exists yet):**

1. A CDP project at portal.cdp.coinbase.com, then Paymaster (Onchain Tools → Paymaster), network
   **Base Sepolia**. The endpoint shown there, `https://api.developer.coinbase.com/rpc/v1/base-sepolia/<client key>`,
   goes in the Worker secret `CDP_PAYMASTER_URL` (`npx wrangler secret put CDP_PAYMASTER_URL`), never in
   the page or a commit (CDP: the URL carries the Client API Key and "anyone with this URL can send
   requests that consume your gas credits").
2. In the same Paymaster configuration, the contract allowlist: each Base Sepolia contract the
   policy names once deployed (dUSD, MAG7 fund, MAG7/dUSD pool, lending market, call desk, the v4 hook
   and router, the range hook), with the functions in `sponsorPolicy`, and per-operation, per-address and
   global spend limits.
3. ⚠️VERIFY on a live CDP project: whether CDP also requires the app's domain to be allowlisted for a
   paymaster called through a proxy (its quickstart lists a domain allowlist for CDP's own wallets);
   which EntryPoint Base Account uses on Base Sepolia (CDP's JSON-RPC reference names v0.6 only); that
   a Base Account user operation's `callData` is `execute`/`executeBatch` as decoded here; and whether
   the wallet calls the paymaster URL from the visitor's browser or from Coinbase's servers (the proxy's
   geoblock reads the caller's country; if Coinbase's servers call it from the United States, every
   sponsorship is refused and the batch falls back to the wallet paying).

### Farcaster mini app (`lib/miniapp.ts`, `app/product-ui/MiniApp.tsx`)

The Worker serves `GET /.well-known/farcaster.json` from config before the app, and every page
carries the `fc:miniapp` embed (`launch_miniapp`) and the legacy `fc:frame` (`launch_frame`) in its
`<head>` (`app/layout.tsx`), with images in `public/miniapp/` (`icon.png` 1024², `splash.png` 200²,
`embed.png` 1200 × 800; redrawn by `scripts/miniapp-images.mjs`). Spec: miniapps.farcaster.xyz
(`llms-full.txt`) and the `@farcaster/miniapp-core` zod schemas (`manifest.ts`, `embeds.ts`), read
28 Nov 2026. The manifest's `accountAssociation` comes only from `MINIAPP_ACCOUNT_ASSOCIATION_HEADER`,
`_PAYLOAD` and `_SIGNATURE` (vars, empty by default), and only when the payload's `domain` equals the
manifest's host and the header's type is `custody` or `auth`; until then it is absent and the manifest
says `noindex: true`. `MINIAPP_HOME_URL` (https origin) names the domain, else the request's origin.
Inside a host, `@farcaster/miniapp-sdk` 0.4.0 (pinned, published 27 Oct 2026; loaded only when the
page is framed or in a React Native WebView, never for `/embed/`) calls `sdk.actions.ready()` and
gives the host's wallet (`sdk.wallet.getEthereumProvider()`), which the provider abstraction offers
first as "Mini app wallet" (`walletOptions(…, miniapp)`, kind `miniapp`) and uses when no other wallet
was chosen. Pages still refuse every frame; a Farcaster **web** client shows mini apps in an iframe, so
it works there only once `MINIAPP_FRAME_ANCESTORS` names its https origin(s) (empty by default; mobile
clients use a WebView and need nothing). ⚠️VERIFY which origins the web clients frame from before
setting it.

Base's docs (docs.base.org "Migrated and Deprecated Products", read 28 Nov 2026) say MiniKit and Base
App mini apps are **sunset**: Base App is now Coinbase Wallet, which opens standard web apps in its
in-app browser with no manifest; an app is listed by registering it on the Base Dashboard. There the
site runs as a web page and its injected wallet is found by EIP-6963 like any other.

**The user's steps:** (1) deploy on the final domain; (2) for Coinbase Wallet / Base App, register the
app on the Base Dashboard (the same project as the Builder Code); (3) for Farcaster, open the
Farcaster developer tools' manifest tool (farcaster.xyz/~/developers, ⚠️VERIFY the current location),
enter the exact domain, sign the account association with the Farcaster account that will own the
app, and set the three `MINIAPP_ACCOUNT_ASSOCIATION_*` values (and `MINIAPP_HOME_URL`) in the build
environment, then rebuild and deploy; (4) check the manifest and an embed with the developer tools'
preview.

### US geoblock (`lib/geoblock.ts`, `worker/index.ts`)

The quest FAQ excludes projects that enable trading for US users, and Coinbase tokenized stocks are
for persons outside the U.S. The Worker reads Cloudflare's country (`request.cf.country`, else the
`CF-IPCountry` header) and answers **451** with a plain message to `POST /api/faucet`,
`POST /api/one-click/quote` (the one-click buy's server check, without which no order is prepared),
the paymaster routes and MCP `tools/call` of `prepare_mag7_order`
(the only tool returning unsigned transactions; batches too) from `US`, `PR`, `GU`, `VI`, `AS`,
`MP` and `UM` (`BLOCKED_COUNTRIES`). The routes repeat the check with the country the Worker passes
on in `x-grabit-country` (it drops any value a client sent). Reads, pages, the public API and the
other MCP tools stay open. `GET /api/eligibility` tells the page the visitor's status (no cookie,
no fingerprint); for a blocked visitor the order panel, borrowing and lending, liquidity and the
test-ETH button become a notice (`app/product-ui/Eligibility.tsx`). An unknown country (no header,
for example local development) follows `UNKNOWN_COUNTRY_POLICY`, today `"attestation"`.
**Local QA only:** Miniflare reports the host's own country (US here), so `DEV_COUNTRY_OVERRIDE=KR
npm run dev` makes the **dev server** report another one. It is a compile-time constant
(`build/dev-country.ts`, `define` in `vite.config.ts`), set only for `vite serve`: every build
compiles the empty string, the branch is dead code in a built Worker, and it is not a Worker
variable, so nothing set on a deployment (var, secret, header, query) changes the country
(`tests/geoblock.test.mjs` scans the built bundle and runs the built Worker with all of them).
Before a wallet's first transaction every visitor ticks "I am not a U.S. person and I am not in the
United States" (`lib/attestation.ts`, localStorage per address, read with try/catch), and
`sendFromWallet` checks the same again. The attestation is a convenience for honest visitors, not a
security control; the country is a network location a VPN changes.

### Partner surface

- Public REST API, read-only, CORS open, described in `/api/v1/openapi.json`: `GET /api/v1/mag7`
  (latest NAV record), `GET /api/v1/mag7/dex-gauge` (the DEX-vs-NAV gauge from Base mainnet, with the
  units of the stored basket fixing; needs no Base Sepolia deployment; while the US session is closed its `indicative` field is always an object: the weekend indicative value, marked `notANav`, or `unavailable` with a reason and no number (no basket fixing, unreadable averages, a refused pool); `null` only in session; `feedsLive` says whether the feeds' own hours are open, true on a weeknight), `GET /api/v1/mag7/pools`, `GET /api/v1/mag7/activity`,
  `GET /api/v1/mag7/usage` (the team's wallets from `lib/stocks/team-wallets.ts` counted apart: the operator wallets the pins name and `TEAM_TEST_WALLETS`, the end-to-end test wallet, which must be listed there and deployed before it is used so the usage count, which is kept as it grows, never takes its activity for an outside wallet's; with the covered call and put desks' events, the indexes created on Base from the factory's views and distinct wallets across both chains, each part `unavailable` with a reason until it can be read; 503 `not_deployed` while neither the fund nor the index factory is pinned),
  `GET /api/v1/mag7/calls` (the covered call desk; 503 `not_deployed` until it is pinned),
  `GET /api/v1/mag7/puts` (the cash-secured put desk; 503 `not_deployed` until it is pinned),
  `GET /api/v1/indexes` and `GET /api/v1/indexes/{address}` (user-created indexes on Base mainnet),
  `GET /api/v1/session` (the US session by the calendar in both modes and by each pinned session guard, read live, with whether they agree),
  `GET /api/v1/permissions` (every contract's keys, what each can and cannot do, and the holders read from Base Sepolia once deployed).
  `GET /api/v1/status` (whether the system is alive now; see Status under Pages; always 200).
  `/llms.txt` (`public/llms.txt`) describes the site for agents.
- MCP server at `/mcp` (`lib/mcp/server.ts`, tools in `app/mcp/tools.ts`), about 30 tool calls a
  minute per address. Eleven tools, none signs or sends (`get_index` reads user-created indexes, `get_session_status` the session by the calendar and each guard on chain, `get_mag7_calls` the covered call desk, `get_mag7_puts` the put desk): `get_mag7_nav`, `verify_mag7_nav`,
  `get_mag7_holdings` (with `dexVsNav`, the gauge for the record's units), `quote_mag7_order`, `prepare_mag7_order` (unsigned transactions for the
  user's own wallet), `get_mag7_pools`, `get_mag7_market_activity`, `get_session_status`, `get_mag7_calls`, `get_mag7_puts`.
- Internal JSON behind the pages: `/api/stocks` (records, history and the basket document),
  `/api/fund`, `/api/health`.

### Engine (`lib/engine/`)

What remains of the earlier engine is what the MAG7 NAV job uses: the D1 store
(`repository.ts`: key-value state, the job lease and the relayer outcome of each settlement, in
the three tables of `db/schema.ts`), the settlement client that talks to the relayer
(`settlement.ts`), `runMag7NavCycle` (`runner.ts`), hashing and ids (`fixed.ts`) and the API
helpers. The won-denominated paper strategies, their Upbit market data and the paper investor
ledger were removed with their tables.

### Crons (`worker/index.ts`, schedules in `vite.config.ts`)

- `*/5 * * * *`: the MAG7 NAV record (`runMag7NavCycle` → `runStocksCycle`). Records go through the
  settlement relayer; with no relayer configured every settlement stays `simulated`.
- `4-59/5 * * * *`: the market activity index and the pools' results for their providers
  (`lib/stocks/activity-index.ts`, `lib/stocks/lp-markout.ts`), apart so they never hold up the NAV.
- `* * * * *`: snapshots of the pools and the latest NAV (`runPoolsSnapshot`, `runNavSnapshot`)
  that the public API serves while under 90 seconds old.

Jobs that need a contract log that they are skipped while nothing is deployed.

A NAV record carries the fund's share count as read on Base Sepolia at that moment
(`readWalletShares` in `lib/stocks/cycle.ts`, two tries). When it cannot be read the last value read
stands in with a warning; with none read before (the first cycle after the deploy of 30 Nov 2026 hit
this) the record carries **no count**: the publication says `sharesUnavailable`, the warning gives the
reason, the registry's field stays 0 and `GET /api/v1/mag7` answers `sharesOutstandingMicros: null`
with `recordedState: "unavailable"`. A zero is a count only when the fund was read and had issued nothing.

Each scheduled run stores a heartbeat (`lib/engine/heartbeat.ts`, `withHeartbeat` in the scheduled
handler): one row per job in D1 `engine_state` (`heartbeat:nav-record`, `heartbeat:market-activity`,
`heartbeat:pool-results`, `heartbeat:pools-snapshot`, `heartbeat:nav-snapshot`), overwritten each
run with when it started and finished, whether it threw, and one line on what it did ("skipped: Not
deployed on Base Sepolia yet", "no record: …", "1 NAV record confirmed on Base Sepolia"). `/status`
calls a job stale when its last run is older than two periods and a minute. A new cron needs a row in
`CRON_JOBS` (a test compares it with the build's triggers).

The build's version is in the Worker vars `APP_COMMIT`, `APP_COMMIT_DIRTY` and `APP_BUILT_AT`
(`vite.config.ts`: `git rev-parse HEAD` at build time, or `APP_COMMIT` / `GITHUB_SHA` when there is no
checkout). `npm run deploy:check` refuses a build made from a tree with uncommitted changes.

### Other Workers (`relayer/`)

`grabit-base-relayer` (`relayer/wrangler.jsonc`) is the only component holding a settlement key:
it signs the NAV and rebalance records for Base Sepolia only.
`grabit-base-keeper` (`relayer/wrangler.keeper.jsonc`) closes the pools' gaps to the NAV every
five minutes (cron `3-59/5`). Both are deployed since 30 Nov 2026 (the relayer with its own D1
database, `relayer/README.md`); run wrangler in `relayer/` with `-c wrangler.jsonc` or
`-c wrangler.keeper.jsonc`. Seen that day in the keeper's log: the classic and the range pool "within
its fee of the NAV" (nothing sent), and one `repeg` of the v4 pool after a new NAV record. Since
1 Dec 2026 the keeper says which reason holds when `GrabitNavArbitrage.quote()` offers no trade
(`noTradeReason`, the contract's own arithmetic over the pool's reserves, its fee and the NAV):
within the fee, or "above the NAV by more than its fee, but the best trade ($x) is under the fund's
$10 minimum investment"; the range pool's `NothingToDo` is reported as what it is (the price within
the fee, or what is left rounds to no MAG7). Deployed with the keeper on 1 Dec 2026.

### Out of scope

Real money stays out of scope: no real deposits, withdrawals, custody or payment destinations, no
value for dUSD or MAG7, and no US users. The one exception is the non-custodial one-click basket
buy on Base mainnet (the visitor's own USDC from the visitor's own wallet to that same wallet; Basegate
holds nothing and issues nothing), enabled by the owner's decision of 29 Nov 2026 with its caps and
gates (below). Its caps and gates are not to be raised or loosened without the owner's explicit
approval. The only contracts meant for Base mainnet are read-only price contracts (the basket NAV, the
session guard, the index factory and the index feeds it creates, and optionally the indicative value, which hold nothing), and only with the user's approval (`docs/BASE_PLAN.md`). Never create or name
an address that would receive real funds, and keep the demo, testnet and simulation labels.
Testnet demo orders are not real subscriptions. `GrabitBasketVault` (in-kind creation and redemption) is not deployed and
runs only in simulation (below).

### The in-kind vault against the real tokens (`lib/vault/simulate.ts`, `npm run simulate:vault`)

A Hardhat fork cannot execute B20 tokens (native precompiles, code `0xef`), so `GrabitBasketVault` is
proved against the real c-tokens by `eth_simulateV1` on the public Base node, at one pinned block,
sending nothing (`scripts/vault-simulate.mjs`; needs `npm ci` in `onchain/` for the compiler: solc-js
0.8.28, optimizer 200 runs, `paris`, the same bytes as Hardhat's artifact). Three requests, recorded
in `fixtures/base-tokenized-stocks/vault-simulation.json`:

1. **Main, one call:** USDC's balance slot of a simulated account is overridden (slot 9, the only
   state changed), the vault is deployed by its constructor with units from the app's `fixBasket` at
   $100 a share, the seven c-tokens are bought with the one-click buy's own calls (`buyCalls`) through
   the real router, the vault is approved for the exact amounts, shares are created, 40% are moved to a
   second account that redeems them, and the rest are redeemed. Each stage's balances are read.
2. **Multiplier:** after the creation, one token's multiplier is doubled and another's halved in the
   tokens' storage (ERC-7201 `base.b20.asset`, offset 1), then everything is redeemed.
3. **Blocklist:** after the creation, the vault is put on the tokens' transfer policy in the Policy
   Registry precompile's storage (`members[policyId][account]`), then a transfer in and a redemption
   are tried.

What it found (29 Nov 2026; base/base-std commit `b97145b` for the interfaces and storage layout):

- B20 `balanceOf`, `transfer` and allowances are **raw units**; the multiplier is a display scale
  (ERC-8056: `balanceOfUI = balanceOf × multiplier / 1e18`). A multiplier change moves no balance the
  vault counts, so `holdingsPerShare()` and every redemption are unchanged by a split. Transfers are
  exact to the base unit. The vault's logic is right for B20; its NatSpec, which says balances are
  shares times a multiplier and a transfer can arrive a unit short, describes other tokens, and its
  4-unit `ROUNDING_ALLOWANCE` is not needed here (4 base units of each token stay in the vault after
  the last redemption). **Reported, not changed:** contract changes are the security review's.
- All seven tokens use transfer policy 5, a blocklist, for the sender, receiver and caller scopes; it
  authorizes any address not on it, the vault's included. If the issuer put a vault on it, every
  `create` and `redeem` would revert (`redeem` is all tokens or nothing), while the vault's own shares
  would still transfer. A pause of a token's transfers would do the same (not simulated).
- The constructor accepts the B20 tokens (code length 1).

`lib/vault/recorded.ts` and the README's block between the `vault-simulation` markers are written by
the script from the same run; `tests/vault-simulation.test.mjs` rebuilds every call from the recorded
inputs, reads the recorded answers again and fails if the vault's code (comments aside,
`solidityLogicHash`) differs from the one simulated: **after any change to the vault's logic, run
`npm run simulate:vault` again and commit the fixture, `lib/vault/recorded.ts` and `README.md`.**
`npm run fork:vault` in `onchain/` no longer forks: it prints the recorded run and whether it is of the
current build. The Integrations page shows the run under "Real tokens"
(`app/product-ui/RealTokens.tsx`), as a dated record, not a live reading.

### On-chain basket NAV (`contracts/GrabitFeedNav.sol`)

`GrabitFeedNav` is the read-only contract proposed for Base mainnet (`docs/BASE_PLAN.md` §3
item 1): it computes the MAG7 NAV on chain from the seven Coinbase NAV feeds and the units of a
basket fixing, as Σ units × answer / 1e18 in 8 decimals with the app's rounding, and serves it as a
Chainlink `AggregatorV3Interface` feed (round ID = sum of the feeds' round IDs, `updatedAt` = the
oldest feed update; `navStatus()` gives a reason code instead of reverting). It refuses a feed past
24 h 15 min (`FEED_MAX_AGE_MS`), a non-positive answer, wrong decimals or an incomplete round, and,
when deployed with Coinbase's OracleRegistry and the tokens (the MAG7 deployment is), a constituent
paused there (`ConstituentPaused`) or an unreadable registry (`RegistryCallFailed`). It has
no owner and no setters; a rebalance is a new deployment with the new units. It is tested in
`onchain/test/GrabitFeedNav.test.ts` against the app's `basketNavMicros`, and
`npm run fork:feed-nav` in `onchain/` deploys it on a Base mainnet fork and matches the app's NAV
from the same feed reads (`fixtures/base-tokenized-stocks/feed-nav-fork-run.json`). It is **not
deployed**; deploying it to Base mainnet needs the user's approval, like any deployment.

### Indexes (`/indexes`, `contracts/GrabitIndexFactory.sol`)

Anyone can build an index of up to ten Coinbase tokenized stocks with chosen weights and get an
on-chain, Chainlink-compatible price for it. The universe is the 13 tokens that have a NAV feed and
are in the Coinbase API's list (`lib/stocks/index-universe.ts`; the COIN feed's token is not listed,
so it is left out). The builder (`app/product-ui/Indexes.tsx`, Build in the sidebar) reads every feed
live from Base mainnet and previews units per share and the index value with `lib/stocks/index-builder.ts`,
the same arithmetic the factory runs on chain (`fixBasket` with weights). "Create on Base" asks the
connected wallet to call `createIndex` on Base **mainnet** (`sendFromWalletOnBase`: switch to Base if needed and chain check,
geoblock, attestation, Builder Code suffix; the user pays gas, no value moves) only once the factory
is pinned in `lib/deployment.ts` (`BASE_MAINNET_DEPLOYMENT.indexFactory`, `null` now): until then the
button is replaced by "Index factory not deployed on Base yet" and the preview still works. Created
indexes are listed, and each `/indexes/<address>` page checked in the browser (on-chain `navStatus()`
against the NAV recomputed from the feeds at the same block), from the factory's and the index's
views: the public RPC refuses `eth_getLogs`. Public API: `GET /api/v1/indexes` and
`GET /api/v1/indexes/{address}` (503 `not_deployed` now); MCP tool `get_index`. The factory is
**not deployed**; deploying it to Base mainnet costs real gas and needs the user's approval
(`npm run deploy:mainnet-readonly` in `onchain/`, which also pins its address and block).
`npm run fork:index-factory` in `onchain/` runs
it on a Base mainnet fork (`fixtures/base-tokenized-stocks/index-factory-fork-run.json`).

### One-click basket buy on Base mainnet (`lib/oneclick/`, `app/product-ui/OneClickBuy.tsx`) — ENABLED (owner's decision, 29 Nov 2026)

A real-money path from the visitor's own wallet. **The owner approved enabling it on 29 Nov 2026**:
`ONE_CLICK_BUY_ENABLED` is pinned to `"true"` in `vite.config.ts` (only the exact string `"true"`
enables it, `oneClickConfig`; an absent or any other value is off). The caps and gates below are
unchanged: $25 an order, $50 a wallet a UTC day, the US geoblock and the attestation, and the refusals
listed under "Refused". **Still untested with a real wallet and real USDC** until the owner's own first
small order: so far only mocked providers, the unit tests and the recorded `eth_simulateV1` runs.
Non-custodial: from the visitor's own wallet, USDC buys each stock of MAG7
(equal weights) or of a created index (its current value weights; every stock needs a pinned pool, so
an index holding ANTc, CRCLc, INTCc, MSTRc, SNDKc or SPCXc cannot be bought) through the pinned
Aerodrome Slipstream pools, recipient the buyer; Basegate never holds funds, issues nothing and takes no
fee. Shown on the MAG7 page ("Buy the seven stocks directly", `#one-click`), on `/indexes/<address>`
("Buy this index") and as an option in `/start` step 6.

- **How the server's quote reads Base** (`readServerQuote`; decided on 1 Dec 2026 by the owner's
  delegation, because Base's own RPC refuses Cloudflare's shared addresses most of the time and the
  enabled buy could not be used). In order: (1) with the secret `BASE_MAINNET_RPC_URL` set, that
  private endpoint and then Base's own RPC, nothing else, as before; (2) without it, Base's own RPC
  alone, tried once; (3) when that refuses, the pinned public fallbacks **only under the two-endpoint
  agreement rule**: bloXroute (`base.rpc.blxrbdn.com`) and one Pocket gateway must return the same
  block hash and byte-identical feed, pool, fee, quoter and registry answers for every read of the
  quote at one block number (`eth_blockNumber` alone is asked of the first only; a read at "latest",
  a log query or anything else that cannot be compared is refused). Two Pocket gateways are one
  network and never a pair; a difference in any call, a second network that does not have the block
  after four tries, or only one network answering, is a 503 as before and nothing is counted or
  prepared. The answer names what served it (`quote.rpc`: `own`, or `agreement` with both hosts), and
  the Worker logs "One-click quote: … agreed on N reads at block B" or why not. The other gates
  (session, fresh feeds, the Coinbase API and registry pauses, each pool within 1% of its feed), the
  caps and the slippage are unchanged, and so is the browser's own rebuild-and-compare and
  `eth_simulateV1` from the visitor's read of Base's RPC. **To tighten back:** set the private
  endpoint (`npx wrangler secret put BASE_MAINNET_RPC_URL --name grabit-base`); with it set no
  third-party endpoint is ever asked for a quote. Tests: `tests/one-click-agreement.test.mjs` (a real
  two-network read of 1 Dec 2026, `fixtures/base-tokenized-stocks/one-click-agreement.json`, recorded
  by `scripts/one-click-agreement-record.mjs`: 83 reads agreed) and `tests/rpc-failover.test.mjs`.
- **To switch it off:** set `ONE_CLICK_BUY_ENABLED` to `"false"` in `vite.config.ts`, rebuild and
  deploy (the var is compiled into `dist/server/wrangler.json`). Off, the panel is the live,
  read-only preview that says "One-click buying is not enabled" (`ONE_CLICK_DISABLED`) with no control
  that sends, `intent: "sign"` answers 403 `one_click_disabled`, and `sendBasketOrder` refuses before
  the wallet is asked. That path and its tests stay (`tests/one-click.test.mjs`, and the
  `ONE_CLICK_BUY_ENABLED` `"false"` rendering in `tests/rendered-html.test.mjs`).
- The panel (`oneClickStep` in `lib/oneclick/panel.ts`, tested for every combination): the live quote
  (per stock: USDC in, what you would receive, the minimum, price paid, the pool's fee, price impact
  against the pool's mid price, the pool against its NAV feed; totals) is always shown, with a first
  line "Real USDC on Base mainnet, at most $25 an order" and the panel's own terms (not an offer, no
  advice, Basegate holds and issues nothing, no affiliation, not for U.S. persons). A control that sends
  exists in one state only, `review`. Before it, in order: a geoblocked visitor gets the region notice;
  a live quote with any gate against it lists the reasons ("Buying would be refused now") and offers
  nothing to send; no wallet gives "Connect wallet"; a connected wallet gives the attestation once
  (`TransactGate`); an amount outside the caps or with a fraction of a cent gives the reason; an
  unreadable Base or a quote still loading says so. `review` shows what is paid, the exact USDC approval
  to the router (with its Basescan link, never unlimited), the minimum received for each stock, the
  slippage limit, the pool fees and the deadline, then "Buy for $x USDC". The page gets the settings
  with its first HTML (`ServerConfigProvider` in `app/layout.tsx`, from the Worker's vars) and again
  from `GET /api/eligibility`. While it is on, the Not an offer note in the footer names the exception,
  `/start` marks the step-6 option as real funds, and Risks (`/limitations`) has a section on it (it
  says the path has not yet been used with a real wallet: remove that sentence after the first order).
- The rendered tests (`tests/rendered-html.test.mjs`, `tests/compliance.test.mjs`) load the vars the
  build pins (`tests/built-vars.mjs` reads `dist/server/wrangler.json` into the tests'
  `cloudflare:workers` env), so they see the enabled panel, and switch the var to `"false"` for the
  disabled rendering.
- Contracts (Base mainnet, verified 28 Nov 2026): the pinned pools' factory `0x9cb22058…7a76` is
  Dromos Labs' Metadex Slipstream (aero.xyz) Base deployment, `dromos-labs/metadex-slipstream-public`
  `deployment-addresses/cl-base.json`, which lists `swapRouter` `0x9Ee35Bf1bd69a03c6F0393582030fCe8Bb93D418`
  (on chain `factory()` = the pools' factory, `WETH9()` = `0x4200…0006`) and `metaquoter`
  `0x1dDfeC5058180C207F55BB77D95AcDd0d8227868`. It is not in `aerodrome-finance/slipstream`'s README,
  whose three routers serve other factories. The router ABI is the repository's `ISwapRouter`
  (`exactInputSingle` with `int24 tickSpacing`); the metaquoter's `quoteExactInputSingleV3(pool,
  tokenIn, amountIn, sqrtPriceLimitX96)` comes from another integrator, ⚠️VERIFY against Aero's own
  docs, and is checked: `node --experimental-loader ./tests/cloudflare-loader.mjs
  scripts/one-click-record.mjs` recorded, for each of the seven pools, the quote for $25/7 and an
  `eth_simulateV1` of approve + `exactInputSingle` + `balanceOf` through the real router from a USDC
  holder: the router paid exactly the quoted amount and the c-token reached the recipient
  (`fixtures/base-tokenized-stocks/aero-quotes.json`, `aero-router-read.json`). That is the swap test:
  a Hardhat fork cannot run the B20 tokens, but the public node's simulation does.
- An order: the quote is read in the browser (`readBasketQuote`: feeds, pools, the router's factory,
  each pool's fee, the quoter per leg), then `POST /api/one-click/quote` (same-site, US geoblock 451,
  10 a minute per visitor) quotes again and adds the Coinbase Tokenized Stocks API check;
  `intent: "sign"` needs the attestation (and answers 403 `one_click_disabled` when the var is off).
  It counts the order against `ONE_CLICK_DAILY_USD` (50) per wallet per UTC day in D1
  (`engine_state`, key `oneclick:wallet:<day>:<address>`) when the order is prepared, whether or not
  the wallet then confirms it, takes it back off and refuses when the total would pass the cap (two
  orders prepared at once cannot both pass), and
  returns the calls: one exact USDC approval to the router for the order's total, then one
  `exactInputSingle` per stock with `amountOutMinimum` = the fresh quote less `ONE_CLICK_MAX_SLIPPAGE_BPS`
  (50, at most 100) and a deadline ten minutes after the quote's block. The page shows the approval
  and the server's minimums, rebuilds the calls, refuses any difference or an approval that is not the
  reviewed total to the base unit, refuses a blocked or unattested visitor (`mayTransact`, the page's
`walletMayTransact`: the same geoblock and attestation refusal as `sendFromWallet`, applied before the
simulation because the batch does not pass through those senders), simulates all of them from the
wallet with `eth_simulateV1`, and sends one
  `wallet_sendCalls` on 8453 (Builder Code as the `dataSuffix` capability, or Base Account's SDK
  suffix) or, without batching, each through `sendFromWalletOnBase` (chain switch and check, gates,
  suffix), each remaining swap simulated again first (`lib/oneclick/send.ts`).
- Refused (`oneClickGates`): the US session closed; a feed older than 24 h 15 min; a Base read older
  than two minutes; a token paused or changed in the Coinbase API; a token paused in Coinbase's
OracleRegistry on Base, or a registry that cannot be read (`legsRegistryGate` in `lib/oneclick/quote.ts`,
`oracleRegistryGate`, read at the quote's block in the browser preview and again on the server); any pool more than 1% from its feed
  (the publisher's `POOL_TOLERANCE`); a leg quoted at nothing; a router not on the pools' factory; over
  `ONE_CLICK_MAX_USD` (25) an order or the day's cap (also checked in the browser, per wallet in
  localStorage, as a convenience; the server's count is the cap). Minimum order $1.
- **Not yet done, the owner's:** the first small order with a real wallet and real USDC (start at the
  $1 minimum, in the US session). ⚠️VERIFY with it: that the wallet shows the approval for exactly the
  order's total; that a batching wallet (Base Account) sends the eight calls as one `wallet_sendCalls`
  on 8453 and a non-batching wallet walks approve then seven swaps; that the c-tokens arrive in the
  wallet and Portfolio shows them; and that D1 `engine_state` exists on the deployed Worker (without
  the database the quote route answers 503 and nothing can be prepared).

### On-chain US session (`contracts/GrabitSessionGuard.sol`)

`GrabitSessionGuard` wraps any Chainlink feed (a Coinbase NAV feed or a `GrabitFeedNav`) and computes
on chain whether the US equity session is open, with the same calendar as
`lib/stocks/market-session.ts`: Mon–Fri 04:00–20:00 New York, US daylight saving computed from the
timestamp, the NYSE full-day holidays of 2026–2028 and NYSE's five early closes of those years
(27 Nov and 24 Dec 2026, 26 Nov 2027, 3 Jul and 24 Nov 2028) as constants. On an early-close day
the session ends at 17:00 New York (`EARLY_CLOSE_MINUTE`, state `EarlyClose` = 6, appended so 0–5
keep their meaning; `isEarlyCloseDay(day)`); the app's `NYSE_EARLY_CLOSES` and `sessionCloseMinute`
say the same, so the publisher records nothing after 17:00 on those days. `latestRoundData()` reverts
`MarketClosed(state, nextOpen)` while closed; `latestRoundDataUnchecked()`, `isSessionOpen()`,
`sessionStatus()` and `sessionStatusAt(t)` report without reverting. From 2029-01-01 00:00 New York
it reports `CalendarExpired` and stays closed; extending the calendar is a new deployment (`version`
is 2). Its tests compare it with the app's function at every hour of 2026–2028, one second either
side of 04:00, 17:00 and 20:00 on every day, and around every clock change, holiday and early close
(`onchain/test/GrabitSessionGuard.test.ts`). `contracts/examples/SessionAwareConsumer.sol` shows a
consumer that settles only through the strict read; the lending market is unchanged (its NAV from
the fund is refused after an hour, which already stops loans and liquidations after each close).
`isSessionOpen()` computes the state alone (8,711 gas with the call before 17:00 New York, 8,893
after, when it also asks whether the day is an early close; 8,613 with the first two-year calendar),
for the v4 hooks below.

**Session modes** (`SessionMode`, an immutable constructor argument; `mode()`): `Extended` (0) is the
session above, US trading hours, and stays what the app's publisher gate, the fund, the Sepolia stack
and both v4 hooks use; **nothing about them changed**. `FeedHours` (1) is the hours the feeds are
live: each trading day's session starts at 20:00 New York the evening before, so Sunday 20:00 to
Friday 20:00 without a break in an ordinary week; a full-day holiday is closed from 20:00 the evening
before to 20:00 on the holiday; an early-close day ends at 17:00. It is for an integrator such as a
lending market, for whom "closed" should mean the feed is frozen, not that New York is asleep
(Extended closes eight hours every night while the feeds update). `sessionStatusFor(mode, t)` (pure)
answers for either mode from any guard; `sessionStatus()`/`sessionStatusAt(t)` use the guard's own. In
FeedHours `nextOpen` is the 20:00 that starts the next (or the current) trading day's session and
`closesAt` the end of the unbroken stretch (Friday 20:00 in an ordinary week). The app mirrors it:
`marketSession(t, "feed_hours")` (default `"extended"`), and the Solidity/TS equivalence tests run
both modes over the whole calendar. Sources: Chainlink's published schedule for its 24/5 US equities
data (docs.chain.link/data-streams/market-hours: weekly open "20:00 Sun", weekly close "20:00 Fri", no
daily breaks, NYSE holiday calendar) and the feeds' own rounds: **all 1,941 recorded rounds fall
inside FeedHours with no exception and no tolerance** (the nearest to an edge is 20 s after a 20:00
open and 36 min before a close; 254 of them fall outside Extended, all between 20:00 and 04:00),
checked in `tests/market-session.test.mjs` and on chain in `onchain/test/GrabitSessionGuard.test.ts`.
FeedHours costs the same to ask (8,714 gas by day, 8,783 from 20:00).
The app pins two guards around `GrabitFeedNav` for Base mainnet in `lib/deployment.ts`
(`BASE_MAINNET_DEPLOYMENT.sessionGuard`, Extended, and `sessionGuardFeedHours`, FeedHours; both
`null` now); the session tile, `/primitives` and the `/developers#base` card add a "Feed hours" line
from the app's calendar (`feedHoursLine` in `lib/story/market-now.ts`). Once pinned, the "US market closed" notice adds what the contract says
(`lib/stocks/session-guard.ts`), or that it could not be read. While `null`, nothing extra is shown.
It is **not deployed**; deploying it to Base mainnet costs real gas and needs the user's approval.

**What the calendar rests on** (`fixtures/base-tokenized-stocks/nyse-holidays.json`,
`feed-rounds-history.json`; `scripts/feed-rounds-record.mjs` re-records the second): NYSE's own page
for the holidays and early closes, and every round of the seven MAG7 feeds from 16 to 27 Nov 2026
read on Base. On the early close of Fri 27 Nov the feeds updated after 13:00 (last at 14:27 New York)
and never later, against 11 and 10 updates between 17:00 and 20:00 on the ordinary Fri 20 and Wed 25
Nov; one quiet afternoon cannot prove the minute they stopped, so both calendars take 17:00, the
latest time an NYSE venue trades that day. **The same rounds show the feeds also update overnight**:
from Sunday 20:00 New York through Friday 20:00, and from 20:00 on the evening of a holiday (all seven
updated within a minute of 20:00 on Sun 22 Nov and on Thanksgiving, Thu 26 Nov), so the session here
(04:00–20:00) is a subset of when the feeds are live. It never reports open while the feeds are
frozen; it does report closed overnight while they update. That is what the `FeedHours` mode above is
for; the app's own session (the publisher gate, orders, the pools) stays `Extended`.

### Session guard adapters (`contracts/adapters/`)

Per-integration contracts that put a `GrabitSessionGuard` under existing lending protocols; **not
deployed and not in the mainnet deploy set** (an integrator deploys one per market).

- `GrabitMorphoOracle`: Morpho Blue's `IOracle.price()` (1e36-scaled; interface and scale factor
  from morpho-org/morpho-blue `f8631a2` and morpho-blue-oracles `198d2b1`, cited in the NatSpec)
  from a guarded base feed and an optional quote feed. Strict mode reverts `MarketClosed` while the
  session is closed, so a Morpho market's `borrow`, `withdrawCollateral` (with debt) and `liquidate`
  revert off-hours; `serveLastPriceWhileClosed` (immutable) serves the last answer instead.
- `GrabitGuardedAggregator`: the guard has no `latestAnswer()`, which Aave v3's `AaveOracle` reads
  (aave-dao/aave-v3-origin `8305565`); this adds Chainlink's `AggregatorInterface` reads, reverts
  `MarketClosed` off-hours and `InvalidPrice` rather than answer zero (Aave would fall back to another
  oracle), and adds a staleness limit.
- The adapters take any guard and have no mode of their own: a lending market that should run
  whenever the feed is live takes a `FeedHours` guard (liquidations stop only from Friday 20:00 to
  Sunday 20:00 New York, on holidays and after an early close); one that should follow US trading
  hours takes an `Extended` guard.
- Both read through `GrabitGuardedRead` (positive answer, `maxAge` while open). The app's mirror of
  the Morpho arithmetic is `lib/stocks/morpho-oracle.ts`.
- Tests: `onchain/test/GuardAdapters.test.ts`; `npm run fork:guard-adapters` in `onchain/` around the
  real Coinbase NVDA feed at three pinned blocks (in session 63015124: `price()` =
  1.4722615619e36; early-close evening 63141124 and weekend 63438124: `MarketClosed`), fixture
  `guard-adapters-fork-run.json`.
- `docs/INTEGRATING_SESSION_GUARD.md` is the integrator guide (linked from the README and from the
  "Session guard adapters" card of `/developers#base`, which names no address). Slither scans
  `contracts/adapters/` too (`onchain/scripts/slither.sh`).

### Weekend indicative value (`contracts/GrabitIndicativeNav.sol`, `lib/stocks/indicative.ts`)

While the US session is closed the NAV feeds hold their last answer and the Aerodrome pools keep
trading. `GrabitIndicativeNav` (owner-less, for Base mainnet, **not deployed**) values the basket of a
`GrabitFeedNav` (its feeds and units, read at construction) at each constituent's pinned Aerodrome
Slipstream pool as a TWAP: `observe([window, 0])` tick cumulatives over a constructor-set window
(30 minutes for MAG7), the average tick rounded toward −∞, `1.0001^tick` turned into dollars with 8
decimals per whole token (USDC 6 decimals counted as exactly $1, c-tokens 8; token0/token1 order
checked per pool against the factory's `getPool`), value = Σ floor(units × price / 1e18). **It is
indicative, not a NAV: nothing in the fund, the lending market, the desks or the pools reads it, and
nothing may settle on it.** `description()` is the NAV's followed by " indicative (DEX TWAP)".

- Only pools, the factory and feeds are called; **no token contract is called** (decimals are
  constructor arguments), so it runs on a Hardhat fork, where B20 tokens cannot.
- `indicativeStatus()` → `(value, frozenNav, deviationBps, status, index)` never reverts. Status:
  `PoolCallFailed`, `WindowNotCovered` (the pool's observations do not reach back over the window),
  `TwapSpotDeviation` (average tick more than `maxTickDeviation`, 100 ticks ≈ 1%, from the spot tick),
  `FeedCallFailed`, `NonPositiveAnswer`, `OutsideNavBand` (more than `maxNavDeviationBps`, 15%, from
  the frozen NAV: the same units at the feeds' last answers whatever their age). `latestRoundData()`
  (AggregatorV3 shape) and `sessionAwareValue()` revert on any of them; `poolStatus(i)` shows one pool.
- `sessionAwareValue()` → `(value, source, updatedAt)`: the official `GrabitFeedNav` NAV while the
  guard says open (and a revert `OfficialNavUnavailable` if it is not Ok, never the indicative value
  in its place), the indicative value while closed. `sessionAwareStatus()` is the non-reverting form.
- The app computes the same number itself (`lib/stocks/indicative.ts`: `sqrtPriceAtTick`, a bit-for-bit
  port of Uniswap's TickMath, `averageTick`, `tickPrice8`, `indicativeValue`, `readPoolTwaps`) and shows
  it on the DEX-vs-NAV gauge only while the session is closed (`wantsIndicative`), refusing it with the
  reason in the same three cases. Once `BASE_MAINNET_DEPLOYMENT.indicativeNav` is pinned (`null` now)
  it also reads the contract at the same block and says whether it matches.
- Tests: `onchain/test/GrabitIndicativeNav.test.ts` (18: tick maths against the app over 240 ticks and
  seven decimal pairs, token order, window rounding, every status, the session-aware view, deployment
  refusals, the pre-flight's plan), `tests/indicative.test.mjs` (9), `npm run fork:indicative` in
  `onchain/` on Base mainnet forks: at block 63438124 (Sat 28 Nov 2026 15:00 UTC) the contract
  answered 9959826560 ($99.59826560) against a frozen NAV of 10000000005, −0.40%, identical to the
  app's figure (the spot gauge gave $99.629019, −0.37%); at 63015124 (in session)
  `sessionAwareValue()` answered the official NAV. Fixture `indicative-fork-run.json`. A read costs
  about 765,000 gas on the real pools (a view), the deployment about 3.0M.
- Deployment is optional and separate (`-- --with-indicative`, "Deploying" below). `/developers#base`
  has a "Weekend indicative value" card (not deployed; how a contract reads it).

### Covered call desk (`contracts/GrabitCallDesk.sol`)

`GrabitCallDesk` runs weekly covered calls on MAG7 on Base Sepolia. Holders `deposit` MAG7 for the
pending epoch (withdrawable until it starts); anyone calls `startEpoch()` once the previous epoch is
final, which sets the strike `strikeBps` (200) above the fund's `currentNav()` (refused past an hour)
and expiry 7 days later. Anyone `buyCalls(size, maxPremium)` up to the deposited MAG7 until a day
before expiry, paying dUSD at the Black–Scholes price of that moment, computed on chain by
`contracts/GrabitBlackScholes.sol` (Abramowitz–Stegun normal CDF, 18-decimal ln/exp/sqrt, about 25k
gas) at the fixed volatility (30%) and rate (4%) of the constructor; the app recomputes it with
`lib/calls/black-scholes.ts` and flags a gap above 2 micros (`PREMIUM_TOLERANCE_MICROS`). After
expiry anyone submits the first NAV record at or after expiry: the registry's `publishedPayload`
proves it was published and `previousEffectiveAt` that the record before it is from before expiry, so
no later record can be submitted (`RecordNotFirst`; the app finds the record from the registry's state,
`firstRecordAtOrAfter`, below). Two hours later anyone calls `settle()`.
Each call pays MAG7 worth `max(NAV − K, 0)`; depositors get the rest pro rata with every premium
(`claim` or `claimAndDeposit`), all rounded down. With no record 14 days after expiry anyone can
`voidEpoch`: premiums back, MAG7 back. No owner, administrator, pause or setter. The app pins it as
`callDesk` (and `blocks.callDesk`) in `lib/deployment.ts`; it is deployed with the rest of the stack
(`npm run deploy:sepolia` in `onchain/`).

### Cash-secured put desk (`contracts/GrabitPutDesk.sol`)

`GrabitPutDesk` is the call desk's other half, with the same epochs, rules and settlement. Writers
`deposit` dUSD as collateral for the pending epoch (withdrawable until it starts); `startEpoch()` sets
the strike `strikeBps` (200) below `currentNav()`, rounded down, and the epoch's capacity at
collateral / strike MAG7 shares, rounded down, so the puts can never pay more than the collateral.
Anyone `buyPuts(size, maxPremium)` up to that capacity until a day before expiry, paying dUSD at
`GrabitBlackScholes.putPrice` (the direct formula, P = K·e^(−rT)·N(−d2) − S·N(−d1)), which the app
recomputes with `putPrice` in `lib/calls/black-scholes.ts` and flags above 2 micros
(`PUT_PREMIUM_TOLERANCE_MICROS`; measured at most 0.9984 over 1,620 inputs). It settles on the first
record at or after expiry, and on no other, exactly as the call desk does (`checkSettlement` and
`firstRecordAtOrAfter` serve both). Each put pays dUSD `size × max(K − NAV, 0)`, the buyers' reserve
capped at the collateral; writers get the collateral left and every premium pro rata (`claim`, or
`claimAndDeposit` to roll the collateral), all rounded down. With no record 14 days after expiry
anyone can `voidEpoch`. No owner, administrator, pause or setter. The app pins it as `putDesk` (and
`blocks.putDesk`); `npm run deploy:sepolia` deploys it after the call desk, and the
rehearsal runs a put epoch from a writer's deposit to a fall in MAG7 settled on the first in-session
record and both claims, checking the app's arithmetic against the contract's. Its events are market
activity (`putDeposit`, `putWithdraw`, `putBuy`, `putClaim`) and usage (`putDesk`).

### The desks' first epochs and `scripts/desk-epochs.mjs`

Both desks' first epochs are **live since Tue 1 Dec 2026** (started by the team's test wallet, team
activity; the owner delegated the decision; `onchain/rehearsal/first-epochs.json` has the eight
transactions): call epoch 1, strike $102.607220 from a NAV of $100.595313, expiry 8 Dec 2026 00:14:23
UTC, 0.5 MAG7 deposited and 0.1 MAG7 of calls sold; put epoch 1, strike $98.583406, expiry 8 Dec
00:15:40 UTC, $200 of collateral (capacity 2.028738 MAG7) and puts on 0.5 MAG7 sold. Every premium
the contracts charged equals the app's recomputation to the micro.

`scripts/desk-epochs.mjs` drives the desks with the app's own call builders and the end-to-end
harness's wallet and `sendCall` (dry-run, send, receipt): `npm run desk:status` (read-only: both
desks, the NAV, each premium against the app's figure), `npm run desk:start` (deposit MAG7, start
both epochs, buy a small call and put) and **`npm run desk:settle`**, which after expiry submits each
desk's settlement record and, two hours later on a second run, calls `settle()`. Each step is skipped
when the chain shows it done. Nothing in it is privileged: any key with Base Sepolia test ETH works
(`E2E_PRIVATE_KEY`, read from `onchain/.env.e2e` when the file exists). **Settle the first epochs on
8 Dec 2026**: run it from about 00:25 UTC, and again from about 02:30 UTC (if no record lands before
the 01:00 UTC close, after 09:00 UTC; a run is also scheduled for 8 Dec 09:20 UTC as a backstop). The whole script, the
settlement included, was proved on a local chain (`settleCommandProof` in the report).

Two things that run found on 1 Dec 2026, **fixed the same day**:

- `readCallDesk` and `readPutDesk` asked the contract for `quote(1 MAG7)`, which reverts
  `CapacityExceeded` when less than one share is left to sell (call epoch 1 had 0.4 MAG7 left), so the
  page and API showed no "One call now" price and the buy panel could not price an order. They now
  quote `min(1 share, what is left)` (the price per share the contract returns does not depend on the
  size) and say "Sold out: …" for an epoch with nothing left, without asking the contract.
- `firstRecordAtOrAfter` (`lib/calls/desk.ts`; the pages' "Submit the settlement record", the
  settled epochs' check, and now the script too) bisected block times from block 0 and read
  `eth_getLogs` over 2,000 blocks, both refused by the public Base Sepolia RPC the browser reads
  ("pruned history unavailable … earliest available 52000000"; "limited to a 200 range";
  `fixtures/base-tokenized-stocks/base-sepolia-rpc-limits.json`). It now finds the record from the
  registry's **state**: `latestNav` at about twenty blocks, bisected between the fund's pinned
  deployment block and the latest (records are published in time order, so the first block whose
  latest record is at or after expiry holds it). No logs, nothing under the deployment block; the
  contract refuses any record but the first at or after expiry whatever is found. Every other log
  read in the app (the activity index, the pools' results) already asks 100 blocks at a time.

### Weekend-aware v4 pools (`lib/stocks/closed-market.ts`)

Both Uniswap v4 hooks (`GrabitRwaLiquidityHook`, `GrabitRangeLiquidityHook`) take an optional
`GrabitSessionGuard` as their last constructor argument (immutable; address zero keeps the old rules:
a NAV under an hour old, the fee 0.30% rising to 1.00% over its hour). With a guard, while it says
the US session is closed, the pool keeps trading on the last record for up to four days: a swap that
moves the price away from that NAV pays 1% at the record rising evenly to 5% after 24 hours; a swap
toward it pays 0.30% and reverts `CrossedNav` if it would end past the NAV; liquidity stays open; the
first record after the open re-centres the v4 pool. Chosen over refusing away-swaps (which would
freeze a pool that sits at the NAV) and over a fee alone (which charges traders who bring the price
back). `swapFee(bool)` gives each direction's fee and `sessionGuard()` the guard. The app mirrors
the rule exactly (`poolSwapFee`), reads each pool's session and per-side fees (`readPoolSession`,
`readSideFees`; `session`/`sideFees` on the pool, `feePipsBySide`/`marketSession` in
`/api/v1/mag7/pools`), and quotes each order with its own direction's fee (`readV4Quote`:
`swapFee`, `marketClosed`); the router's dry run already includes the fee, so the order router's
best venue is honest. `onchain/test/ClosedMarketPools.test.ts` checks a Saturday, the next weekday NYSE
holiday, after 20:00 and before 04:00 (all chosen after the chain's time, `onchain/scripts/_calendar.ts`), toward and away, the fee values, crossing, the four-day limit,
re-centring at the open, no guard on a Saturday and the app's mirror against the fee each hook
charged; the guard adds about 11,500 gas to a swap in session. The hooks keep the NAV price from
`beforeSwap` to `afterSwap` in transient storage, so `onchain/hardhat.config.ts` compiles those two
files for Cancun. `npm run deploy:sepolia` deploys one guard around `GrabitNavFeed` on Base Sepolia
(recorded as `GrabitSessionGuard`) and passes it to both hooks; the app's pin is
`BASE_SEPOLIA_DEPLOYMENT.sessionGuard`. Deployed since 30 Nov 2026.

## What needs the user's approval

- **Any deployment**: of a contract (Base Sepolia or Base mainnet, including `npm run deploy*`
  in `onchain/`), of a Worker (the app, the relayer, the keeper), or of a D1 database.
- **Any administrator action** on a deployed contract: pausing or unpausing, naming a publisher
  or minter, allowlisting, handing over administration, or anything on the Uniswap PoolManager.
- **Any key**: creating, funding or setting the administrator, relayer, keeper, faucet or
  OpenAI keys, or any Worker secret (the private RPC URLs `BASE_MAINNET_RPC_URL` and
  `BASE_SEPOLIA_RPC_URL` included: they carry a provider's key). Never print or commit a key or
  `.env*` (only `.env.example`).
- Sending any transaction.
- **Any change to the one-click basket buy's caps or gates** (`ONE_CLICK_MAX_USD`,
  `ONE_CLICK_DAILY_USD`, `ONE_CLICK_MAX_SLIPPAGE_BPS`, `oneClickGates`, the geoblock and attestation,
  and how the server's quote reads Base: `readServerQuote` and the agreement rule),
  and any other new path that can move real funds.

## Branches

Start work from the latest default branch on a feature branch and merge back through a pull
request. Deploy only a commit that contains the current default branch, so later design and
security changes are never dropped.

## Checks

Run `npm run typecheck`, `npm run lint` (0 errors) and `npm test` (typecheck, clean build and the
full suite). The suite must not touch the network: a cycle given a `fetcher` reads the feeds, the
pools and the fund through it (until 1 Dec 2026 the pool check and the share count went around it to
the live chains, and two tests failed once Monday's prices moved 1% from the fixture's). After relayer changes, also run `npm run typecheck` and `npm test` in `relayer/`;
after contract or script changes, run `npm test` in `onchain/` (every test file in its own process; `npx hardhat test` runs them in one and needs about 7.4 GB). After a schema change in
`db/schema.ts`, run `npm run db:generate` and commit the migration.

## Deploying (with the user's approval)

### Contracts: one command each, rehearsed

`onchain/README.md` ("Deploy day") is the runbook; in short:

1. `npm run rehearse` in `onchain/` (no keys, nothing broadcast): the whole Base Sepolia stack and a
   user's journey on a local chain (deploy interrupted and resumed; claim, invest, redeem, v4
   liquidity, swaps, collateral and a loan, a put epoch through a fall in MAG7 settled on the first
   in-session record after expiry, the call desk through a weekend expiry settled on Monday's record), the Base mainnet read-only set on a fork, and the live `deploy:sepolia` script
   against a fork of Base Sepolia with Uniswap's real PoolManager. The report is
   `onchain/rehearsal/last-run.json`.
2. `npm run deploy:sepolia` in `onchain/` (keys in `onchain/.env`, see `.env.example`): pre-flight
   (chain 84532, distinct keys, Uniswap's PoolManager `0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408`
   checked on chain against v4-core 1.0.2, Multicall3, the CREATE2 proxy, gas estimate against the
   balance), a typed confirmation, then every contract in order, resumable from
   `onchain/deployments/base-sepolia.json`. The pools need a NAV record under 30 minutes old: the run
   stops there (exit 2) until the relayer publishes one, or `-- --publish-first-record` publishes it
   from the relayer key in the US session. It writes the pins (`lib/deployment-generated.ts`), the
   keeper's addresses (`relayer/wrangler.keeper.jsonc`) and the Basescan files, verifies with
   `ETHERSCAN_API_KEY`, and prints the Worker settings to make. About 32.7M gas (34 transactions, rehearsed 29 Nov 2026), 0.00028 test ETH at
   the fees of 28 Nov 2026 (with the L1 data fee's upper bound).
   **Done on 30 Nov 2026**, fresh from `main` (`d2644a8`): the record is complete (14 contracts and
   Uniswap's PoolManager, registry in block 65546525) and the pins are generated from it. The first
   stage sent on 29 Nov 2026 (11 contracts from older sources, among them a session guard with the
   2026–2027 calendar and no modes) is archived in `onchain/deployments/archive/` (kept, never
   deleted; its contracts stay on chain unused). A later redeploy is `npm run deploy:sepolia -- --fresh`,
   which archives the current record the same way and deploys everything again. Without `--fresh` the
   script refuses to resume an incomplete record whose contract sources differ from today's (the
   record's own hash of `contracts/`, or git for a record from before that hash), since that would
   finish a stack from two versions; `--resume-mixed` overrides. A redeploy changes every address: the
   pins, the keeper's config, the README table and the `/weekend` Monday stop's registry
   (`lib/story/weekend-record.ts`, tied to the record by its test) change with it.
3. `npm run deploy:mainnet-readonly` in `onchain/` (`DEPLOYER_PRIVATE_KEY`, a key of its own):
   `GrabitFeedNav` with a fresh MAG7 fixing from the app's `evaluateBasket` at the deploy block,
   two `GrabitSessionGuard`s around it (Extended, pinned as `sessionGuard`, and FeedHours, pinned as
   `sessionGuardFeedHours`) and `GrabitIndexFactory` with the 13-feed allowlist, after checking
   every feed, Coinbase's OracleRegistry (no MAG7 token paused), ETH/USD and the cost in ETH and USD, and a typed confirmation. Four transactions, about 8.5M gas, $0.10 at
   the fees of 29 Nov 2026. Weekdays only: the feeds must be under 24 h 15 min old.
   `-- --with-indicative` adds the optional fifth contract, `GrabitIndicativeNav` (about 3.0M gas),
   on that run or later to a finished set: it first reads each pinned pool's observation ring and, if
   one cannot cover the 30-minute window, prints the `increaseObservationCardinalityNext` call it
   would need with its cost and stops without sending anything; then its own cost and a second typed
   confirmation (`deploy indicative`). It pins `BASE_MAINNET_DEPLOYMENT.indicativeNav`.
4. `npm run deploy:check` at the root (`-- --remote` to list the deployed Workers' secrets): every
   var and secret name of the app, relayer and keeper Workers, and every pin against the records.
   Names only; it never prints a value.
5. After the contracts and the app are deployed, the end-to-end test with a real test wallet
   (below), and `/status` on the deployed app.

### End-to-end test with a real wallet (`scripts/e2e-sepolia.mjs`, `scripts/e2e/`)

`E2E_PRIVATE_KEY=0x… E2E_SITE=https://<the app> npm run e2e:sepolia`, from a checkout of the deployed
commit (the pins are compiled in). A throwaway key holding test ETH only; it is never printed.

- **Browser mode** (default): Playwright drives the public app in Chromium with an injected test
  wallet, an EIP-1193 provider at `window.ethereum` announced with EIP-6963, whose requests are
  answered in Node where the key is (`scripts/e2e/wallet.ts`). Steps: open, connect through the app's own
  picker, region, the attestation, claim dUSD, invest, Portfolio, Transparency, redeem part, collateral
  and a loan, liquidity, write and buy a put, write and buy a call. After each, the result is asserted
  on chain through the RPC with the app's readers (`expectations` in `scripts/e2e/journey.ts`), and the
  receipt of every transaction the pages signed is read (a reverted one fails the step).
- **API-only mode** (`E2E_API_ONLY=1`): no browser. It imports the app's call builders (`fundCalls`,
  `lendingCalls`, `poolCalls`, `liquidityCalls`, `putDeskCalls`), appends the Builder Code suffix
  `GET /api/eligibility` serves, dry-runs each call, sends it from the same wallet and makes the same
  assertions. It works from anywhere and proves the deployed contracts and the app's call-building,
  not the pages.
- **The wallet acts on chain 84532 only**: `eth_chainId` is always `0x14a34`; a switch or add to any
  other chain is refused (so the app's Base mainnet paths cannot be reached with it); before every
  signature it asks the RPC for its chain id and refuses anything else; a transaction naming another
  chain and a raw transaction for another chain are refused; it signs transactions only (no messages,
  no batches). The script itself exits 64 before building a wallet when the RPC is not 84532.
- **Region**: the app answers 451 to transacting from the United States and its territories, and this
  container's Cloudflare country is US. From such a host the browser mode opens the app, connects the
  wallet, then reports `blocked by region (expected from a US host)` and skips every transacting
  step (exit 2). **The owner runs the browser mode from a machine outside the United States.**
- A step is `passed`, `failed`, `blocked` (region, not deployed, the NAV over an hour old by chain
  time, no put on sale) or `skipped` (a step it needs did not pass). Exit 0 all passed, 1 any failed,
  2 none failed but something blocked. `E2E_START_EPOCH=1` lets it start a put epoch when one can be
  started (that locks writers' pending deposits for a week, so it is off by default);
  `E2E_REPORT=<file>`, `E2E_SHOTS=<dir>`, `E2E_RPC`, `E2E_TIMEOUT_MS`, `E2E_HEADED=1`.
- **On the live deployment** (30 Nov 2026, `onchain/rehearsal/e2e-sepolia-live.json`, the team's test
  wallet `0x15B9…E8Cc`, a team wallet in `lib/stocks/team-wallets.ts`; the build that counts it as one
  was deployed before the run): the **API-only mode passed nine steps with 12 transactions** (claim
  10,000 dUSD, invest $200 for 2.009447 MAG7, the app's reader against `balanceOf`, redeem 0.502361
  MAG7 for $50, 0.753543 MAG7 as collateral and $18.75 borrowed, liquidity in the MAG7/dUSD pool, $200
  of put collateral for epoch 1); `put-buy` was **blocked: no put epoch is live** (`E2E_START_EPOCH=1`
  was not set; starting the desk's first epoch is left to the owner). The **browser mode**, from a US
  host: the app opened, the picker listed the wallet and connected it, Transparency's checks completed,
  then `blocked by region (expected from a US host)`: nine steps skipped, nothing sent. So against
  the **deployed** Worker the pages' transacting flows still need the browser mode from outside the
  United States. Playwright here: `PLAYWRIGHT_MODULE=/opt/node-tools/node_modules/playwright/index.mjs`.
- **The pages' transacting flows, proved on 1 Dec 2026** (`onchain/rehearsal/e2e-sepolia-browser.json`):
  the browser mode against the repository's dev server (`DEV_COUNTRY_OVERRIDE=KR npm run dev`, see "US
  geoblock"; the same compiled pins, so the deployed contracts on Base Sepolia; its local D1 seeded
  from a read-only copy of the deployed app's records) with the team's test wallet. **17 steps passed,
  19 transactions confirmed**: the picker and connect (EIP-6963), the attestation, the claim row (no
  claim due: one a day), invest $200 from the order panel, Portfolio, Transparency, redeem part,
  collateral and a loan in the Borrow dialogs, liquidity on Pools (the default plan opens a range
  position), put collateral and a put, MAG7 deposited for the next call epoch and a call bought with
  under one share left. The first run found one harness fault (it expected MAG7-LP where the page
  opens a range position) and no fault in the pages. The harness now reads back the receipt of every
  transaction the pages sign (`wallet.signed`: the app broadcasts after `eth_signTransaction`) and has
  the two call desk steps. Not covered: a batching wallet (Base Account), the one-click buy on Base
  mainnet (the wallet refuses every chain but 84532), and the deployed Worker from a non-US browser.
- **Proved before the deploy** (`npm run e2e:local`, `onchain/rehearsal/e2e-local.json`, 29 Nov 2026): on a local
  chain reporting 84532 with the stack deployed by the live deploy's orchestration
  (`onchain/scripts/e2e-local-stack.ts`), the API-only mode passed all ten steps (15 transactions);
  in a real Chromium the injected wallet was announced, gave its account and chain, refused Base
  mainnet, a message signature and a wrong-chain transaction, and a transaction asked for in the page
  was signed in Node and mined; against the app as it is (no contract pinned, `npm run dev`) the
  browser mode opened the app, was listed by the app's picker and connected, then reported the region
  block and "Not deployed on Base Sepolia yet". The pages' transacting flows were not proved then; they are since 1 Dec 2026 (above). Pointing the built app at a local chain was not done:
  the pins are compiled in, and the pages also need the server's records in D1.
  `tests/e2e-harness.test.mjs` covers the wallet, the runner, the region check and the script's
  refusals with no network.

Commit the records, `lib/deployment-generated.ts`, the keeper config and
`onchain/deployments/verification/` after each deploy, then rebuild and deploy the app: the pins are
compiled in.

### Source verification (`onchain/deployments/verification/`)

`npm run verify:sourcify` in `onchain/` (`scripts/verify-sourcify.mjs`; plain Node, no explorer key,
no `.env`, nothing sent to a chain) submits each contract's exported Standard JSON input to Sourcify's
API v2 and writes `sourcify.json` beside the inputs; `-- --check` only asks what Sourcify holds, and
`-- --mainnet` does the same for `base-mainnet.json`. On 30 Nov 2026 all 14 Base Sepolia contracts are
`exact_match` there, and all 14 are verified on Blockscout too (`-- --blockscout`, its keyless
standard-input API; `blockscout.json`). `onchain/deployments/verification/base-sepolia/README.md` has
both tables and what was seen on the day: Sourcify had guessed four of them from an older
project's similar contracts before anything was submitted. Basescan's own verification needs
`ETHERSCAN_API_KEY` (`npm run verify:sepolia`) or its upload form with the exported files; not done.

### The app Worker

The app Worker is `grabit-base` (https://grabit-base.gana003.workers.dev, D1 `grabit-base`), first
deployed on 29 Nov 2026. Build from a clean tree (`rm -rf .vinext dist`) with
`CLOUDFLARE_WORKER_NAME`, `CLOUDFLARE_D1_DATABASE_NAME` and `CLOUDFLARE_D1_DATABASE_ID` set
(`vite.config.ts`), then run
`npx wrangler deploy -c dist/server/wrangler.json --keep-vars`. Never reuse an older `dist`.
Compare the Worker (`npx wrangler deployments list --name <worker>`) against the proposed
build first, and record the source commit and the prior version in the deployment message
(`--message "source <short sha>, prior version <id>"`).
When a deployment adds or changes a cron, confirm each cron runs in the Worker's logs; a new cron
can register without running until `npx wrangler triggers deploy -c dist/server/wrangler.json`.

After deploying, verify the home page, `/weekend`, Pools, MAG7, Borrow, Transparency, Portfolio and the legacy
redirects on the public URL, and check the NAV cron's outcome. Check the server's own reads too:
`GET /api/v1/mag7/dex-gauge` must answer 200 and name its endpoint in `rpc.hosts` (frozen outside the
US session), `/api/health` must say `connected: true`, and the Worker's log
(`npx wrangler tail <worker>`) shows a line "Base RPC: <endpoint> <reason>; trying the next
endpoint" for each endpoint that refused and "no endpoint answered" when all did.

## Security review

`docs/SECURITY_REVIEW.md` is the internal review of 29 Nov 2026 (not an audit): scope, method, the
findings with their tests, what was not covered and the residual risks. `docs/THREAT_MODEL.md` is the
one-page threat model. Rules that came out of it and must stay:

- `GrabitNavRegistry` refuses a record dated more than 60 seconds ahead of its block (`FutureRecord`)
  and records each NAV record's predecessor (`previousEffectiveAt`); the desks settle only on the
  first record at or after expiry (`RecordNotFirst`). Do not weaken either. A record is dated by Base
  mainnet's clock, so while Base Sepolia's clock is more than a minute behind it the registry refuses
  records (the relayer answers 400 `future_record`) until it has caught up.
- `GrabitLendingMarket` pays lenders interest on `min(borrowed, supplied)`, so the index cannot be
  inflated through a dust supply.
- `onchain/test/SecurityReview.test.ts` has one group per finding; `Invariants.test.ts` and the hooks'
  sequence in `ClosedMarketPools.test.ts` are seeded property tests (`INVARIANT_SCALE` for longer
  runs); `Permissions.test.ts` pins every function that changes each contract's state. A new
  privileged function, or any new state-changing function on a contract said to have no key, fails it
  until `lib/stocks/permissions.ts` (the Who can do what page) says what it does.
- Slither: 9 High findings, all triaged false positives (`docs/STATIC_ANALYSIS.md`); prefer
  restructuring code over adding a triage entry.
- `GrabitRwaLiquidityHook` is 22,665 bytes of the 24,576 allowed; measure it after any change
  (the artifact's `deployedBytecode`), and keep the swap path free of new external calls.
- Memory of the Hardhat suite. Hardhat keeps what a process executed (every call's trace) until it
  ends, so memory adds up across test files, and a test that puts hundreds of computations in one
  `eth_call` takes gigabytes by itself (the desks' 1,620-price grids ask 20 prices a call; 180 a
  call took 4.6 GB for the put desk alone). `npm test` in `onchain/` therefore runs one test file
  a process (`scripts/test-each.mjs`; CI runs it): measured on 29 Nov 2026 it peaks at 3.8 GB,
  against 7.4 GB for `npx hardhat test` (`npm run test:one-process`), which still works on a
  machine with the memory. The largest files are the session guard's (3.7 GB) and the v4 hook's
  (3.3 GB). Keep new tests' calls small, and every test file able to run alone
  (`import "./_deployment"` where the app's modules read pins).

## Security rules that must stay

Public requests must not gain operator access from `oai-authenticated-user-email` unless the
deployment explicitly trusts an authenticating edge (`IDENTITY_HEADER_TRUSTED`). Public GET
requests must not write to the engine database. Never print or commit secrets. See `SECURITY.md`.
