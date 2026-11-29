# Security review

An internal, adversarial review of the contracts in `contracts/`, done on 29 Nov 2026 on the code at
commit `9633122` (the default branch that day). It is **not an audit**: one reviewer, one pass, no
outside firm. The contracts stay unaudited, and the Base Sepolia stack runs on demo funds with no
value. What follows is what was looked for, what was found, what was changed and what was left.

## What is deployed

The review was done on commit `9633122`, when nothing was deployed. While it ran, the first stage of
the Base Sepolia stack was deployed from that same code (`onchain/deployments/base-sepolia.json`,
29 Nov 2026 16:36 UTC): the registry, the demo dollar, the fund, the NAV feed, the session guard, the
lending market, both options desks, the constant-product pool and its arbitrage. **Those contracts
are the reviewed code, without the fixes below**, and a contract cannot be changed in place. That
deployment is superseded: a fresh one from the default branch, with these fixes, is planned and
needs the owner's approval like any deployment. The fixes reach Base Sepolia only through it:

- SR-02 and SR-01 are in the registry, and the fund pins its registry for good, so they need a new
  registry and everything that reads it: the fund, the feed and its guard, the pool and arbitrage,
  the lending market and both desks (the desks now refuse a registry without the link). The demo
  dollar could stay; its administrator would name the new fund as minter.
- SR-03 needs a new lending market.

Read from Base Sepolia on 29 Nov 2026: the first-stage registry has no `previousEffectiveAt` (the
call reverts), its lending market is still paused with nothing supplied, and neither desk has
started an epoch. Until the new deployment, on the first-stage contracts: the lending market should
stay paused (SR-03 needs a market with no other lenders, which is what it is the moment it is
unpaused); an epoch of either desk could be settled on a later record unless the first one is
submitted first, as the app does; and a record dated in the future would freeze MAG7 on that
registry for good, with nothing between a wrong request and the chain but the relayer signing it.

## Scope

The 18 contracts that were in `contracts/` at that commit (about 5,650 lines), read line by line with their tests in `onchain/test/`,
in this order: `GrabitFeedNav`, `GrabitIndexFactory`, `GrabitSessionGuard` (its logic, not its
calendar data), `GrabitCallDesk`, `GrabitPutDesk`, `GrabitBlackScholes`, the closed-market rule of
`GrabitRwaLiquidityHook` and `GrabitRangeLiquidityHook`, then `GrabitBasketFund`,
`GrabitLendingMarket`, `GrabitNavRegistry`, `GrabitMag7Pool`, `GrabitNavArbitrage`,
`GrabitRangeArbitrage`, `GrabitBasketVault`, `GrabitV4Router`, `GrabitNavFeed` and `GrabitDemoDollar`.
The app's TypeScript mirrors of the contracts (`lib/calls`, `lib/puts`, `lib/stocks/*`) and the
relayer's ABI were read where a contract change touched them.

## Method

For each contract: what it holds, whom it trusts, and then concrete attempts, each written as a
Hardhat test before any fix.

- Reentrancy through token callbacks and through Uniswap v4's `unlock`.
- Rounding that leaks value over many rounds; first-depositor, inflation and donation attacks on
  every share or index (both hooks, both desks, the lending market, the pool, the vault).
- The desks' settlement: a wrong record, two records at one time, a paused registry, a publisher
  changed mid-epoch, a record that never comes.
- Griefing: bricking an epoch, blocking claims, forcing a void.
- Option pricing at the edges: no time left, far in and out of the money, overflow in `exp` and
  `ln`, a premium of zero.
- The hooks' closed-market rule: split swaps, liquidity added and removed around a swap, exact
  output against exact input, the price kept in transient storage from `beforeSwap` to `afterSwap`.
- Fee-on-transfer and rebasing tokens, decimals, access control, unbounded loops, the CREATE2
  addresses of `createIndex`, the round id and `updatedAt` of `GrabitFeedNav`, and what the
  administrator's and the relayer's keys can reach.

Severity is impact times likelihood on the system as designed (demo funds, a trusted publisher):
**Medium** for a loss or a permanent failure that an outsider or one bad record can cause, **Low**
for griefing or a statement in the docs that the code did not keep, **Info** for the rest. Nothing
was rated above what a test demonstrates. No Critical or High finding was demonstrated.

## Findings

| Id | Severity | Contract | Summary | Status | Test |
| --- | --- | --- | --- | --- | --- |
| SR-01 | Medium | `GrabitCallDesk`, `GrabitPutDesk` (`GrabitNavRegistry`) | Either side could settle an epoch on a later, better record than the first one at or after expiry whenever nobody replaced it within two hours. | Fixed | `SecurityReview.test.ts`: "SR-01 the desks settle only on the first record at or after expiry" (4 tests) |
| SR-02 | Medium | `GrabitNavRegistry` | A NAV record dated in the future was accepted. One such record froze the product for good: its NAV counted as fresh until that date, and every honest record after it was refused. | Fixed | `SecurityReview.test.ts`: "SR-02 the registry refuses a record dated ahead of the chain" |
| SR-03 | Medium | `GrabitLendingMarket` | The lenders' index could be driven up without bound by lending donated dUSD against a one-micro supply; after 30 days a $100 supply reverted and a $300 supply was credited $166.66. | Fixed | `SecurityReview.test.ts`: "SR-03 the lenders' index grows no faster than the lending rate" (2 tests); `Invariants.test.ts`: lending |
| SR-04 | Low | `GrabitCallDesk`, `GrabitPutDesk` | Anyone can start an epoch on a dust deposit and hold the desk for a week. | Accepted | `SecurityReview.test.ts`: "SR-04 anyone can start an epoch on a dust deposit" |
| SR-05 | Info | `GrabitBasketVault` | Slither's three High `reentrancy-balance` findings in `create`. | False positive, confirmed by test | `SecurityReview.test.ts`: "SR-05 Slither's reentrancy findings on GrabitBasketVault.create are false positives" (2 tests) |
| SR-06 | Info | `GrabitRangeArbitrage` | Slither's High `arbitrary-send-erc20` in `_draw` and `reentrancy-balance` in `arbitrage`. | False positives, removed by restructuring | `GrabitRangeLiquidityHook.test.ts`: "sells into fewer bids than the fund's minimum…" (another account's approval is never drawn on) |
| SR-07 | Low | `GrabitBasketFund` (docs) | A paused fund stops every MAG7 transfer, which holds up the call desk's claims and the lending market's collateral withdrawals and liquidations. `SECURITY.md` said the administrator could "pause investing and redeeming". | Documented (no code change) | `Permissions.test.ts`: "a paused fund holds up the call desk's MAG7 and the lending market's collateral, and nothing is lost" |
| SR-08 | Info | `GrabitDemoDollar` (docs) | The administrator names the minter, and a minter can issue any amount of dUSD. | Documented | `Permissions.test.ts`: "the demo dollar's administrator names the minter and nothing else" |
| SR-09 | Info | `GrabitV4Router` | Its NatSpec named a network this project does not run on. | Fixed | — |
| SR-10 | Info | `GrabitRwaLiquidityHook` | 362 bytes under the 24,576-byte contract size limit. | Fixed: 1,911 bytes of margin | the hook's own suite, unchanged |

### SR-01 The desks could settle on a later record

`submitSettlement` took any published record with an effective time at or after expiry, and for two
hours an earlier one could replace it. The docs said "the first record at or after expiry wins",
which held only if someone was there to replace a later record in those two hours. A call buyer
could wait days for a higher NAV, submit that record late on a quiet evening and settle on it; a put
buyer the same with a lower one; a depositor the other way round. No keeper submits settlements,
so the watcher would have had to be the other side, by hand. In the test, on the code as reviewed,
a call buyer submitted a $130 record three days after an expiry whose first record was $101, out of
the money, and nothing refused it.

Fix: the registry now remembers, for each NAV record, the effective time of the record before it
(`previousEffectiveAt`, one more storage write per record). The desks require that predecessor to be
from before expiry (`RecordNotFirst` otherwise), so the only record that can be submitted is the
first one at or after expiry, whoever submits it and whenever (about 3,100 gas more per submission,
and a desk refuses to be deployed on a registry without the link). The two-hour window and the
replacement rule are still in the code; with the proof they no longer decide anything. The app
already submitted the first record (`firstRecordAtOrAfter`); its copy and error messages, the
rehearsal and the desks' tests follow the new rule.

The other questions about settlement, as answered by the code and tests: two records cannot share a
time (the registry requires each to be later than the last); a paused registry publishes nothing, so
an epoch whose expiry falls in a long pause is voided after 14 days; a publisher changed mid-epoch
continues the same chain of records; and whoever holds the publisher key still decides what the
first record says (see "Residual risks").

### SR-02 A record dated in the future froze a product for good

`publishNav` required only that a record be later than the last. A record dated years ahead
(`effectiveAt` in milliseconds instead of seconds would do it; the relayer converts an ISO date and
checks only that it is positive) was accepted. From then on `currentNav()` found it fresh until
that date, so the fund, the lending market and the desks used a frozen price, and the registry
refused every later honest record as `StalePublication`. Pausing and naming a new publisher, the
recovery `SECURITY.md` describes, did not help: the new publisher's records were refused too.

Fix: `publishNav` reverts `FutureRecord` when `effectiveAt` is more than `MAX_CLOCK_SKEW` (60
seconds, the tolerance the v4 hooks already allow for two chains' clocks) ahead of the block. The
relayer classifies the revert as a client error (`future_record`). The cost: records are dated
by Base mainnet's clock and published on Base Sepolia, so a Base Sepolia running more than a minute
behind (catching up after an outage) refuses records until it has caught up.

### SR-03 The lenders' index could be inflated

Lenders' balances are principal times an index. Interest on all borrowed dUSD was credited to the
index per unit of principal, so the index rose fastest when principal was smallest. An attacker
supplied $1, sent the market $4,500 directly (never lent, so nobody's principal), withdrew all but
one micro of principal and borrowed the $4,500 against MAG7. The one micro then collected the
interest on $4,500: the index went from 1 to 166,659,096 in 30 days. Any supply under $166.66
then reverted, and a $300 supply was credited $166.66, the rest going to reserves that nobody can
take. Nothing could bring the index back down. The attacker's own cost is a tenth of the interest
on their loan.

Fix: lenders earn on what they lent, `min(borrowed, supplied)`; interest on loans beyond the
supply (funded by reserves or by dUSD sent in directly) stays in the market. In a normal market,
where loans never exceed the supply by more than the reserves' own share, lenders receive the same
interest to the micro (tested), and the index can no longer grow faster than the lending rate
(checked after every step of the lending invariant test, which includes dust supplies and
donations). Withdrawals and borrowing are unchanged.

### SR-04 An epoch can be started on dust (accepted)

`startEpoch()` is open to anyone once the previous epoch is final and anything at all is deposited.
One micro-share starts a week-long epoch nobody will use, and real deposits wait for the next one.
Nothing is lost and later deposits stay withdrawable; a minimum deposit would cost an attacker a
few demo dollars from the faucet, so it would not change this on testnet. Left as it is, and stated.

### SR-05 and SR-06 Slither's High findings, re-examined

See `docs/STATIC_ANALYSIS.md`, "Re-triage of the High findings". In short: the vault's three are
the fee-on-transfer check itself, and a token that calls back mid-transfer can neither reenter
`create` or `redeem` nor obtain shares for less than their backing (tested with
`contracts/testing/ReentrantToken.sol`). The range arbitrage's two were not exploitable either, and
the code was restructured so that they are no longer reported: a `nonReentrant` `arbitrage()` that
records its own caller, a `_draw` that takes no address, and payouts counted from what was paid in
rather than read from balances. Slither's High count went from 10 to 8 (five `weak-prng` on the
session guard's calendar arithmetic and the vault's three remained, all triaged); the guard's later
update added one more `weak-prng` of the same kind, so it is 9 on the default branch.

### SR-07 and SR-08 What the keys reach

Not bugs in the code; statements in the docs that said less than the code does. A paused
`GrabitBasketFund` blocks `transfer` and `transferFrom` as well as orders, so while it is paused no
MAG7 leaves the call desk, the pools or the lending market (a loan cannot be liquidated either). The
lending market's own pause never blocks an exit, as documented. And the demo dollar's administrator
can name any minter. Both are now stated in `SECURITY.md` and on `/permissions`, and pinned by tests.

### SR-10 Contract size of the v4 hook

`GrabitRwaLiquidityHook` compiled to 24,214 bytes of the 24,576 allowed. Four call sites of
`modifyLiquidity`, the paired `mint`/`burn`/`take` calls and a duplicated holdings sum were folded
into shared internal functions; the callbacks, the swap path and every external function are
untouched. It is now 22,665 bytes (1,911 of margin). Swap gas, from the suite's own measurement
(`ClosedMarketPools.test.ts`), before and after: 146,994 → 146,990 without a guard, 158,453 →
158,449 in session, 159,874 → 159,870 closed and away, 176,918 → 176,914 closed and toward. The
paths that do move liquidity cost a little more for the shared functions, measured once on the
same state: the first swap after a new record (which re-pegs) 577,879 → 578,792 (+0.16%),
`repeg()` 518,871 → 519,784 (+0.18%), a later deposit 400,647 → 401,463 (+0.2%) and a withdrawal
230,660 → 232,799 (+0.9%).

## Contracts added after the review

`GrabitSessionGuard`'s session modes and 2026–2028 calendar, the lending adapters
(`contracts/adapters/`: `GrabitGuardedRead`, `GrabitMorphoOracle`, `GrabitGuardedAggregator`) and
`GrabitIndicativeNav` were merged from another branch after this review. They are read-only, hold
nothing and have no key (`onchain/test/Permissions.test.ts` pins that; `/permissions` lists them).
They had a shorter pass than the contracts above: read once, no attack written as a test. Nothing
exploitable was found. What an integrator should know:

- The adapters check the answer's sign and age and the session, not Chainlink's `answeredInRound`,
  and neither reads Base's sequencer-uptime feed; a lending market that needs those checks must
  make them itself.
- In their last-price mode the adapters serve the feed's last answer while the session is closed,
  however old. That is settling against a frozen feed, which the adapters' own comments warn of.
- Past rounds (`getRoundData`, `getAnswer`, `getTimestamp`) are not gated by the session.
- `GrabitMorphoOracle` takes the tokens' decimals from its deployer and never reads the tokens; a
  wrong argument is a wrong price for good.
- `GrabitIndicativeNav` serves its value in the Chainlink shape with `updatedAt` set to the block's
  time, so a consumer's staleness check always passes. It is a DEX average that whoever trades in
  the pools can move within its bounds (up to its band around the frozen NAV), and it does not read
  the feeds' pause flag. Its description and comments say it is not a NAV; a protocol that settled
  on it would be relying on those words.

## What was tried and held

- **Reentrancy.** MAG7 and dUSD have no callbacks. Both hooks lock their entry points and act only
  inside their own `unlock`; the PoolManager calls back only the contract that unlocked it, and
  each hook serves exactly one pool (it opens its pool itself and refuses `initialize`).
- **Closed-market fee.** The fee is set from the pool's price against the NAV when the swap starts,
  and a swap toward the NAV may not end past it, so the only way to the far side of the NAV is
  through the away fee. A price moved across a stretch with no liquidity trades nothing. Splitting a
  swap, or asking for an exact output, pays the same fee on the same input. The transient slot is
  written in `beforeSwap` and cleared in `afterSwap` of the same swap with no outside call between
  them, each hook has its own, and a revert discards it. The hooks' sequence test checks the rule
  after every step of a random week.
- **Share accounting of the hooks.** Tokens sent to a hook or the PoolManager are ignored
  (holdings are counted, not read from balances), the first deposit locks 1,000 shares, later
  deposits are priced at the next record by value, and rounding favours the pool at each step.
- **The desks' arithmetic.** Payouts and claims round down; the buyers' reserve covers the sum of
  their claims; the put desk's capacity keeps `sold × strike` within the collateral. The sequence
  tests run 22 epochs each with five accounts, settled and voided, and end with a few micros of
  dust in the desk.
- **Black–Scholes.** Inputs are bounded so no product overflows; `exp` is used only for
  non-positive arguments and floors at zero; a premium that rounds to zero is refused; sales close
  a day before expiry, so the time left is never under a day.
- **`createIndex`.** The CREATE2 salt is the creator and their own counter, so nobody can take
  another creator's address or block their creation.

## Observations (Info, not changed)

- Whoever holds the publisher key, or the administrator by naming a publisher, sets the price every
  Base Sepolia contract uses. Nothing on chain limits how far one record moves the NAV.
- The fund issues and redeems without a fee at a record up to an hour old, and the desks price
  options from the same record at a fixed volatility. Someone who sees the feeds move before the
  next record trades against the fund, the pools' providers or the desks' writers.
- A loan left with debt and no collateral stays on its account and in the market's total. Lenders'
  balances are not written down, so the last lenders to leave would be short. The reserves cannot
  be withdrawn by anyone.
- In the range pool a provider can open a position just before someone else's swap and close it
  after, taking most of that swap's fee from the resting providers; while the market is closed the
  fee is up to 5%.
- After 14 days without a submitted record an epoch can be voided, and a record can still be
  submitted if one exists: whichever transaction lands first decides.
- Index feeds from the factory do not ask the feeds' registry for a pause, as documented: an index
  keeps answering through a constituent's pause.
- `GrabitFeedNav`: `updatedAt` is the oldest constituent's, often many hours old on a normal day,
  and feeds are accepted up to 24 h 15 min, so on a Saturday it still answers Friday's NAV until the
  evening in New York. Only the latest round can be read.
- `GrabitSessionGuard`: as reviewed, NYSE's early closes kept the full 04:00–20:00 window and the
  calendar ended with 2027. Both are addressed on the default branch by the guard update merged
  after the review (an early-close day is closed from 17:00, the calendar runs through 2028, and a
  second mode follows the feeds' own hours). Still open: a closure the calendar does not list (an
  unscheduled closing) reads as an open session, and `getRoundData` and
  `latestRoundDataUnchecked` are not gated, by design.
- An index can carry any name, including one that reads like another feed's; `isIndex` on the
  factory and the address say what it is. A constituent priced under a cent loses precision: in
  the sequence test a $0.0002 constituent started an index 0.16% above 100.
- During a token's callback `GrabitBasketVault.holdingsPerShare()` is read with the transfers half
  done. Nothing prices from it, and the tokens it is meant for have no callbacks.
- `GrabitBasketVault` against the real tokens (from the simulation on a Base node,
  `npm run simulate:vault`, `fixtures/base-tokenized-stocks/vault-simulation.json`; another branch's
  work, read and not re-run here, since the vault's code did not change). Its comments
  said tokenized stocks keep balances as shares times a multiplier and that a transfer can arrive a
  base unit short. Neither holds for Coinbase's B20 tokens: balances, transfers and allowances are
  raw units, transfers are exact and the multiplier is a display scale only. The comments are
  corrected; the code is unchanged, so `ROUNDING_ALLOWANCE` now only leaves 4 base units of each
  token (a few thousandths of a cent) in the vault. This review had repeated the old comment's
  claim without checking it against a real token.
- The same tokens carry their issuer's blocklist, on the sender, the receiver and the caller. A
  blocklisted vault could take in and pay out nothing: `redeem` pays every constituent or none, so
  it would revert for every holder until the issuer lifted the block. All seven tokens use one
  policy, so a redemption that skipped a blocked token would not have helped in that case; it
  would add a way to give up a claim, and was not added. The vault's own shares would keep moving,
  outside the issuer's policy, which is a reason of its own not to deploy it as it is.

## Invariant tests

Seeded random sequences by several accounts, with the properties checked after every step
(`onchain/test/Invariants.test.ts`, and the hooks' in `onchain/test/ClosedMarketPools.test.ts`).
The seeds are fixed; `INVARIANT_SCALE` multiplies the steps. Together they add about 35 seconds.

| Test | Steps | Properties |
| --- | --- | --- |
| Fund | 1,200 | Balances, supply, holder count and dUSD supply equal a model computed from the NAV; the fund holds no dollars; no order raises total wealth at the NAV it filled at; a round trip returns no more than went in and loses under a share's price in micros. |
| Lending | 500 | Cash plus loans covers what lenders are owed, and the difference is the reserves; neither index falls or rises faster than the steepest rate; principals and collateral add up; a liquidation happens only past the threshold, pays exactly what it takes at most 8% over, and leaves any remaining debt on the account. |
| Call desk, put desk | 22 epochs each (about 350 steps) | The desk holds at least every unclaimed claim, live deposit, premium and pending deposit; MAG7 and dUSD are conserved across all accounts and the desk; a claim pays exactly what `claimable` said; a void returns every premium and deposit exactly; a later record is always refused; what is left at the end is rounding dust. |
| Both hooks | 90 (about a week of New York time) | A round trip leaves providers the same MAG7 and exactly the trader's loss in dUSD more; the fee is the open fee in session, 0.30% toward the NAV and the closed-market fee (never below the open fee) away from it; the hook's idle claims, the liquidity in range and the PoolManager's balances match the hooks' records. |
| Index factory | 120 indexes | Units follow the documented arithmetic; the launch NAV is within the documented bound of 100.00000000; the address is the one `computeIndexAddress` gives; the index follows its feeds to the last digit. |

## What was not covered

- The web app, the Workers, the relayer and keeper beyond the calls into the contracts, and the
  deploy scripts. The one-click basket buy on Base mainnet (the only path with real funds) was not
  part of this review.
- Uniswap v4-core, Coinbase's NAV feeds and OracleRegistry, Aerodrome's pools and router: taken as
  given.
- The data of the session calendar (holidays, early closes, daylight saving), which has its own tests.
- An attack-by-test review of the contracts added afterwards (see "Contracts added after the review").
- Behaviour against the real tokenized stocks on Base mainnet. A Hardhat fork cannot execute them;
  the vault's simulation against them on a Base node was read, not re-run.
- The server's RPC failover (`lib/rpc/`), merged after the review; the threat model describes it.
- Formal verification, a long fuzzing campaign with a coverage-guided fuzzer, and an economic
  analysis of the options desks' fixed volatility.

## Residual risks

- **Unaudited.** This review found three Medium issues in code that had passed its own tests; a
  second reviewer would find more.
- **The administrator key.** One key can pause the fund (freezing every MAG7 transfer), the
  lending market and the registry, name the registry's publisher and name the demo dollar's minter.
  It cannot move anyone's tokens. `/permissions` lists each contract.
- **The relayer.** Its key records the NAV that every contract prices from, with no cap on the
  move and no second publisher. A stolen key or a wrong record is used until the administrator
  pauses the registry; the record stays visible and cannot be rewritten.
- **The first-stage contracts on Base Sepolia are the unfixed ones**; the fixes arrive with the
  planned fresh deployment (see "What is deployed").
- **The vault and the issuer's blocklist.** `GrabitBasketVault` is not deployed. If it were, the
  tokens' issuer could freeze it for every holder by blocklisting it, and nobody could act for the
  vault to have that lifted.
- **Demo funds.** dUSD is free from the faucet and MAG7 is issued at the NAV without limit, so
  every "cost to the attacker" on testnet is zero. Nothing here has been tested with value at stake.
