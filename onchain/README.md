# Ganymede on-chain tooling

Deploys, verifies and inspects the settlement contracts in `../contracts` on
**Base Sepolia** (chain 84532). Nothing is deployed there yet: the app pins every
address in `../lib/deployment.ts` as `null` until a script below records it, and
shows "Not deployed on Base Sepolia yet" in its place.

Requires Node.js `>=22.13.0`. Build output stays in this directory; the Solidity
sources stay in `contracts/`.

```bash
cd onchain
npm install
npm run build   # compile
npm test        # no network needed
```

## Keys

Two independent keys. This separation is the security model — do not collapse them.

| Key | Holds | Exposure |
| --- | --- | --- |
| `ADMIN_PRIVATE_KEY` | administrator on both contracts, transfer agent on the share ledger | cold, used only for deploy / allowlist / pause |
| `RELAYER_PRIVATE_KEY` | issuer on the share ledger, publisher on the NAV registry | hot, lives in the relayer Worker |

A leaked relayer key can mint, burn and publish. It cannot pause, reassign roles
or allowlist an investor. In production both roles move to independent multisigs
(`contracts/README.md`).

Generate fresh keys locally and keep them out of the repository:

```bash
cp .env.example .env
# then fill in ADMIN_PRIVATE_KEY and RELAYER_PRIVATE_KEY
```

Fund `ADMIN` and `RELAYER` with Base Sepolia test ETH from a faucet
(https://docs.base.org/base-chain/tools/network-faucets) before deploying — both
send transactions.

Optional `.env` values: `BASE_SEPOLIA_RPC_URL` (overrides the public
`https://sepolia.base.org`), `ETHERSCAN_API_KEY` (Basescan verification through
the Etherscan v2 API) and `BASE_MAINNET_RPC_URL` (the chain the `fork:*` scripts
fork into memory; defaults to `https://mainnet.base.org`).

## Deploy

Every deployment to Base Sepolia needs the user's approval.

```bash
npm run deploy
```

Deploys `GanymedeFundShare` and `GanymedeNavRegistry`, hands issuance to the
relayer key, asserts every role landed as intended, and writes
`deployments/base-sepolia.json`. It prints the two `hardhat verify` commands and
the `.env` lines for the application.

The later steps add to the same record, each reading the earlier contracts from it:

| Script | Deploys |
| --- | --- |
| `npm run deploy:fund` | `GanymedeDemoDollar` and `GanymedeBasketFund` (USTX), with the fund as the demo dollar's minter |
| `npm run deploy:feed` | `GanymedeNavFeed` for `us-tech-x` ("USTX / USD", 8 decimals) |
| `npm run deploy:pool` | `GanymedeUstxPool` and `GanymedeNavArbitrage`, then seeds the pool at the NAV |
| `npm run deploy:lending` | `GanymedeLendingMarket`, paused; `npm run activate:lending` unpauses it as a separate decision |
| `npm run deploy:v4` | Uniswap v4-core's PoolManager, `GanymedeRwaLiquidityHook` and `GanymedeV4Router`, then seeds the pool |
| `npm run deploy:range` | `GanymedeRangeLiquidityHook` and `GanymedeRangeArbitrage` on the same PoolManager |

Each transaction carries its own nonce and gas limit, because a node behind a
load-balanced RPC can lag the last receipt. Once a contract is recorded, pin its
address (lowercase) in `../lib/deployment.ts` and, for the keeper, in
`../relayer/wrangler.keeper.jsonc`; the app-client tests in `test/App*.test.ts`
check the app's selectors and calldata against the compiled contracts.

Whether to use Uniswap's own Base Sepolia PoolManager rather than deploying one
is still to be verified (`../docs/BASE_PLAN.md`).

## Fork rehearsals

These fork a chain into Hardhat's in-process network, use local test accounts,
need no key and broadcast nothing.

- `npm run fork:lending`, `npm run fork:v4`, `npm run fork:range` and
  `npm run fork:range-arbitrage` run against the contracts recorded in
  `deployments/base-sepolia.json`, so they need a deployment first.
  `fork:v4` also checks that the PoolManager it deploys runs the same code as
  Uniswap's PoolManager on Base mainnet.
- `npm run fork:feed-nav` deploys `GanymedeFeedNav` on a Base mainnet fork at a
  pinned block (`FORK_BLOCK` overrides it) with the seven Coinbase NAV feeds and
  the app's $100 fixing, and checks its `latestRoundData()` against the app's NAV
  from the same feed reads. It writes
  `../fixtures/base-tokenized-stocks/feed-nav-fork-run.json`.
- `npm run fork:vault` runs `GanymedeBasketVault` (in-kind creation and
  redemption, not deployed anywhere) against real tokenized stocks on a mainnet
  fork.

## Verify the sources

**Option A: manual upload (no API key).**

```bash
npm run verify:export
```

This writes `deployments/verification/base-sepolia/` with, per contract, the
exact solc **Standard JSON input** and a `.txt` holding the address, compiler
version, optimizer settings and ABI-encoded constructor arguments. Open the
contract on Basescan (`https://sepolia.basescan.org/address/<address>`), choose
**Verify and publish** → "Standard JSON input", upload the file and paste the
constructor arguments. The compiler field needs the full version string, for
example `v0.8.28+commit.7893614a`.

**Option B: the plugin with an Etherscan v2 API key.** Set `ETHERSCAN_API_KEY`,
then run the commands the deploy step printed:

```bash
npx hardhat verify --network baseSepolia <fundShare> "Ganymede Core 20" "GMDCORE" <admin>
npx hardhat verify --network baseSepolia <navRegistry> <admin> <relayer>
```

## Allowlist an investor

Minting to a wallet that is not allowlisted reverts with `TransferRestricted`.
Allowlisting runs under `ADMIN`, never the relayer:

```bash
WALLETS=0xabc...,0xdef... npm run allowlist
```

## Inspect

```bash
npm run status
```

Reads roles, total supply, pause state and the latest published NAV per product
straight off chain, and prints the Basescan links.

## Status

**Unaudited** and not deployed. Base Sepolia is a settlement test rail; it is not
proof of custody, licensing or a venue relationship.
