# Basegate on Base: design plan

Status: **live on Base Sepolia** (30 Nov 2026). Phase 1 (Base Sepolia rail) and phase 2 (Base price source and constituents) are built and both deployments are one rehearsed command each (§9). The Base Sepolia stack was deployed on Mon 30 Nov 2026 in the US session (14 contracts from commit `d2644a8`, `onchain/deployments/base-sepolia.json`; every source an exact match on Sourcify), with the app, the relayer and the keeper running against it: the publisher's first record is dated 09:35:05 UTC that day. The Base mainnet read-only set is **not deployed** (it waits for the owner: the deployer `0xc01C41D87EC94AC2Ee4413552a13A171a151A3A4` needs about 0.001 ETH on Base).
Quest: Base Builder Quest, Stocks Maxxing Season. Track: **Programmable Stock Markets**.
Deadline: **12 Dec 2026 23:59 UTC** (quest FAQ: the form "by 11:59 PM UTC on December 12, 2026"; press that said 5 Dec is superseded by the official page). Internal target: **submit Thu 10 Dec**.
Judging: Base's official X rules post (https://x.com/base/status/2118282398022479974, reported by search results and CryptoBriefing, 6 Nov 2026; X does not serve it to plain readers) weights **50% traction** (real usage, verified on chain), **25% product**, **25% build in public**; the web rules (https://www.base.org/stocksmaxxing/rules §7) say criteria are "weighted equally unless the Quest Page sets different weights", and the quest page sets none. Rules §13 disqualify "manipulating engagement or traction metrics": team wallets are counted apart (`lib/stocks/team-wallets.ts`) and any demo activity by the team is labelled team activity and excluded from usage. Submission (§5): a public X post with the demo video tagging @buildonbase, and the form.

## 1. What we verified on 28 Nov 2026

All of this was read live. Raw responses are in `fixtures/base-tokenized-stocks/`.

| Fact | Evidence |
| --- | --- |
| Base has **Coinbase Tokenized Stocks**: B20 tokens issued by Coinbase Onchain SPV Ltd (ADGM). Symbols end in `c` (`AAPLc`, `NVDAc`). | `GET https://api.coinbase.com/v1/tokenized-stocks?page_size=500` returned 435 tokens, 138 with non-zero supply (`list.json`). The API is public and needs no key. |
| **14 tokens have a Chainlink NAV feed** on Base mainnet: NVDA, GOOGL, SPCX, MSTR, ANT, AMZN, META, TSLA, AAPL, CRCL, SNDK, INTC, MSFT and COIN. | `GET /v1/tokenized-stocks/nav-feeds` (`nav-feeds.json`). The COIN feed's token is not in the list. |
| The feeds answer on Base mainnet (chain 8453), with `description` "Coinbase AAPL" and so on and 8 decimals. Last updates were Fri 27 Nov between 15:17 and 19:27 UTC. | `latestRoundData()` over `https://mainnet.base.org` (`chainlink-feeds-read.json`). |
| **All seven US-tech names in MAG7 except ORCL and PLTR have a feed**: AAPL, MSFT, NVDA, AMZN, META, TSLA, GOOGL. ORCLc and PLTRc exist but have no feed. | `nav-feeds.json` and `list.json`. |
| There is **real DEX liquidity**: NVDAc/USDC about $1.95M on Aerodrome Slipstream ($32M 24h volume); AAPLc/USDC about $476k; TSLAc/USDC about $495k. Uniswap v3 and v4 pools also exist. | DexScreener `token-pairs/v1/base/<token>` (`dex-*.json`). |
| A `multiplier` (corporate actions and reinvested dividends) applies; for example AAPLc is 1.0005 and SNDKc is 8. The docs say the NAV feed is a total-return reference value. | `list.json`; docs.base.org tokenized-stocks overview. |
| The feeds update on a **0.5% deviation or a 24h heartbeat, during market hours only**. Off-hours they hold the last value. The docs say "never settle or liquidate against a frozen feed". | docs.base.org integrate-defi/list-tokenized-stocks |
| **No Base Sepolia tokens or feeds are documented.** The API lists chain 8453 only. | `chains.json` |
| The tokens are for "persons in eligible jurisdictions outside of the U.S." The quest FAQ says "projects that enable trading for US users are not eligible". | docs and quest FAQ |

Also verified on 28 Nov 2026 (phase 2, fixtures in the same folder):

| Fact | Evidence |
| --- | --- |
| The deepest c-token/USDC pool of each of the seven is an Aerodrome Slipstream (`aero`) pool with USDC as token0, tick spacing 10, all from factory `0x9cb2…7a76`, whose `getPool(token0, token1, 10)` returns each pool. USDC has 6 decimals, every c-token 8. | DexScreener for all seven; `pools-onchain-read.json` |
| B20 tokens answer `eth_getCode` with `0xef` and standard ERC-20 `balanceOf`/`decimals`/`symbol` calls. Hardhat's EVM cannot execute them on a fork. | `b20-balance-and-feed-batch.json`; a Hardhat fork of Base mainnet |
| (29 Nov 2026) B20 `balanceOf`, `transfer` and allowances are raw units; `multiplier()` is an ERC-8056 display scale (`balanceOfUI = balanceOf × multiplier / 1e18`), stored at offset 1 of the ERC-7201 namespace `base.b20.asset`. Each MAG7 token's three transfer policy scopes hold policy 5, a blocklist in the Policy Registry precompile `0x8453…0002`, and no feature is paused. | base/base-std `IB20.sol`, `IB20Asset.sol`, `IERC8056.sol`, `docs/b20/concepts/multipliers.md`, `test/lib/mocks/MockB20Storage.sol` (commit `b97145b`); read and simulated live, `vault-simulation.json` |
| (29 Nov 2026) `eth_simulateV1` on `https://mainnet.base.org` accepts `stateOverrides` with `stateDiff` on USDC, on a B20 token and on the Policy Registry precompile, contract creation calls, several `blockStateCalls` and about 100 calls in one request. | `vault-simulation.json` (the requests and the node's answers) |
| The Coinbase API paginates with `page_size` (≤ 500) and `page_token`; responses carry `next_page_token` until the last page. No token carries a `paused_features` field today. | `list-page-size-2*.json` |
| `https://mainnet.base.org` limits calls to 25 a second, counted per call inside a batch, answering error -32007. | seen live; `fixtures/base-tokenized-stocks/README.md` |
| That limit is per caller address, and a Cloudflare Worker shares its egress addresses: on 29 Nov 2026 the deployed app Worker's reads of `mainnet.base.org` were refused (HTTP 429, -32007) nearly every time, as were `base-rpc.publicnode.com`, `base.gateway.tenderly.co` and `base.meowrpc.com`, which all answer an ordinary host. `base.rpc.blxrbdn.com`, `base-pokt.nodies.app` and `base.api.pocket.network` answered a Worker every time, with the same block hash, feed round and pool price as Base's own RPC at one block. Base Sepolia's public RPC answers a Worker. | `rpc-cloudflare-egress.json`, `rpc-refusals.json`; the Worker's log |
| NYSE full-day holidays 2026–27 (Thanksgiving 26 Nov, Christmas 25 Dec 2026, …) and early closes. | nyse.com, `nyse-holidays.json` |
| (29 Nov 2026) NYSE has published **2028**: nine full-day holidays (no New Year's Day: 1 Jan 2028 is a Saturday) and early closes on 3 Jul and 24 Nov 2028. | https://www.nyse.com/markets/hours-calendars, `nyse-holidays.json` |
| (29 Nov 2026) **When the feeds really update.** Every round of the seven MAG7 feeds from 16 to 27 Nov 2026, read on Base at block 63899075: they update from **Sunday 20:00 to Friday 20:00 New York, overnight included**, and from 20:00 on the evening of a holiday (all seven within a minute of 20:00 on Sun 22 Nov and on Thanksgiving, 26 Nov); nothing on a Saturday, on a Sunday before 20:00 or on Thanksgiving before 20:00. On the **early close of Fri 27 Nov** they updated after NYSE's 13:00 close (13:01, 13:02, 13:35, 13:41, last 14:27 New York) and not again, where Fri 20 and Wed 25 Nov had 11 and 10 updates between 17:00 and 20:00. | `feed-rounds-history.json` (`scripts/feed-rounds-record.mjs`) |

**Decision (price):** a token's price is its feed's answer as it stands. The feed is a total-return reference value that already includes the multiplier ("Token Price = Underlying Equity Market Price × Multiplier"), so the multiplier is never applied again; it is pinned, checked against the API each cycle, and recorded in each holding. The data cannot settle it: feeds and pools differ by more (AAPLc 358.33 feed vs 358.81 pool, +0.13%) than a second application of AAPLc's 1.0005 would add, so this rests on the docs.

**Decision (time):** a record's time is the Base block the feeds were read at, not the feeds' `updatedAt`. Feeds update only on a 0.5% move or a 24-hour heartbeat, so the oldest `updatedAt` is routinely hours old and would put almost every record past the fund's one-hour limit. Each holding carries `feedUpdatedAt`; the publisher refuses a record if any is more than 24 h 15 min old and the browser verifier checks the same against the record's time. Records are taken only in the US session (Mon–Fri 04:00–20:00 New York, except NYSE holidays), so the one-hour limit closes cash orders off-session.

Verified on 28 Nov 2026 (wallets and Builder Codes; read with a browser fetch, since docs.base.org answers plain `curl` with a Vercel security checkpoint):

| Fact | Evidence |
| --- | --- |
| The Base Account SDK documentation has moved to the Coinbase Developer Platform; the package is still `@base-org/account`. | docs.base.org/base-account/quickstart/web: "The package is still `@base-org/account`", recommended "until the next-generation Coinbase Wallet SDK is ready". |
| The SDK is created with `createBaseAccountSDK({ appName, appLogoUrl, appChainIds, preference, … })` and `getProvider()` "Returns an EIP-1193 compliant Ethereum provider". No app id or key is listed; the options object is the only input. `preference.attribution.dataSuffix` is "appended to the initCode and executeBatch calldata" (the SDK's own type docs). | docs.cdp.coinbase.com/coinbase-wallet/reference/core/createBaseAccount.md; `node_modules/@base-org/account/dist/core/provider/interface.d.ts` |
| Version used: `@base-org/account` **2.6.0**, published 29 Oct 2026 (`npm view @base-org/account time`), pinned exactly. | `package.json` |
| Builder Codes: "Get your Builder Code by registering a project on Base Dashboard", under Settings → Project Settings → Builder Code; a code looks like `bc_b7k3p9da`, and the dashboard can show the "Encoded String", the full ERC-8021 suffix. "The Base App will auto-append your Builder Code to transactions its users make in your app"; other wallets need the app to add it. | docs.base.org/apps/builder-codes/app-developers.md |
| The suffix "is appended to the end of transaction calldata"; for ERC-5792 wallets the `dataSuffix` capability's value "is appended to the end of the calldata for each call in the batch". | docs.base.org/apps/builder-codes/builder-codes.md; docs.cdp.coinbase.com/coinbase-wallet/reference/core/capabilities/dataSuffix.md |
| ERC-8021 schema 0 layout, read backwards from the end: `codes ∥ codesLength (1 byte) ∥ schemaId 0x00 ∥ ercMarker`, the marker being `0x80218021802180218021802180218021`; test vector `0xdddddddd62617365617070070080218021802180218021802180218021` ("baseapp"). ox's `Attribution.toDataSuffix({ codes })` encodes the same (checked in `tests/builder-code.test.mjs`). | eip.tools/eip/8021; `node_modules/ox/erc8021/Attribution.ts` |
| Discrepancy: the example suffix on Base's wallet-developer page, `0x07626173656170700080218021…`, puts the length before the code, which does not parse as ERC-8021 schema 0; the app refuses such a value. | docs.base.org/apps/builder-codes/builder-codes.md |

Verified on 28 Nov 2026 (deployment tooling, §9):

| Fact | Evidence |
| --- | --- |
| Uniswap's v4 PoolManager on Base Sepolia is `0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408`. Its runtime code matches v4-core 1.0.2's PoolManager (the build the hooks compile against) apart from its immutable, so `npm run deploy:sepolia` uses it instead of deploying one; it checks the code again at run time and refuses without it. | docs.uniswap.org/contracts/v4/deployments, section "Base Sepolia: 84532"; `eth_getCode` over sepolia.base.org compared by `isPoolManagerCode` (`onchain/scripts/_v4.ts`) |
| Multicall3 (`0xcA11…CA11`), Arachnid's CREATE2 proxy (`0x4e59…956c`) and the OP-stack GasPriceOracle (`0x4200…000F`) have code on Base Sepolia. | `eth_getCode` over sepolia.base.org |
| Chainlink ETH / USD on Base is `0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70` (8 decimals). Its `description()` answered inconsistently: a plain `eth_call` over mainnet.base.org reverted every time (latest block and block 63287574; the aggregator reports `typeAndVersion` "DualAggregator 1.0.0"), while viem's `readContract` through the same RPC and Hardhat's fork answered "ETH / USD". The mainnet deploy insists on "ETH / USD" when it answers and otherwise checks decimals, the aggregator type and a fresh, plausible answer. | docs.chain.link price feed addresses (Base); `eth_call` over mainnet.base.org; `npm run rehearse:mainnet` |
| Base Sepolia's fee was 0.006–0.007 gwei and Base's about 0.006 gwei; ETH/USD $1,646.86. | `eth_gasPrice`, `estimateFeesPerGas`, the ETH/USD feed |

Verified on 28 Nov 2026 (Coinbase's on-chain pause flag; fixtures `oracle-registry-*.json`):

| Fact | Evidence |
| --- | --- |
| The NAV feeds read "the Onchain Registry" at `0x3f3E8cf41cdd3b1D118c16471aB0113DfDDd5CaD`: "The feed reads the multiplier and a pause flag from Coinbase's onchain oracle registry"; "Paused (`paused = true`): the feed stops publishing and holds the last known good value". The page names no function. | docs.base.org/build-on-base/integrate-defi/list-tokenized-stocks |
| The contract is Coinbase's `OracleRegistry`, source verified on Sourcify (exact match of creation and runtime code, solc 0.8.30, verified 16 Aug 2026; deployed in tx `0x26a6…6044` at block 48458435). Interface `IOracleRegistry`: `getOracleParams(address token) view returns (uint256 multiplier, bool paused)` (`0xd4197e82`), `setOraclePaused(address token, bool paused)` (`PAUSER_ROLE`), event `OraclePausedSet(address indexed token, bool paused)`; OpenZeppelin `AccessControl`. `multiplier` is the token's own `multiplier()` (WAD); `paused` is an operator flag "to suspend feed publication while a corporate action (stock split, dividend) is in flight". `_paused` is storage slot 1. | `sourcify.dev/server/v2/contract/8453/0x3f3E…5CaD` (`oracle-registry-source.json`, ABI, sources and storage layout); `eth_getCode` at block 63485803 hashes to the same runtime code; the bytecode's selectors match (4byte: `getOracleParams(address)`, `setOraclePaused(address,bool)`, `multiplier()`, `PAUSER_ROLE()`) |
| Read live on Base mainnet at block 63485803 (28 Nov 2026 17:38 UTC): all seven MAG7 tokens `paused = false`; each multiplier equals the token's own `multiplier()` at the same block (AAPLc 1000500389301980219, NVDAc 1000537939576369481, METAc 1000313792289598084, GOOGLc 1000377118676784179, MSFTc/AMZNc/TSLAc 1e18), and within 1e-15 of the API's decimal multiplier pinned in `lib/stocks/constituents.ts`. `getOracleParams(USDC)` and `getOracleParams(address(0))` revert. | `eth_call` over mainnet.base.org (`oracle-registry-read.json`) |
| base/base-std (commit `b97145b`, 26 Oct 2026) has no registry; it defines the token-level pause (`IB20.pausedFeatures()`, `isPaused(PausableFeature)` with TRANSFER, MINT, BURN, SEIZE), a different flag from the feed's oracle pause. | github.com/base/base-std `src/interfaces/IB20.sol` |

**Decision (early closes, 29 Nov 2026):** on NYSE's early-close days the session ends at **17:00 New York** in both calendars (`lib/stocks/market-session.ts`, `GrabitSessionGuard` state `EarlyClose`). The feeds' rounds rule out 13:00 (four of the seven updated after it) and are consistent with 17:00, when NYSE's late trading sessions end; they cannot prove the exact minute, since a feed only writes on a 0.5% move, so the choice is the latest time a venue trades that day: the guard never says open after the venues have shut, and a consumer's own staleness limit covers the rest.

**Decision (overnight hours, 29 Nov 2026):** the same rounds show the feeds are live Sunday 20:00 to Friday 20:00 New York, which is also the schedule Chainlink publishes for its 24/5 US equities data (docs.chain.link/data-streams/market-hours: weekly open "20:00 Sun", weekly close "20:00 Fri", no daily breaks, NYSE holiday calendar). The guard now carries both as an immutable `SessionMode`: `Extended` (04:00–20:00, unchanged, what the publisher gate, the fund, the Sepolia stack and the v4 hooks use) and `FeedHours` (from 20:00 the evening before each trading day to its close; a full-day holiday closed from 20:00 the evening before to 20:00 on the holiday; early closes at 17:00), for integrators whose rule is "never use a frozen feed" rather than "follow New York". All 1,941 recorded rounds fall inside `FeedHours` with no exception and no tolerance (nearest to an edge: 20 s after a 20:00 open, 36 min before a close); 254 fall outside `Extended`, all between 20:00 and 04:00. One point rests on a single observation: that the feeds resume at 20:00 on the evening of a holiday (Thanksgiving 2026); Chainlink's page says "NYSE holiday calendar" without the hour. Nothing changed in when Basegate itself records, takes orders or liquidates.

**Decision (pause):** `GrabitFeedNav` takes the registry and the seven tokens (immutable) and reports `ConstituentPaused` / reverts while any is paused, or `RegistryCallFailed` if the registry cannot answer; the publisher reads the same flag at the feeds' block beside the API's `paused_features`, and either stops the record. Index feeds created by the factory do not read it (their allowlist names feeds, not tokens). On a Hardhat fork the B20 tokens cannot run, so `npm run fork:oracle-registry` replaces each with a stand-in answering the live `multiplier()` and leaves the registry's code and storage as on Base (`oracle-registry-fork-run.json`: answers identical to Base; NVDAc paused in storage slot 1 → `ConstituentPaused(2, NVDAc)` and the app's gate blocks).

⚠️VERIFY before relying on it:
- Whether there are rate limits on the Coinbase API (none was met; the publisher now asks it for about 1.9 KB a cycle and the 1 MB list twice an hour).
- That Base Account's `eth_sendTransaction` returns the transaction hash on Base Sepolia (assumed by `sendWalletTransaction`; not tried with a real account, since no transaction is sent from here).

## 2. Product on Base, in one paragraph

**MAG7 becomes a Magnificent-7 basket of Coinbase tokenized stocks** (AAPLc, MSFTc, NVDAc, AMZNc, METAc, TSLAc, GOOGLc). Its NAV is computed from Coinbase's own Chainlink NAV feeds.

On **Base mainnet** a small, owner-less contract computes the basket NAV on-chain from those feeds, and anyone can call it. No money and no securities are involved; it is read-only.

On **Base Sepolia** the existing product runs with demo dollars, relayed from that mainnet NAV: invest and redeem at NAV, lending against MAG7, and the Uniswap v4 pool held at the NAV.

A simulation on the live Base node (`eth_simulateV1`, nothing sent) shows the in-kind vault creating and redeeming the real AAPLc/NVDAc/… bought on Aerodrome; the vault is not deployed (§3 item 6).

The browser still verifies every number. It now reads the NAV and the feeds straight from Base.

## 3. What is new in the quest period (for the submission form, Rules §6(2))

1. **On-chain basket NAV from Coinbase Chainlink feeds** (`GrabitFeedNav`, new contract, Base mainnet). Each constituent's units × feed answer gives the NAV, on-chain, with per-feed staleness and pause checks. It is Chainlink `AggregatorV3Interface`-compatible, so any Base protocol can read a basket price.
   Status: built and tested on a Base fork (block 63287574, 28 Nov 2026 06:38 UTC): `latestRoundData()` answered 10000000005 ($100.00000005), identical to the app's arithmetic over the same feed reads and units, at about 195,000 gas (`npm run fork:feed-nav` in `onchain/`, `fixtures/base-tokenized-stocks/feed-nav-fork-run.json`). The staleness, decimals and description checks are on chain; a pause is not, since the feeds carry none and `paused_features` comes from the Coinbase API, which stays an off-chain gate. Not deployed: Base mainnet needs the user's approval.
2. **Market-session-aware rules.** The feeds freeze off-hours. Built in the publisher (phase 2): records only in the US session with every feed inside its heartbeat, so cash orders close an hour after the session ends; the UI says so. See the decisions in §1. Cash invest/redeem, lending borrows and liquidations close when any feed is frozen. **In-kind create/redeem stays open 24/7**, because it needs no price. That is the "programmable" angle: the basket is always redeemable for the stocks themselves.
3. **Aerodrome vs NAV gauge.** The live gap between each c-token's Aerodrome/Uniswap price and its NAV feed, and the basket's DEX-implied price against its NAV. This replaces the previous network's Uniswap V3 comparison.
   Status: built (`lib/stocks/dex-nav-gauge.ts`, `GET /api/v1/mag7/dex-gauge`, the MAG7 page and Transparency, `dexVsNav` in the MCP holdings tool). It reuses the pinned Slipstream pools and `comparePrices`; outside the session the gaps are shown as "NAV feed frozen since <time> (US market closed)". Tested with the recorded slot0 and feed answers (`tests/dex-nav-gauge.test.mjs`).
4. **Coinbase Tokenized Stocks API integration.** Token list, multipliers, `paused_features` and the NAV-feed mapping are pinned and re-checked. A changed multiplier, a pause, a missing token or a re-mapped feed stops the record, and so does an unreachable API (`COINBASE_API_FAIL_CLOSED` in `lib/stocks/coinbase-api.ts`). Since 29 Nov 2026 the publisher reads the NAV-feed mapping (1.9 KB) every cycle and the token list (1.04 MB, 435 tokens; about 60 KB gzipped) at most every 30 minutes, keeping the seven pinned rows in D1 between reads (`publisherListingGate`); every cycle also reads each token's pause flag and multiplier from Coinbase's OracleRegistry on Base and compares the multiplier with the pin, so a corporate action stops the next record without the list. The API has nothing smaller that carries the gate's fields and no conditional requests (`fixtures/base-tokenized-stocks/api-load-probe.json`): `/metadata/{ticker}` has no multiplier, decimals or pause, `/total-supply/{address}` is a bare number, the list ignores filters, and there is no ETag.
5. **Base port.** Base Sepolia deployment, Basescan verification, a generic EIP-1193 wallet plus Coinbase Wallet / Base Account, a US geoblock, and Builder Codes attribution.
   Builder Codes: built (`lib/builder-code.ts`). `BASE_BUILDER_CODE` (empty by default) adds the ERC-8021 suffix to every wallet transaction and to `prepare_mag7_order`'s transactions; Base Account gets it through the SDK's `attribution.dataSuffix`. `GrabitBasketFund.invest` with the suffix fills identically on Hardhat (`onchain/test/BuilderCodeSuffix.test.ts`).
   US geoblock: built (`lib/geoblock.ts`): 451 on every transacting path from the US and its territories, a notice in place of transacting controls, and a one-time attestation before a wallet's first transaction.
   Wallets: built. EIP-6963 discovery of injected wallets plus Base Account (`@base-org/account` 2.6.0, lazy-loaded), behind one provider abstraction (`lib/wallet/providers.ts`).
6. **In-kind vault run with the real c-tokens on Base**, by simulation on the live node. A Hardhat fork cannot do it: B20 tokens are native precompiles its EVM cannot execute. The public Base node's `eth_simulateV1` can, so `npm run simulate:vault` (root; `scripts/vault-simulate.mjs`, `lib/vault/simulate.ts`) runs the whole path at one pinned block, sending nothing: a simulated account given USDC by a balance-slot override deploys `GrabitBasketVault` by its constructor (units from the app's $100 fixing), buys the seven c-tokens on their pinned Aerodrome pools through the real router with the one-click buy's calls, creates shares in kind, and two accounts redeem them.
   Status: done and recorded 29 Nov 2026 (`fixtures/base-tokenized-stocks/vault-simulation.json`; the block, amounts and gas are in the README's "Real tokens" section, written by the script). Every token came back except the vault's 4-base-unit rounding allowance. Two further simulations: a multiplier change between creation and redemption moves nothing the vault counts (B20 balances are raw units; the multiplier is an ERC-8056 display scale), and with the vault on the tokens' transfer blocklist (policy 5 in Base's Policy Registry) `redeem` reverts, so the issuer's policy can freeze such a vault. The vault is **not deployed** and no deployment is proposed. `npm run fork:vault` in `onchain/` now prints the recorded run.
7. **Covered call desk on MAG7** (`GrabitCallDesk`, new contract, Base Sepolia; track idea "Covered call and put desks"). Weekly epochs: holders deposit MAG7, the desk sells one-week calls struck 2% above the starting NAV for dUSD at a Black–Scholes price computed on chain (`GrabitBlackScholes`, fixed 30% volatility and 4% rate, no administrator), and settles them in MAG7 against the first NAV record at or after expiry, so a weekend or holiday expiry settles on the next session's first record, never on the frozen feed.
   Status: built and tested (`onchain/test/GrabitCallDesk.test.ts`: the on-chain premium is within 1 micro of the app's function over 1,620 inputs; lifecycle, weekend expiry, stale NAV, void and rounding invariants). The Calls tab of Options (`/options`; `/calls` redirects), `GET /api/v1/mag7/calls` and the MCP tool `get_mag7_calls` say "Not deployed on Base Sepolia yet" until `npm run deploy:sepolia` runs with the user's approval.
   **Cash-secured put desk** (`GrabitPutDesk`, new contract, Base Sepolia; the "and put" half of the track idea). The same weekly epochs and settlement, the other way round: writers deposit dUSD as collateral, the desk sells one-week puts struck 2% below the starting NAV on at most collateral / strike MAG7 shares, so it is never under-collateralised, priced on chain by `GrabitBlackScholes.putPrice` (the direct formula, not put–call parity), and each put pays dUSD worth max(strike − NAV, 0) on the first record at or after expiry. Status: built and tested (`onchain/test/GrabitPutDesk.test.ts`, 25 tests: the on-chain put premium is within 0.9984 micros of the app's function over 1,620 inputs and satisfies put–call parity with the on-chain call within 0.9964; lifecycle, out of / at / in the money, deep in the money capped by the collateral, weekend expiry on Monday's record, stale NAV, void, rolling and 24 random epochs of invariants). It is in the one-command `deploy:sepolia` stack (pins `putDesk`, `blocks.putDesk`), and `npm run rehearse` runs a put epoch through a fall in MAG7 settled on the first in-session record. The Puts tab (`/options/puts`), `GET /api/v1/mag7/puts` and `get_mag7_puts` say "Not deployed on Base Sepolia yet" until then.
8. **Weekend-aware NAV pools.** The Coinbase NAV feeds, and so MAG7's NAV record, stop outside the US session while the Uniswap v4 pools trade around the clock; a pool pinned to a frozen NAV lets traders who know the weekend's news trade against its providers (a Monday gap). Both v4 hooks (`GrabitRwaLiquidityHook`, `GrabitRangeLiquidityHook`) now take an optional `GrabitSessionGuard` at construction (immutable; address zero keeps the old rules) and, while it says the market is closed, keep trading on the last record for up to four days under a closed-market rule: a swap that moves the price away from that NAV pays 1% at the record rising evenly to 5% after 24 hours; a swap back toward it pays 0.30% and reverts `CrossedNav` if it would go past it; liquidity stays open; the first record after the open re-centres the v4 pool as before. Before, the pools simply stopped an hour after the close.
   Status: built and tested on Hardhat with time travel (`onchain/test/ClosedMarketPools.test.ts`: a Saturday, the next weekday NYSE holiday, after 20:00 and before 04:00 on a weekday, toward and away, the fee values, crossing, the four-day limit, re-centring at the open, and no guard on a Saturday), with the app's mirror (`lib/stocks/closed-market.ts`) checked against the fee each hook charged. The guard adds about 11,500 gas to a swap in session (158,453 against 146,994). The deploy scripts deploy a guard around `GrabitNavFeed` on Base Sepolia and pass it to both hooks; nothing is deployed. Pools shows the session and the rule (`app/product-ui/PoolSession.tsx`).

9. **Session guard, longer and usable by existing lending protocols** (29 Nov 2026). The guard's calendar now covers New York 2026–2028 (NYSE published 2028) and ends the session at 17:00 on NYSE's five early-close days, on the evidence of the feeds' own rounds (§1). Two per-integration adapters put it under lending protocols as they are: `GrabitMorphoOracle` (Morpho Blue's 1e36-scaled `IOracle.price()` with Morpho's own scale factor, from a guarded base feed and an optional quote feed) and `GrabitGuardedAggregator` (Chainlink's `latestAnswer()` shape, which Aave-style oracles read and the guard lacks). In strict mode both revert `MarketClosed(state, nextOpen)` while the US session is closed, so a market's borrows and liquidations wait for the next session; a constructor flag serves the last price instead.
   The guard itself comes in two session modes fixed at deployment (§1, "Decision (overnight hours)"): `Extended`, US trading hours, and `FeedHours`, the hours the feeds are live (Sunday 20:00 to Friday 20:00 New York), so a lending market behind it stops liquidating only when the feed stops, not every night. The mainnet read-only set deploys one guard of each around `GrabitFeedNav`.
   Status: built and tested (`onchain/test/GuardAdapters.test.ts`, 16 tests) and run around the real Coinbase NVDA feed on Base mainnet forks at three pinned blocks (`npm run fork:guard-adapters`, `fixtures/base-tokenized-stocks/guard-adapters-fork-run.json`): in session `price()` = 1.4722615619e36 for NVDA at $147.22615619, identical to the app's arithmetic; on the early-close evening and the weekend it reverts. Integrator guide: `docs/INTEGRATING_SESSION_GUARD.md`. Not deployed; the adapters are not in the mainnet deploy set.

10. **Weekend indicative value** (29 Nov 2026; `GrabitIndicativeNav`, new contract, optional on Base mainnet, and the same figure in the app). From Friday's close to Monday's open the NAV feeds hold one number while the Aerodrome pools trade. For a `GrabitFeedNav`'s basket the contract values the units at each constituent's pinned Slipstream pool as a 30-minute TWAP (`observe()` tick cumulatives, the price at the average tick, USDC counted as $1), in the AggregatorV3 shape with a description ending " indicative (DEX TWAP)", and `sessionAwareValue()` returns the official NAV in session and the indicative value outside it, saying which. It reports a reason code instead of a value when a pool's observations do not cover the window, when a pool's average is more than 100 ticks from its last trade, or when the value is more than 15% from the frozen NAV. **It is a reference for display and quoting bands, never a NAV: nothing in the fund, lending market, desks or pools reads it.**
   Status: built and tested (`onchain/test/GrabitIndicativeNav.test.ts`, 18 tests; `tests/indicative.test.mjs`, 9), and run over the seven real pools on Base mainnet forks (`npm run fork:indicative`, `fixtures/base-tokenized-stocks/indicative-fork-run.json`): at block 63438124 (Sat 28 Nov 2026 15:00 UTC) the contract answered $99.59826560 against a frozen NAV of $100.00000005, −0.40%, to the unit the app's own arithmetic over the same reads (the spot comparison of the existing gauge gave −0.37%); at the in-session block 63015124 `sessionAwareValue()` answered the official NAV. The DEX-vs-NAV gauge shows it while the session is closed, and `GET /api/v1/mag7/dex-gauge` carries it as `indicative`. Verified on chain: all seven pools answer `observe(uint32[])`, have a six-field `slot0()` and 5,401 observation slots; USDC is token0 in each. Not deployed; `npm run deploy:mainnet-readonly -- --with-indicative` adds it after a read-only pre-flight of the pools' observation rings.

## 4. What gets replaced

| Before (the previous network) | On Base | Where |
| --- | --- | --- |
| The previous price API (a DEX price API with HMAC auth) | Coinbase Chainlink NAV feeds (primary) plus the Coinbase Tokenized Stocks API (token list, multiplier, pauses) | `lib/stocks/prices.ts`, `basket.ts`, `cycle.ts` |
| The previous network's mainnet Uniswap V3 pools as the 2nd price | Aerodrome Slipstream / Uniswap pools on Base | `lib/stocks/pool-prices.ts` |
| Chainlink 24/5 feeds on OP Mainnet as the 3rd price | Dropped: the Base feeds are now the primary | `lib/stocks/chainlink-prices.ts` |
| The previous network's testnet settlement rail | Base Sepolia 84532 | `lib/chains.ts`, `relayer/src/chain.ts`, `onchain/hardhat.config.ts` |
| The previous wallet integration first, with its app deep link | Generic EIP-1193 plus Coinbase Wallet / Base Account | `app/product-ui/Wallet*.tsx`; the old wallet button and the deep-link module (deleted) |
| The previous network's explorer links | Basescan / Base Sepolia Basescan | all explorer URLs |
| The previous price API's DEX aggregator quotes | Dropped, or replaced by an Aerodrome quote | `lib/stocks/dex-quotes.ts`, `/api/v1/mag7/dex-quotes` |
| The previous tokenized-stock symbols (an `x` suffix) | c-token symbols (`AAPLc`) | basket config, public baskets, UI copy |
| The previous network's test gas-token faucet | Base Sepolia ETH faucet (same Worker-key pattern) | `lib/faucet.ts`, `/api/faucet` |

**Kept as-is:** the NAV registry, fund, lending, v4 hooks and arbitrage contracts (EVM, redeploy only), the browser verification, the evidence file, the tamper experiment, the MCP server, the public API and the Cloudflare Workers/D1 stack.

## 5. Scope

**Cut**, with the user's agreement:
- The five other funds: M7X, AIX, CRYX, CORX, RTLX.
- The income products: SPYC, QQQC, ELS1. Their constituents have no c-token feed on Base.
- The MAG3 second basket.
- The earlier testnet rail.
- The previous contest's docs (build-period, event, finale, judging, submission and handoff notes).

**Keep but do not extend:**
- Ask Basegate (the OpenAI model; optional).
- The range-liquidity hook.

**Never cut:**
- Browser verification of the NAV against Base.
- The mainnet NAV contract.
- Wallet invest/redeem on Base Sepolia.
- The in-kind run against the real tokens (a live-node simulation, `npm run simulate:vault`).
- The US geoblock.
- The demo video and the X post tagging @buildonbase.

## 6. Schedule (14 days)

| Days | Work |
| --- | --- |
| 28–29 Nov | This plan. Chain config to Base. A Base price module (feeds + Coinbase API) with fixtures and tests. Remove the previous price API code. |
| 30 Nov – 2 Dec | `GrabitFeedNav` contract with tests (staleness, pause, multiplier change). Market-session rules in the fund and lending. Base mainnet fork tests, including the in-kind vault with real c-tokens. |
| 3–4 Dec | Deploy day (§9): `npm run rehearse`, then `npm run deploy:sepolia` (the whole stack, verified on Basescan) and the three Workers, then `npm run deploy:mainnet-readonly` (`GrabitFeedNav`, `GrabitSessionGuard`, `GrabitIndexFactory`), all **with the user's approval**, on a weekday in the US session. Tooling ready 28 Nov. |
| 5–7 Dec | App port: wallet, copy, explorer links, the Aerodrome-vs-NAV gauge, the market-hours state, the US geoblock, Builder Codes. Workers cron re-pointed at Base. |
| 8–9 Dec | Hardening. Demo video, submission form draft, freeze. |
| 10 Dec | **Submit**: the X post with the video (@buildonbase) and the form. 11–12 Dec are buffer only (form due 12 Dec 23:59 UTC). |

Build in public: a dated post on X every day from 29 Nov to 10 Dec (`docs/submission/X_THREADS.md`), facts only, team activity labelled.

## 7. Decisions needed from the user

1. **Mainnet footprint.** The proposal is read-only `GrabitFeedNav` on Base mainnet (gas only, a few dollars). Everything that holds money or issues shares stays on Base Sepolia. The alternative, a mainnet fund over real c-tokens, issues a token over securities and is not recommended.
2. **The basket.** Mag-7 MAG7 (seven names with feeds), or add COIN / MSTR / CRCL as a second "crypto equities" basket.
3. **Cuts** in §5.
4. **Wallet.** Coinbase Wallet / Base Account as the first-class option, with injected wallets still supported.
5. **Hosting.** A new Cloudflare Worker name (for example `grabit-base`) on the same account, and new keys for the publisher, keeper and faucet. Never reuse the previous network's keys.

## 8. Risks

- **Frozen feeds over weekends and holidays.** Cash orders close then; the UI must say so plainly. In-kind redemption stays open.
- **No testnet c-tokens.** The Sepolia basket is demo-only and relays a mainnet NAV. The in-kind path with real tokens runs only as a simulation on the live Base node (`npm run simulate:vault`); no transaction with real c-tokens has been sent.
- **The issuer's controls reach any holder contract.** The c-tokens carry a transfer blocklist, a pause and a seizure role (base/base-std `IB20`). A vault holding them can be frozen by the issuer, and `redeem` pays every constituent or none (simulated: `fixtures/base-tokenized-stocks/vault-simulation.json`).
- **Legal and compliance (Rules §6).** No US users, no claim of shareholder rights, demo dollars only, no fund shares on mainnet.
- **Feed coverage.** If Coinbase pauses a feed or changes a multiplier, the NAV must stop rather than guess. This needs tests.
- **The server's RPC.** Base's public RPC refuses Cloudflare's shared addresses, so the Worker reads Base through an ordered list (`lib/rpc/`, AGENTS.md "Base RPC endpoints"): a private endpoint from the secret `BASE_MAINNET_RPC_URL` when the owner sets one, then Base's RPC, then three pinned public fallbacks run by third parties. A fallback could report a wrong price, so: the record names the endpoint that served the feeds (`feedSource`); when it was a fallback, `latestRoundData()` of the seven feeds is read again at the same block from a second, different endpoint and any difference stops the record; the pools must still agree within 1%; and the browser re-checks every record against Base on its own. The one-click server quote, whose minimums real funds follow, never uses a third-party fallback: without a private endpoint it answers 503 whenever Base's RPC refuses the Worker. Public endpoints change their limits without notice, so **the private endpoint is the fix and the fallbacks are the stopgap**. The relayer and keeper use one endpoint each and take the same optional secret for Base Sepolia (`BASE_SEPOLIA_RPC_URL`).

## 9. Deployment readiness (28 Nov 2026)

Both deployments are one command, rehearsed end to end; the runbook is `onchain/README.md`
("Deploy day") and `AGENTS.md` ("Deploying").

| | Base Sepolia stack | Base mainnet read-only set |
| --- | --- | --- |
| Command (`onchain/`) | `npm run deploy:sepolia` | `npm run deploy:mainnet-readonly` |
| Contracts | registry, dUSD, MAG7 fund, NAV feed, session guard (Extended), lending (activated, $1,000 supplied), call desk, put desk, MAG7/dUSD pool + arbitrage, v4 hook + router, range hook + arbitrage, all seeded at the NAV; Uniswap's PoolManager | `GrabitFeedNav` (MAG7, fresh fixing), two `GrabitSessionGuard`s (Extended and FeedHours), `GrabitIndexFactory` (13 feeds); optionally `GrabitIndicativeNav` |
| Transactions, gas (rehearsed 29 Nov 2026 with the two-mode guard) | 34, 32,704,586 | 4, 8,526,804; optional `--with-indicative`: 1 more, about 3.05 million |
| Cost at the fees of 29 Nov 2026 | about 0.00028 test ETH (with the L1 data fee's upper bound) | 0.00006 ETH ≈ $0.10 |
| Rehearsal | local chain (19 checks, journey through a put epoch settled after a fall in MAG7 and a weekend call-desk expiry) and the live script on a Base Sepolia fork | Base mainnet fork at block 63287574 (6 checks, the sixth the optional indicative contract) |
| Writes | `onchain/deployments/base-sepolia.json`, `lib/deployment-generated.ts`, `relayer/wrangler.keeper.jsonc`, Basescan files | `onchain/deployments/base-mainnet.json`, `lib/deployment-generated.ts`, Basescan files |

**Base Sepolia, 29 Nov 2026:** a first stage of the stack was sent (11 contracts, up to the MAG7/dUSD pool) before the session guard gained its 2028 calendar, early closes and modes, and while other contracts were still changing. It was superseded and is archived, unused, as `onchain/deployments/archive/base-sepolia-2026-11-30T09-32-49Z.json`.

**Base Sepolia, 30 Nov 2026 (the live stack):** a fresh full deploy from `main` (`d2644a8`) with `npm run deploy:sepolia -- --fresh`, 09:32 to 09:33 UTC in the US session: 14 contracts (the registry in block 65546525), the three pools seeded on a record the deploy published ($99.999993), lending unpaused and seeded. The app Worker was rebuilt with the generated pins, and its NAV cron recorded through the relayer from 09:35:05 UTC (MAG7 $99.681235, transaction `0x54de33f8b769ed00dfef4a5282b0697d87c774d5da0ca00f22d210cd79ec0980`); the keeper re-pegs the v4 pool after a new record (seen at 09:43 UTC, for the 09:40 record). Sources verified without a key on Sourcify (`npm run verify:sourcify`, all exact matches). A later redeploy uses the same flag, which archives this record and changes every address.

The user provides: fresh keys (administrator, relayer, keeper and faucet on Base Sepolia; a separate
mainnet deployer), test ETH and about $1 of ETH on Base, a Cloudflare account with two D1 databases,
`OPERATOR_TOKEN` and `RELAYER_API_TOKEN`, the Builder Code from the Base Dashboard, a private Base
mainnet RPC URL for the app Worker's secret `BASE_MAINNET_RPC_URL` (a CDP or Alchemy node, for
example; without it the publisher rests on public fallbacks, and the one-click server quote is
served only when two of them on different networks agree on every read, `AGENTS.md`), and optionally a private Base Sepolia RPC URL (`BASE_SEPOLIA_RPC_URL`,
for the app, the relayer and the keeper), an Etherscan v2 key (Basescan verification) and an OpenAI
key. `npm run deploy:check` at the root lists
every Worker setting still missing, by name.

After both deploys: `/status` on the app (the last record, each gate, the jobs' heartbeats, the relayer, the pins), and `npm run e2e:sepolia` with a throwaway test key (`AGENTS.md`, "End-to-end test with a real wallet"): the browser mode from a machine outside the United States, or `E2E_API_ONLY=1` from anywhere. The harness is proved on a local chain (`npm run e2e:local`, `onchain/rehearsal/e2e-local.json`). **Run on the live Base Sepolia deployment on 30 Nov 2026** (`onchain/rehearsal/e2e-sepolia-live.json`, the team's test wallet, counted as a team wallet): the API-only mode passed nine steps with 12 transactions and reported the put purchase blocked (no put epoch is live yet); the browser mode, from a US host, connected the wallet and stopped at the region block, so the pages' transacting flows still wait for a run from outside the United States.

Deploy on a weekday in the US session: the pools are seeded at a NAV record under 30 minutes old
(the relayer's, or `--publish-first-record` from the relayer key), and the feeds are refused after
24 h 15 min, which on Monday lasts until their first update after the open.

## 10. Open items (1 Dec 2026)

Everything still unverified or waiting, in one place. Nothing here blocks the testnet demo.

Waiting for the owner (order and commands in `docs/submission/CHECKLIST.md`):

- **Base mainnet read-only contracts are not deployed** (`GrabitFeedNav`, the two
  `GrabitSessionGuard`s, `GrabitIndexFactory`; optionally `GrabitIndicativeNav`). The deployer
  `0xc01C41D87EC94AC2Ee4413552a13A171a151A3A4` holds no ETH on Base. Until then: an index can be
  previewed and not created, and the on-chain basket NAV exists only in tests and fork runs.
- **No Builder Code** is registered or set (`BASE_BUILDER_CODE` is empty): no attribution suffix.
- **No private Base RPC** (`BASE_MAINNET_RPC_URL`): the Worker's Base reads run on public fallbacks.
- **The one-click buy has never been used with a real wallet and real USDC.** With the first order,
  check: the wallet shows the approval for exactly the order's total; a batching wallet sends the
  eight calls as one `wallet_sendCalls` on 8453 and a non-batching wallet walks approve then seven
  swaps; the c-tokens arrive and Portfolio shows them.
- **The deployed app has not been clicked from a browser outside the United States.** The pages'
  flows passed in a browser against the dev server and the deployed contracts
  (`onchain/rehearsal/e2e-sepolia-browser.json`); the deployed Worker shows a US host the region notice.
- **Gas sponsorship is off** (no CDP project, no `CDP_PAYMASTER_URL`), and the Farcaster mini app has
  no account association (the manifest says `noindex`).

Unverified, and marked ⚠️VERIFY where the code or `AGENTS.md` relies on it:

- **Batching and smart wallets.** No real Base Account has been used: `wallet_sendCalls` batches, the
  switch to Base mainnet for `createIndex`, the SDK's `dataSuffix`, and that Base Account's
  `eth_sendTransaction` returns the transaction hash on Base Sepolia are tested against mocked
  providers only. The end-to-end wallet signs one transaction at a time.
- **CDP paymaster** (four points in `AGENTS.md`, "Gas sponsorship"): domain allowlisting through a
  proxy, the EntryPoint version, the shape of a Base Account user operation's `callData`, and where
  the wallet calls the paymaster from. They need a live CDP project.
- **Farcaster**: which origins the web clients frame from (`MINIAPP_FRAME_ANCESTORS`), and the
  current location of the manifest tool.
- **Aerodrome's metaquoter signature** comes from another integrator, not from Aero's own
  documentation. It is checked by simulation, not by a document: for each of the seven pools the
  router paid exactly the quoted amount (`aero-quotes.json`), and on 1 Dec 2026 two networks returned
  identical quoter answers (`one-click-agreement.json`).
- **Coinbase Tokenized Stocks API rate limits** are not documented. None was met: the publisher has
  asked it for about 1.9 KB every five minutes and the 1 MB list twice an hour since 30 Nov 2026.
- **The feeds' behaviour on a full-day NYSE holiday in the middle of a week** rests on one recorded
  Thanksgiving (26 Nov 2026); the calendar's holidays are NYSE's published ones.

Known limits, stated on the site (Risks, `/limitations`) and in `docs/SECURITY_REVIEW.md`: the
contracts are not audited; the relayer key is trusted for the NAV record; the session calendar ends
with 2028; public RPC endpoints can change their limits without notice.

