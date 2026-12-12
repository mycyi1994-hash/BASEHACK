# Grabit on-chain tooling

Deploys, verifies and inspects the contracts in `../contracts`: the settlement stack on
**Base Sepolia** (chain 84532) and the read-only price contracts on **Base mainnet** (8453).
**The Base Sepolia stack is deployed since 30 Nov 2026** (`deployments/base-sepolia.json`: 14
contracts from commit `d2644a8`, every source an exact match on Sourcify,
`deployments/verification/base-sepolia/README.md`). The first stage sent on 29 Nov 2026, from older
contract sources, is archived in `deployments/archive/` and unused. Nothing is deployed on Base
mainnet. The app reads its pins from `../lib/deployment-generated.ts`, which the
deploy scripts regenerate from the records in `deployments/`; a contract with no record has a `null`
pin and the app shows "Not deployed on Base Sepolia yet" (or "on Base yet") in its place. Never edit
a pin by hand.

Requires Node.js `>=22.13.0`. Build output stays in this directory; the Solidity sources stay in
`contracts/`.

```bash
cd onchain
npm install
npm run build      # compile
npm test           # no network needed
npm run rehearse   # the whole deployment and a user's journey, locally and on forks (below)
```

## Commands

| Command | What it does | Network |
| --- | --- | --- |
| `npm run rehearse` | the three rehearsals below; writes `rehearsal/last-run.json` | local + forks (reads the public RPCs) |
| `npm run deploy:sepolia` | the whole Base Sepolia stack, resumable; `-- --fresh` archives the existing record and starts again | **Base Sepolia**, sends transactions |
| `npm run deploy:mainnet-readonly` | `GrabitFeedNav`, two `GrabitSessionGuard`s (Extended and FeedHours), `GrabitIndexFactory`; `-- --with-indicative` adds `GrabitIndicativeNav`; `-- --with-adapters` adds a `GrabitSessionGuard` around the Coinbase NVDA feed, `GrabitMorphoOracle`, `GrabitGuardedAggregator` and `SessionAwareConsumer` | **Base mainnet**, real gas |
| `npm run morpho:market` (`:fork` to rehearse) | The Morpho Blue market priced by `GrabitMorphoOracle`: NVDAc collateral, USDC loan, AdaptiveCurveIrm, 62.5% LLTV (both enabled by Morpho on Base, checked first). Permissionless, moves no funds; recorded as `morphoMarket` in `deployments/base-mainnet.json`. Fork run 11 Dec 2026: gas 197,505 | **Base mainnet**, real gas |
| `npm run pins` | regenerates `lib/deployment-generated.ts` from the records | none |
| `npm run verify:sepolia` / `verify:mainnet` | Basescan verification through hardhat-verify (`ETHERSCAN_API_KEY`) | Basescan API |
| `npm run verify:export` / `verify:export:mainnet` | the files for Basescan's manual "Standard JSON input" form | none |
| `npm run status` | the registry's roles and latest NAV on Base Sepolia | reads |
| `npm run deploy:check` (repository root) | every Worker's vars and secrets by name, and the pins | reads (`--remote`: wrangler) |

Flags go after `--`, for example `npm run deploy:sepolia -- --yes`.

## Keys (`onchain/.env`, from `.env.example`)

Every key is read from the environment only and never printed. Generate fresh keys locally; never
reuse one across networks or roles, never commit `.env`.

| Variable | Role | Needs |
| --- | --- | --- |
| `ADMIN_PRIVATE_KEY` | Base Sepolia deployer and administrator of every contract (pause, roles). Cold: used for the deploy and for administrator actions only. | test ETH (below) |
| `RELAYER_ADDRESS` | the registry's publisher. Its key is the relayer Worker's `RELAYER_PRIVATE_KEY`. Set `RELAYER_PRIVATE_KEY` here too only for `--publish-first-record`. | test ETH for its records |
| `KEEPER_ADDRESS`, `FAUCET_ADDRESS` | no role on any contract; recorded for the app's pins. Keys are the keeper's `KEEPER_PRIVATE_KEY` and the app's `FAUCET_PRIVATE_KEY`. | test ETH |
| `DEPLOYER_PRIVATE_KEY` | Base mainnet deployer of the read-only set; gets no role (the contracts have no owner). | about $1 of ETH on Base |
| `ETHERSCAN_API_KEY` | optional: Basescan verification (Etherscan v2, one key for both chains) | |
| `BASE_SEPOLIA_RPC_URL`, `BASE_MAINNET_RPC_URL` | optional: a private RPC instead of the public, rate-limited ones | |

A leaked relayer key can publish NAV and rebalance records. It cannot pause or reassign roles. In
production the administrator and publisher move to independent multisigs (`contracts/README.md`).

## Rehearsal (`npm run rehearse`)

Three parts, each asserted step by step, with the report in `rehearsal/last-run.json` (committed as
evidence; the records, pins and the fork run are next to it). Nothing is broadcast.

1. **`rehearse:sepolia`**: the stack and a user's journey on a local Hardhat chain that reports
   chain id 84532, with the real v4-core 1.0.2 PoolManager deployed from its artifact. The deploy runs
   through the same orchestration as the live one (`scripts/_stack.ts`) three times: interrupted after
   the v4 hook, resumed (finding a router transaction an earlier run sent but never recorded, by its
   hash), and again with nothing left. Every gas limit must leave 30% headroom. Then the journey, sent
   with the app's own transaction builders pointed at the generated pins, on the next two whole
   trading weeks after today (`scripts/_calendar.ts`): the relayer publishes an in-session record
   (through the relayer's own `planCall`), a wallet claims dUSD, invests, redeems part, adds v4
   liquidity (converted at the keeper's re-peg), swaps on both v4 pools, supplies collateral and
   borrows; deposits into the call desk; a writer deposits dUSD into the put desk, its epoch starts in
   the session and puts are bought; after Friday's close the call epoch starts and calls are bought;
   a week after the put epoch started MAG7 falls, a later record is submitted first and replaced by the
   first in-session record at or after expiry, the put epoch settles on it and buyer and writer claim
   what the app's `putPayoutFor` and collateral arithmetic say;
   on the Saturday after expiry both pools charge the closed-market fee away from the frozen NAV
   (equal to the app's `closedMarketFeePips`) and 0.30% back, and settlement refuses Friday's frozen
   record; Monday's 04:00 record settles it, and buyer and depositor claim what the app's `payoutFor`
   says. The app's readers then read the deployment back. It also prices the deploy at Base Sepolia's
   live fees (read-only).
2. **`rehearse:mainnet`**: the read-only set on a Base mainnet fork at block 63287574 (`FORK_BLOCK`),
   interrupted and resumed: `GrabitFeedNav` answers exactly the app's `basketNavMicros`, the guard
   says the fork's Saturday is closed and reverts the strict read, and the app's `createIndexCall`
   creates an index that `readIndexList`/`readIndex` recompute. Priced at Base's live fees and
   ETH/USD.
3. **`rehearse:fork`** (`scripts/dress-rehearsal.mjs`): the live `deploy:sepolia` script itself
   against a local `hardhat node --fork` of Base Sepolia, so Uniswap's real PoolManager, Multicall3,
   the CREATE2 proxy and the gas oracle are the chain's own; keys are Hardhat's public test accounts.
   It stops at the NAV step (exit 2) as it will on deploy day, the relayer's test account publishes a
   record, the second run resumes and finishes, a third sends nothing. Output goes to
   `rehearsal/sepolia-fork/` (`--output`), so nothing in the tree changes.

## Deploy day

Every deployment needs the user's approval (`AGENTS.md`). Expected costs, measured by the rehearsal
on 28 Nov 2026:

| Network | Transactions | Gas | At the fees of 28 Nov 2026 | Fund with |
| --- | --- | --- | --- | --- |
| Base Sepolia (`deploy:sepolia`) | 34 | 32,704,586 | about 0.00028 ETH (0.007 gwei + at most 0.000057 ETH L1 data) | administrator 0.01 test ETH; relayer, keeper 0.01 each; faucet 0.05 (0.0005 per new wallet) |
| Base mainnet (`deploy:mainnet-readonly`) | 4 | 8,526,804 | 0.00006 ETH ≈ $0.10 (ETH $1,655) | deployer 0.001 ETH (≈ $1.65) |
| … with `-- --with-indicative` (optional `GrabitIndicativeNav`) | 1 more | about 3.05 million | about 0.00002 ETH ≈ $0.04 | the same deployer |
| … with `-- --with-adapters` (optional reference integrations) | 4 more | about 2.78 million (fork, 11 Dec 2026) | about $0.03 at the fees of 11 Dec 2026 | the same deployer |

Re-measured by `npm run rehearse` on 29 Nov 2026 with the session guard's 2026–2028 calendar and two
modes (one guard costs about 1.25 million gas to deploy).

The pre-flight of each script re-estimates from the live fee and refuses to start without 1.5× the
estimate. What the user provides: the keys above; test ETH from a Base Sepolia faucet
(https://docs.base.org/base-chain/tools/network-faucets) and a little ETH on Base; a Cloudflare
account (`npx wrangler login`) with two D1 databases (the app's and the relayer's); two random tokens
(`OPERATOR_TOKEN`, `RELAYER_API_TOKEN`); the Base Builder Code from the Base Dashboard (Settings →
Project Settings → Builder Code); optionally an Etherscan v2 API key and an OpenAI key.

### Steps

1. **Rehearse.** On the commit to deploy (it must contain the default branch):
   `npm run rehearse` in `onchain/`, then the gates (`AGENTS.md`, "Checks"). Do it on a weekday: the
   pools are seeded at a NAV record, records are taken only in the US session (Mon–Fri 04:00–20:00
   New York), and the Coinbase feeds are refused after 24 h 15 min, so before Monday's first feed
   update (around the 09:30 New York open) a first record and the mainnet fixing both wait.
2. **Keys.** `cp .env.example .env`, fill in the keys and addresses, fund the wallets.
3. **Base Sepolia.** `npm run deploy:sepolia`. It checks chain 84532, the keys (all distinct), Uniswap's
   PoolManager `0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408` (docs.uniswap.org/contracts/v4/deployments,
   "Base Sepolia: 84532"; its code must match v4-core 1.0.2, or it refuses), Multicall3, the CREATE2
   proxy, the gas oracle and the balance, then asks you to type `deploy base-sepolia` (or `-- --yes`).
   It deploys the registry, dUSD, the fund, the feed, the session guard, the lending market (paused)
   the call desk and the put desk, then the MAG7/dUSD pool and arbitrage, and stops at the first step that needs a
   NAV record under 30 minutes old, exit code 2, unless one exists. Either:
   - **fastest, in the session:** rerun with `-- --publish-first-record` (`RELAYER_PRIVATE_KEY` in
     `.env`): one record from the relayer key, priced by the app's own code from the live Base feeds
     at the $100 inception fixing; the app's first cycle then fixes its own basket and publishes after
     it; or
   - point the relayer and the app at the new registry (step 4), wait for the first cron record, and
     rerun `npm run deploy:sepolia` (or `-- --wait-for-record=30` to poll).

   The rest seeds the three pools at the NAV ($4,000 + $3,000 + $1,800 of demo money from one claim of
   10,000 dUSD), unpauses the lending market and supplies $1,000 to it, reads every role and link back,
   writes `deployments/base-sepolia.json`, `../lib/deployment-generated.ts`, the keeper's addresses
   in `../relayer/wrangler.keeper.jsonc` and `deployments/verification/base-sepolia/`, verifies on
   Basescan when `ETHERSCAN_API_KEY` is set, and prints the Worker settings left to make.
4. **Workers** (`../relayer/README.md`, `AGENTS.md` "Deploying"). Relayer: `npm run db:create` and put
   the id in `wrangler.jsonc`, `npm run db:migrate`, the secrets `RELAYER_API_TOKEN`,
   `RELAYER_PRIVATE_KEY`, `NAV_REGISTRY_ADDRESS`, then `npm run deploy`. Keeper: the secret
   `KEEPER_PRIVATE_KEY`, then `npx wrangler deploy -c wrangler.keeper.jsonc`. App: commit the files
   step 3 wrote, build from a clean tree with `CLOUDFLARE_WORKER_NAME`, `CLOUDFLARE_D1_DATABASE_NAME`,
   `CLOUDFLARE_D1_DATABASE_ID` and `BASE_BUILDER_CODE`, set the secrets `NAV_REGISTRY_ADDRESS`,
   `SETTLEMENT_RELAYER_URL`, `SETTLEMENT_RELAYER_TOKEN`, `OPERATOR_TOKEN`, `FAUCET_PRIVATE_KEY`
   (and `OPENAI_API_KEY`), deploy.
5. **Check.** `npm run deploy:check -- --remote` at the root: every name set, every pin equal to the
   record. Then `npm run status`, and the pages (`AGENTS.md`).
   Open `/status` on the deployed app: the last record, each gate, each scheduled job's heartbeat,
   the relayer and every pin, each LIVE, STALE or UNAVAILABLE with the reason.
   Then the end-to-end test with a real test wallet, at the root, from the deployed commit:
   `E2E_PRIVATE_KEY=0x… E2E_SITE=https://<the app> npm run e2e:sepolia` drives the app in Chromium
   (connect, attestation, claim, invest, Portfolio, Transparency, redeem, collateral and a loan,
   liquidity, write and buy a put) and asserts each result on chain. Use a throwaway key holding a
   little test ETH. **Run it from a machine outside the United States**: the app refuses transacting
   there, and from a US host the run connects the wallet and then reports "blocked by region
   (expected from a US host)". From anywhere, `E2E_API_ONLY=1` sends the app's own calldata straight
   to Base Sepolia and makes the same assertions (the contracts and the app's call-building, not the
   pages). Run it in the US session: outside it the NAV is over an hour old and the fund's steps
   report "blocked". `npm run e2e:local` proves the harness on a local chain beforehand
   (`rehearsal/e2e-local.json`; the pages' own flows are first exercised on deploy day).
6. **Base mainnet (optional, real gas).** On a weekday while the feeds are fresh:
   `npm run deploy:mainnet-readonly`. It checks chain 8453, all 13 universe feeds (descriptions,
   8 decimals, age), fixes the MAG7 units with the app's `evaluateBasket` over the feeds at the latest
   block (recorded under `fixing`), reads Chainlink ETH/USD (`0x71041ddd…Bb70`, checked on chain), shows
   the cost in ETH and USD and asks you to type `deploy base mainnet` (or `-- --yes`). It writes
   `deployments/base-mainnet.json` and the pins (`BASE_MAINNET_DEPLOYMENT`); commit, rebuild and
   redeploy the app. The set has two session guards around `GrabitFeedNav`, one per mode: Extended
   (US trading hours, pinned as `sessionGuard`) and FeedHours (the feeds' live hours, Sunday 20:00 to
   Friday 20:00 New York, pinned as `sessionGuardFeedHours`).
   **Optional fifth contract:** `npm run deploy:mainnet-readonly -- --with-indicative` also deploys
   `GrabitIndicativeNav` (the weekend indicative value from the pinned Aerodrome pools' 30-minute
   TWAP; indicative, never a NAV), on the first run or added later to a finished set. Before anything
   is sent it reads each pool's observation ring: if one cannot answer for the window it prints the
   `increaseObservationCardinalityNext` call that pool would need and its cost, and stops. It never
   sends that call. It then shows its own cost and asks you to type `deploy indicative`. All seven
   pools had 5,401 observation slots on 28–29 Nov 2026 (1,801 are needed for one a second).

### Starting again (`--fresh`)

This is how the live stack was deployed on 30 Nov 2026. A first stage had been sent on 29 Nov 2026:
eleven contracts, up to the MAG7/dUSD pool, paused before the Uniswap v4 hooks for want of a NAV
record. Its session guard had the first calendar (2026–2027, no early closes, no session modes) and
other contracts changed after it, so that stage was superseded, never resumed, and is kept as
`deployments/archive/base-sepolia-2026-11-30T09-32-49Z.json`. To deploy the whole stack again from
the commit you are on (every address changes, and the current record is archived the same way):

```bash
npm run deploy:sepolia -- --fresh        # add --yes / --publish-first-record as before
```

`--fresh` moves the existing record to `deployments/archive/base-sepolia-<UTC timestamp>.json`
(kept in the repository, never deleted or overwritten; its contracts stay on chain, unused) and
starts a new record with every step still to do. The pins in `lib/deployment-generated.ts` stay
`null` until the new record is complete, exactly as before a first deploy, and the keeper's
addresses and the Basescan files are written from the new record at its end. The administrator and
relayer of the new stack are whatever `.env` holds; they need not be the old ones.

Without `--fresh` the script resumes the record on disk as it always has, with one new refusal: an
incomplete record whose contract sources are not today's (compared by the SHA-256 of `contracts/`
the record carries, or with `git diff` for a record from before that hash, such as the 29 Nov one)
stops with a message naming `--fresh`. `-- --resume-mixed` resumes it anyway. Commit the archive with
the new record.

### If something goes wrong

- **A run stops** (RPC error, revert, Ctrl-C): rerun the same command. Every transaction's hash is
  recorded when it is sent; a rerun skips what is done, looks up what was sent, and sends again only
  what never landed. A transaction that reverted is sent again on the rerun.
- **Paused at `seed.claim`:** the administrator claimed dUSD within the last 24 hours (one claim a
  day); rerun after the time it prints.
- **Rolling the app back:** the contracts are immutable, so a rollback points the app elsewhere:
  `git revert` the commit that changed `lib/deployment-generated.ts` (or move the record aside and
  `npm run pins`), rebuild and redeploy; for a Worker, `npx wrangler rollback --name <worker>`.
- **Redeploying part of the stack** (for example the range pool): remove its entries from
  `contracts` (`GrabitRangeLiquidityHook`, `GrabitRangeArbitrage`) and its steps (`range.*`) from
  the record, then rerun; it deploys and seeds only those, and the pins follow.
- **A whole new stack:** move `deployments/base-sepolia.json` to `deployments/archive/` and rerun
  (a new administrator key avoids the 24-hour claim wait). Old contracts stay on chain, unpinned.
- **Base mainnet:** the three contracts have no owner and hold nothing; a new fixing is a new
  deployment (move `deployments/base-mainnet.json` aside and rerun). Earlier ones stay harmless.

The single-step scripts below predate `deploy:sepolia` and are kept for repairs; `npm run deploy`
refuses to start over an existing record. `deploy:v4` deploys a PoolManager of its own, where
`deploy:sepolia` uses Uniswap's.

| Script | Deploys |
| --- | --- |
| `npm run deploy` | `GrabitNavRegistry` (a new record) |
| `npm run deploy:fund` | `GrabitDemoDollar` and `GrabitBasketFund`, with the fund as minter |
| `npm run deploy:feed` | `GrabitNavFeed` |
| `npm run deploy:pool` | `GrabitMag7Pool` and `GrabitNavArbitrage`, seeded |
| `npm run deploy:lending` / `activate:lending` | `GrabitLendingMarket` (paused) / unpause |
| `npm run deploy:call-desk` | `GrabitCallDesk` |
| `npm run deploy:v4` / `deploy:range` | the v4 hooks with a session guard |

## Fork scripts

These fork a chain into Hardhat's in-process network, need no key and broadcast nothing.

- `npm run fork:feed-nav` and `npm run fork:index-factory`: `GrabitFeedNav` and `GrabitIndexFactory`
  on a Base mainnet fork at a pinned block, against the app's arithmetic
  (`../fixtures/base-tokenized-stocks/*-fork-run.json`).
- `npm run fork:oracle-registry`: `GrabitFeedNav` with Coinbase's real OracleRegistry on a Base
  mainnet fork at block 63287574. The B20 tokens do not run on a Hardhat fork, so each MAG7 token is
  replaced by a stand-in answering `multiplier()` with the live token's value at that block
  (`scripts/_b20-stub.ts`); the registry's code and storage are Base's. It checks the registry answers
  as Base does, pauses NVDAc in the registry's storage and sees `ConstituentPaused` on chain and the
  app's gate block (`../fixtures/base-tokenized-stocks/oracle-registry-fork-run.json`).
  `npm run rehearse:mainnet` uses the same stand-ins.
- `npm run fork:guard-adapters`: `GrabitSessionGuard` around the real Coinbase NVDA feed with
  `GrabitMorphoOracle` and `GrabitGuardedAggregator`, at three pinned blocks (in session, after an
  early close, a weekend), against the app's calendar and arithmetic
  (`../fixtures/base-tokenized-stocks/guard-adapters-fork-run.json`).
- `npm run fork:indicative`: `GrabitIndicativeNav` over the seven real Aerodrome Slipstream pools at a
  weekend block and an in-session block, against the app's own TWAP arithmetic and its DEX-vs-NAV
  gauge (`../fixtures/base-tokenized-stocks/indicative-fork-run.json`). The contract calls no token,
  so it runs on the fork as it stands; only the app's pool reader needs a `decimals()` stand-in.
- `npm run fork:vault`: no longer a fork. Hardhat cannot run B20 tokens, so `GrabitBasketVault` is run
  against the real tokenized stocks by `npm run simulate:vault` at the repository root
  (`eth_simulateV1` on the public Base node, nothing sent). This command prints that recorded run
  (`../fixtures/base-tokenized-stocks/vault-simulation.json`) and whether it is of the vault as
  Hardhat builds it now (exit 2 if the bytecode has changed since).
- `npm run fork:lending`, `fork:v4`, `fork:range`, `fork:range-arbitrage`: against the contracts
  recorded in `deployments/base-sepolia.json`, so they need a deployment first.

## Date-robust tests

The tests that travel in time (`ClosedMarketPools`, the session guard's on-chain tests, the call
desk's weekend expiry) pick the next whole trading week and the next weekday NYSE holiday after the
chain's time (`scripts/_calendar.ts`) instead of fixed dates, and fail with `CalendarExpiredError`
once the 2026–2028 calendar has none left (about mid-December 2028; the calendar then needs a new
year in `lib/stocks/market-session.ts` and a new guard). A whole trading week has no holiday and no
NYSE early close, and a holiday's eve is a full trading day. `HARDHAT_INITIAL_DATE=2028-11-20T12:00:00Z
npx hardhat test` runs the suite as if on that date.

## Verify the sources

With `ETHERSCAN_API_KEY` the deploy scripts verify at their end (`npm run verify:sepolia` /
`verify:mainnet` again later). Without it, `npm run verify:export` writes, per contract, the exact solc
Standard JSON input and a `.txt` with the address, compiler version, optimizer settings and
ABI-encoded constructor arguments to `deployments/verification/<network>/`: on Basescan choose
**Verify and publish** → "Standard JSON input", upload the file and paste the arguments. The
compiler field needs the full version, for example `v0.8.28+commit.7893614a`. Uniswap's PoolManager is
already verified by Uniswap.

## Status

**Unaudited.** Deployed on Base Sepolia (30 Nov 2026) with demo funds; not deployed on Base mainnet. Base Sepolia is a settlement test rail; it is not proof of custody,
licensing or a venue relationship.
