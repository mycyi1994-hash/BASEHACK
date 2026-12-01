# Grabit settlement relayer

Signs and submits the engine's settlement intents to Base Sepolia
(`SETTLEMENT_CHAIN=base-sepolia`, the default and only rail). **This package holds the only EVM private keys
in the system** — the settlement key here and the separate arbitrage keeper's
key (see the end of this page). The application never accepts one, which is why
both are deployed as their own Workers.

## API

Exactly the contract `lib/engine/settlement.ts` already expects:

| Endpoint | Purpose |
| --- | --- |
| `POST /v1/settlements` | Submit a settlement. Bearer auth + `Idempotency-Key`. |
| `GET /v1/health` | RPC reachability, configured contracts, signer presence. Unauthenticated. |

## How a settlement becomes a transaction

```
engine → POST /v1/settlements → Worker (auth, validate, replay check)
                              → Submitter Durable Object (nonce queue, sign, send)
                              → Base Sepolia (SETTLEMENT_CHAIN)
```

Three properties matter:

**Nonce serialisation.** One cycle can emit several settlements — the MAG7 NAV
publication, retries of earlier ones and rebalance evidence. Signing those
concurrently hands the same nonce to several transactions and all but one fail.
Every submission funnels through a single Durable Object instance, so nonces are
issued in order. A drifted nonce triggers a resync rather than poisoning the queue.
Before each send the queue reads the chain's own count. When it is more than eight
transactions ahead, or the oldest it waits on has gone two minutes without landing, those
transactions were lost (a testnet that stalls can drop them while some
nodes keep counting them), and the queue sends again from the chain's count, paying at least
double the network's fees at any nonce a node may still hold a copy for. The object keeps that
floor in its storage, since it is evicted between cycles. A node that holds another transaction
at the nonce refuses a send under 10% above it ("replacement transaction underpriced"), so a
refused send is tried again within the same request at the same nonce, paying double each time,
up to three attempts; only the last failure goes back to the engine. The arbitrage keeper starts
each run from the chain's count in the same way, and tries a refused write again within the run.

**Idempotency, three deep.** Keyed on `entityType:entityId:action` — the same
string the engine already sends as its `Idempotency-Key`.

1. The relayer's D1 ledger returns the first result for a repeat request.
2. `simulateContract` runs before spending gas, so a doomed call never becomes a
   transaction.
3. The registry's own `DuplicatePayload` / `publishedPayload` guards are the
   final backstop.

`relayer/src/ids.ts` is the single source of the identifiers (the product key,
bytes32 hashes, times), and the on-chain tooling in `onchain/` imports the same
module.

**Reverts that mean "already done".** `DuplicatePayload` is recorded as
`confirmed`, not a failure. Returning an error
would make the engine retry forever against a guard that will never let it
through.

`StalePublication` only says the registry already holds an equal or newer
snapshot. Because the registry checks staleness before duplicates, an exact
retry of a published NAV also lands here, so the submitter reads
`publishedPayload(keccak256(abi.encode(...)))` for the exact payload: present
means `confirmed`, absent means `409 stale_publication`.

Other reverts map to actionable responses: `ContractPaused` → `503`,
`Unauthorized` → `500 role_misconfigured` (the relayer key lost its publisher
role).

## Setup

```bash
cd relayer
npm install
npm run typecheck
npm test                   # request mapping, revert handling, ids and submission lifecycle; no network

# wrangler.jsonc names the `grabit-base-relayer` database and its database_id
# (created and migrated on 30 Nov 2026; the relayer is deployed). For a fresh
# database, create one and put the id it returns in wrangler.jsonc before
# migrating or deploying:
npm run db:create          # note the returned database_id
npm run db:migrate

npx wrangler secret put RELAYER_API_TOKEN         # shared with the app
npx wrangler secret put RELAYER_PRIVATE_KEY       # hot key, the registry's publisher
npx wrangler secret put NAV_REGISTRY_ADDRESS      # from onchain deploy

npm run deploy
curl https://<worker>.workers.dev/v1/health
```

Then point the application at it:

```
SETTLEMENT_CHAIN=base-sepolia
SETTLEMENT_RELAYER_URL=https://<worker>.workers.dev
SETTLEMENT_RELAYER_TOKEN=<RELAYER_API_TOKEN>
NAV_REGISTRY_ADDRESS=0x...
```

No application code changes are needed — `lib/engine/settlement.ts` already branches on
these being present. With them unset every settlement stays `simulated`.

Trigger a NAV record attempt and the registry starts receiving real traffic:

```bash
curl -X POST -H "Authorization: Bearer $OPERATOR_TOKEN" \
     https://<app>/api/operations/run
```

Each chain gets its own submitter Durable Object (`submitter-<chainId>`), since a
nonce belongs to a signer on one chain.

## Responses the app relies on

- Malformed amounts, hashes or times are `400 invalid_request`; the app treats
  every 4xx except 408/429 as final.
- `502 submission_failed` and other 5xx are retryable: the send may have reached
  the chain, so the app asks again with the same `Idempotency-Key`.
- The submitter waits up to 12 s for a receipt, well inside the app's 45 s
  budget; an unconfirmed hash is returned as `submitted` and reconciled on the
  next ask.
- Error bodies never include the RPC URL (it can carry a provider key); details
  go to the Worker log. `/v1/health` reports `ready: false` if the RPC answers
  for a different chain id, and `rpc` says which setting names the endpoint
  (`BASE_SEPOLIA_RPC_URL`, `SETTLEMENT_RPC_URL` or `public`), never the URL.

## The RPC endpoint

The relayer and the keeper use one endpoint for every read, simulation and send
(`src/rpc.ts`): the chain's public RPC, `https://sepolia.base.org`, unless the
**secret** `BASE_SEPOLIA_RPC_URL` names a private one (https only; the older
`SETTLEMENT_RPC_URL` is read when it is unset):

```bash
npx wrangler secret put BASE_SEPOLIA_RPC_URL                            # the relayer
npx wrangler secret put BASE_SEPOLIA_RPC_URL -c wrangler.keeper.jsonc   # the keeper
```

The public RPC limits requests per caller address, and a Worker leaves Cloudflare
from addresses shared with other Workers, so it can refuse the relayer where it
answers a laptop (seen for Base mainnet from the app Worker on 29 Nov 2026). A
private endpoint (a CDP or Alchemy Base Sepolia node, for example) removes that.
There is deliberately no rotation through other public endpoints here, unlike the
app's read-only failover (`lib/rpc/`): the nonce queue relies on one node's view
of `latest` and `pending`, and a send that timed out at one endpoint must not go
out again through another outside that queue. A refused RPC is a `502`, which the
app retries with the same `Idempotency-Key`.

## Operational notes

- Keep the relayer key funded with gas (test ETH on Base Sepolia) — an unfunded signer fails
  every submission.
- Rotating the hot key needs no redeploy: `setPublisher` from the admin key,
  then update the Worker secret.
- A contract limit that code here cannot change (the registry is fixed once
  deployed):
  - `publishRebalance` does not enforce ordering, so a late, older rebalance
    would overwrite `latestRebalanceHash`. The app publishes in order; readers
    that need history should use the `RebalancePublished` events.

## Arbitrage keeper

`src/keeper.ts` is a second Worker, `grabit-base-keeper`
(`wrangler.keeper.jsonc`), with its own key and no role on any contract. Every
five minutes, three minutes past each mark so the app's NAV record for the mark
has landed, it asks `GrabitNavArbitrage.quote()` for the trade that closes the
MAG7 pool's gap to the NAV. When that trade earns at least a cent, it runs it as
a call first, so it never pays gas for a trade that would revert, then sends
`buyAndRedeem` or `investAndSell` and insists on half the profit the call showed.
It claims demo dollars when it runs low, approves the arbitrage contract once and
quotes again after either; a trade that is no longer profitable when it lands
reverts in the contract. The wallet holds only test ETH for gas and no-value
demo dollars, and logs never carry the RPC URL.

Once the Uniswap v4 pool is deployed (`npm run deploy:v4` in `onchain/`, with the
user's approval), setting `V4_HOOK_ADDRESS` makes each run also move that pool to
a NAV record it has not used yet: it compares `nav()` with `peggedAt()`, runs
`repeg()` as a call and sends it, so deposits waiting for the record become LP
tokens at once instead of at the next swap, and no trader pays for the move.
A re-peg takes about 300,000 to 530,000 gas, so one per five-minute record comes
to roughly 0.002 to 0.003 test ETH a day at 0.02 gwei, from the same wallet as
the arbitrage. Unset, as now, the keeper leaves the pool alone; a value that is
not an address is logged on each run, and the arbitrage carries on.

Without `ARBITRAGE_ADDRESS` each run logs
`{"action":"none","reason":"Not deployed on Base Sepolia yet"}` and does nothing
else. It is set since the deploy of 30 Nov 2026 (`wrangler.keeper.jsonc`, written by
the deploy script), and the keeper is deployed: a run logs one line a pool, for
example `{"action":"none","reason":"the pool is within its fee of the NAV"}` or
`{"pool":"v4","action":"repeg",…,"success":true}`. When the arbitrage contract offers no
trade the reason says which case it is (`noTradeReason`, the contract's own arithmetic):
within the fee, or `the pool is above the NAV by more than its fee, but the best trade
($6.01) is under the fund's $10 minimum investment`.

```bash
npx wrangler deploy -c wrangler.keeper.jsonc
npx wrangler secret put KEEPER_PRIVATE_KEY -c wrangler.keeper.jsonc  # a fresh key funded with test ETH
npx wrangler tail grabit-base-keeper                         # one JSON line per run
```
