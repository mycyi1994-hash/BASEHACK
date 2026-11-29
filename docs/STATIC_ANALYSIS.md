# Static analysis

`npm run analyze` in `onchain/` runs Slither on every contract in `contracts/` and `contracts/adapters/` (`onchain/scripts/slither.sh`).
This page records the triage of the High and Medium findings on the contracts added since the script
was written, and of every High finding; a finding fixed in the code is not listed.

## CI gate

CI (`.github/workflows/ci.yml`, job `slither`) runs Slither 0.11.6 with solc 0.8.28 and then
`onchain/scripts/slither-gate.py`, which fails on any High finding that is not in
`onchain/slither-triage.json`. Each entry there names one detector, one file and one function, so a
new High of the same detector elsewhere still fails; nothing is disabled by detector. Medium and lower
findings are not gated: they are triaged below by hand.

Run on 28 Nov 2026: 295 findings (287 before the OracleRegistry check in `GrabitFeedNav`), 10 High, all triaged.
Run on 29 Nov 2026, with the 2026–2028 session guard, `contracts/adapters/` and `GrabitIndicativeNav`
(22 files scanned) and after the security review (`docs/SECURITY_REVIEW.md`): 354 findings, 9 High, all
triaged. The review removed the two High findings in `GrabitRangeArbitrage` by restructuring the code
(see "Re-triage of the High findings" below); the guard's session modes added one `weak-prng` of the
same kind as its others, in `_isTradingDay` (triaged in its section below):

| Detector | File | Function | Triage |
| --- | --- | --- | --- |
| `weak-prng` | `GrabitSessionGuard.sol` | `_stateAt`, `_newYork`, `_nextOpen`, `_isTradingDay`, `_nthSunday` (6 results) | False positive: calendar arithmetic (`(day + 4) % 7` is the weekday, `local % DAY` the time of day, `(7 − weekday) % 7` the days to Sunday). Nothing is drawn from `block.timestamp`; see the guard's section below. |
| `reentrancy-balance` | `GrabitBasketVault.sol` | `create` (3 results) | False positive, re-examined below. The balance read before `transferFrom` and compared after it is the deliberate fee-on-transfer check (the vault must receive what it is owed). |

### Re-triage of the High findings (security review, 29 Nov 2026)

The five High findings that had been accepted on one reading were examined again as an attacker would.

**`reentrancy-balance` in `GrabitBasketVault.create` (3 results): false positive, kept in the triage.**
Slither reports that a balance read before an external call is used after it: `owed` (from
`amountsFor`, which reads the vault's balances), `before` (read just before each `transferFrom`) and
the comparison of one token's delivery followed by the next token's transfer. That pattern is the
check itself: the vault is written for tokens that may rebase or deliver less than was sent, so the
only way to know what arrived is the balance after less the balance before, and no arrangement of the code removes it
without removing the check. What an attacker would need is a way to make a stale balance work for
them, and there is none:

- `create` and `redeem` share one reentrancy lock, so a token that calls back during its transfer
  cannot create or redeem (it reverts `Reentrancy`). The share token's own `transfer`, `approve` and
  `transferFrom` are not locked and touch no token balance.
- The tokens are fixed at construction; nobody can add a token that calls out.
- A balance can still move during the call if someone sends the vault tokens. That can only raise a
  balance. `before` is read immediately before each transfer, so a donation never counts as the
  creator's delivery, and `owed` was computed from the lower, earlier balances while the shares are
  minted after every delivery is checked: the creator pays what the shares cost before the gift and
  the gift goes to every share. No share is ever minted for less than its backing.
- Both are tested with a token that calls out in the middle of `transferFrom`
  (`contracts/testing/ReentrantToken.sol`, `onchain/test/SecurityReview.test.ts`, SR-05): reentering
  `create` or `redeem` reverts, and sending the vault another constituent mid-call leaves the creator
  paying the full quote and every share backed by at least what it was.

What remains is read-only: during a token's callback `holdingsPerShare()` is read with the transfers
half done. Nothing in this repository prices anything from it, the vault is not deployed, and
Coinbase's tokenized stocks are B20 precompiles with no transfer hooks.

**`reentrancy-balance` in `GrabitRangeArbitrage.arbitrage` and `arbitrary-send-erc20` in
`GrabitRangeArbitrage._draw`: false positives, removed.** Neither was exploitable: the balance read
was the amount sent in the same statement, and the account drawn from was the `msg.sender` of
`arbitrage()`, carried through `PoolManager.unlock`, whose callback reaches only the contract that
unlocked it (and `unlockCallback` refuses any other caller). The code now makes both properties
plain instead of argued: `arbitrage()` is `nonReentrant` and records its caller in storage for the
length of the call, `_draw` takes no address at all, the unlock data no longer carries one, and what
the caller is paid is counted from what the swap, the fund and the caller paid in rather than read
from `balanceOf`. Slither reports neither finding any more (and one `reentrancy-events` fewer), and
the entries are gone from `onchain/slither-triage.json`. The behaviour is unchanged except that
tokens sent to the contract directly are no longer swept to the next caller; the range hook's tests
and its fuzz run cover it, with one more check that another account's approval is never drawn on.

## GrabitSessionGuard

Slither 0.11 on 28 Nov 2026, `--optimize --optimize-runs 200 --evm-version cancun`.

| Impact | Detector | Where | Triage |
| --- | --- | --- | --- |
| High | `weak-prng` | `(day + 4) % 7`, `local % DAY` | False positive. The modulo is calendar arithmetic (the weekday and the minute of the day), not randomness; nothing is drawn from `block.timestamp`. |
| Medium | `divide-before-multiply` | `_days`, `_civil` | Intended. These are Howard Hinnant's `days_from_civil` and `civil_from_days`, whose integer divisions (eras of 400 years, 5-month groups) are the algorithm. The tests check every hour of 2026 to 2028 against the app's `Intl`-based calendar. |
| Medium | `incorrect-equality` | `_isHoliday`, `_nextOpen` | Intended. A holiday is an exact day number; `ahead == 0` is the loop's first day. No balance or amount is compared. |

Low and informational findings: `timestamp` (the guard is about the time; that is its purpose).

29 Nov 2026, after the 2028 calendar and the early closes (Slither 0.11.6, same settings): 32 findings
in the guard, the same 5 High `weak-prng` results at the same four functions (all in
`onchain/slither-triage.json`), and one new Medium:

| Impact | Detector | Where | Triage |
| --- | --- | --- | --- |
| Medium | `incorrect-equality` | `_isEarlyClose` (and `sessionStatusAt`, `isSessionOpen`, which compare the state it feeds) | Intended, as for `_isHoliday`: an early close is one of five exact day numbers. No balance or amount is compared. |

29 Nov 2026, after the session modes (`SessionMode`, `sessionStatusFor`, `_isTradingDay`,
`_nextFeedOpen`, `_feedClose`): 35 findings in the guard and one new High, triaged:

| Impact | Detector | Where | Triage |
| --- | --- | --- | --- |
| High | `weak-prng` | `_isTradingDay`: `(day + 4) % 7` | False positive, as in `_stateAt`, `_nextOpen` and `_nthSunday`: the weekday of a day number, here to tell whether the next day trades (FeedHours opens the evening before a trading day). Nothing is drawn from `block.timestamp`. Added to `onchain/slither-triage.json`. |
| Medium | `incorrect-equality` | `sessionStatusFor`, `_stateAt` (`sessionMode == SessionMode.FeedHours`, `state == SessionState.Open`) | Intended: comparisons of the contract's own enum values. |

## SessionAwareConsumer (example)

| Impact | Detector | Where | Triage |
| --- | --- | --- | --- |
| Medium | `unused-return` | `latestRoundData()`, `sessionStatus()` | Intended. Only the answer and `updatedAt` of the round, and the state and next open of the session, are needed; the rest is destructured away. |

## GrabitCallDesk and GrabitBlackScholes

Fixed in the code: the call price multiplied the strike's discounted value before the CDF after a
division (now one division at the end), and `_ceilDiv` compared with zero (now `(a + b − 1) / b`).
No High finding.

| Impact | Detector | Where | Triage |
| --- | --- | --- | --- |
| Medium | `divide-before-multiply` | `GrabitBlackScholes.normalCdf`, `ln` | Intended. 18-decimal fixed point divides by 1e18 after every product, so a Horner step (`B + t·poly/1e18`) and the atanh series (`z = (m − 1)/(m + 1)`, then `z²`) multiply results of divisions by design. Each division loses at most 1e-18; the tests compare `N`, `ln` and the price with the app's double-precision functions (largest price difference 0.9995 micros, from rounding down to the micro). |
| Medium | `incorrect-equality` | `GrabitCallDesk.quote` (`premiumMicros == 0`) | Intended. A sale whose premium rounds to zero micros is refused (`PremiumTooSmall`) rather than given away; it compares a computed amount, not a balance. |
| Medium | `unused-return` | `GrabitCallDesk.submitLatestSettlement` | Intended. The record's `publishedAt` is not part of the payload hash the desk checks against the registry's `publishedPayload`, so it is left out. |

## GrabitPutDesk and GrabitBlackScholes.putPrice

Slither 0.11.6 on 28 Nov 2026, same settings, compared finding by finding with `GrabitCallDesk`. No
High finding, and no kind of finding the call desk does not already have.

| Impact | Detector | Where | Triage |
| --- | --- | --- | --- |
| Medium | `divide-before-multiply` | `GrabitBlackScholes.normalCdf`, `ln` (9 findings) | The same library code as for the call desk (above); `putPrice` adds no division before a multiplication of its own: it calls `normalCdf(−d1)` and `normalCdf(σ√T − d1)` and divides once at the end. Largest put difference from the app's double-precision function 0.9984 micros over 1,620 inputs; on-chain put–call parity holds within 0.9964 micros. |
| Medium | `incorrect-equality` | `GrabitPutDesk.quote` (`premiumMicros == 0`) | Intended, as in the call desk: a sale whose premium rounds to zero is refused (`PremiumTooSmall`). It compares a computed amount, not a balance. |
| Medium | `unused-return` | `GrabitPutDesk.submitLatestSettlement` | Intended, as in the call desk: `publishedAt` is not part of the payload hash checked against `publishedPayload`. |

Low: `timestamp` in `quote`, `buyPuts`, `submitSettlement`, `settle`, `voidEpoch` and `_claim` (expiry, sales close, the challenge window and the void delay are about the time; the call desk has the same six). No reentrancy finding: every state change precedes the one dUSD transfer of each function, behind the lock.

## GrabitIndexFactory

Slither 0.11 on 28 Nov 2026, same settings. No High findings.

| Impact | Detector | Where | Triage |
| --- | --- | --- | --- |
| Medium | `divide-before-multiply` | `_units`: `priceMicros = answer / 100`, then `100e6 × weight × 1e18 / (10,000 × priceMicros)` | Intended: it is the app's `fixBasket` arithmetic (the answer truncated to micro-dollars first), reproduced exactly so the app and the contract fix the same units. The rounding it causes is bounded and documented in the contract (launch NAV in [100 − n, 100 + Σ ⌈…⌉] at 8 decimals) and tested against the app's function. |
| Medium | `unused-return` | `_launchNav`: `navStatus()` | Intended: the oldest update time and the round ID are not needed at creation. |

Low findings: `calls-loop` (reads of at most 10 allowlisted feeds, all `staticcall` views, and of at most 32 at construction; a feed that reverts makes the creation revert, which is the wanted refusal) and `timestamp` (the staleness check, inherited from `GrabitFeedNav`).

## Weekend-aware v4 hooks (GrabitRwaLiquidityHook, GrabitRangeLiquidityHook) and GrabitSessionGuard._stateAt

Slither 0.11.6 on 28 Nov 2026, same settings, compared finding by finding with the contracts before
the session guard was added. No High finding in either hook.

| Impact | Detector | Where | Triage |
| --- | --- | --- | --- |
| High | `weak-prng` | `GrabitSessionGuard._stateAt`: `(day + 4) % 7` | False positive, as for the rest of the guard: the weekday, moved into `_stateAt` so `isSessionOpen()` computes the state alone. |
| Medium | `incorrect-equality` | `GrabitSessionGuard._stateAt` | Intended: the weekday and holiday day numbers are exact. |
| Medium | `incorrect-equality` | 15 in `GrabitRwaLiquidityHook` (`_cancel`, `_claim`, `_convert`, `_deposit`, `_sharesFor`, `_receive`, `_add`, `_remove`, `claimableShares`, …) | Not new comparisons: these are the hook's existing zero checks and epoch matches (`amount == 0`, `waiting.epoch == epoch`, `supply == 0`), unchanged. Slither did not report them on the version before the guard and does now (the new code adds no equality of its own); none compares a balance an outsider can move. |
| Medium | `unused-return` | Both constructors: `isSessionOpen()`; `_navWithin`, `_slot0`, `_swapFee`, `afterSwap`: `latestRoundData()`, `getSlot0()` | Intended. The constructor calls `isSessionOpen()` only to refuse an address that is not a guard; the reads destructure the fields they need, as before (the findings moved with the code into `_navWithin` and `_slot0`). |

Informational: `assembly` (the `tstore`/`tload` of the NAV price a closed-market swap toward the NAV may not pass; it is cleared in `afterSwap`, which runs in every swap, and a revert discards it) and `too-many-digits` (the transient slot constants, `keccak256("grabit.rwa-hook.toward-nav")` and `keccak256("grabit.range-hook.toward-nav")`). Low: `timestamp` (the NAV's age and the session are about the time).

## GrabitFeedNav with Coinbase's OracleRegistry

Slither 0.11.6 on 28 Nov 2026, same settings, after the optional registry check. No High or Medium
finding in `GrabitFeedNav`. New Low and informational results: `calls-loop` (one `staticcall` of the
immutable registry per constituent, at most 32, in `navStatus()` and the constructor; a registry that
reverts is the wanted `RegistryCallFailed`, not a stuck loop) and `low-level-calls` (`_pauseStatus`
uses `staticcall` so a failing registry becomes a status instead of reverting `navStatus()`, as
`_readFeed` does for the feeds).

## Session guard adapters (contracts/adapters)

Slither 0.11.6 on 29 Nov 2026, same settings; `onchain/scripts/slither.sh` now scans
`contracts/adapters/*.sol` as well, so the CI gate covers them. No High finding.

| Impact | Detector | Where | Triage |
| --- | --- | --- | --- |
| Medium | `unused-return` | `GrabitGuardedRead.latest`: `guard.latestRoundData()` | Intended. While the session is closed in strict mode the guard's strict read is called only so that its `MarketClosed(state, nextOpen)` revert reaches the caller; if it ever returned, the next line reverts `SessionClosed`. |
| Medium | `unused-return` | `GrabitMorphoOracle.price`, `GrabitGuardedAggregator.getAnswer` / `getTimestamp` | Intended. Only the answer (and, for the quote feed, `updatedAt`) of a round is needed; `GrabitGuardedRead.latest` has already checked the rest. |
| Medium | `unused-return` | Both constructors: `decimals()`, `isSessionOpen()` | Intended. Called to refuse an address that is not a session guard; the deployment reverts if either cannot answer. |

Low: `timestamp` (the staleness limits). Informational: `naming-convention` (`SCALE_FACTOR`, the name
Morpho's own oracle gives the same immutable).

## GrabitIndicativeNav

Slither 0.11.6 on 29 Nov 2026, same settings. No High finding.

| Impact | Detector | Where | Triage |
| --- | --- | --- | --- |
| Medium | `incorrect-equality` | `_revertFor` (`status == Status.…`), `sessionAwareValue` (`source == Source.OfficialNav`) | False positive: comparisons of the contract's own enum values, which choose the custom error to revert with. No balance or amount is compared. |
| Medium | `unused-return` | `sessionAwareStatus`: `officialNav.navStatus()` | Intended. The official NAV's round ID is not part of `(value, source, updatedAt)`. |

Low: `calls-loop` (per constituent, at most 32: one `slot0`, one `observe` and one feed round, all
`staticcall`s of contracts fixed at construction, plus up to two `observations` reads only when
`observe` fails; a pool or feed that reverts becomes a status code, not a stuck loop) and `timestamp`
(the age of a pool's oldest observation against the window). Informational: `low-level-calls`
(`staticcall`, so a failing pool or feed is a status instead of a revert of `indicativeStatus()`),
`cyclomatic-complexity` (the constructor's input checks) and `missing-inheritance`.

What Slither cannot see, stated plainly: a TWAP can be moved by anyone willing to hold a pool's price
away from the market for the window, and a thin weekend pool makes that cheaper. The spot-deviation
bound and the 15% band limit how far, not whether. That is why the value is labelled indicative,
why the description says so on chain, and why nothing settles on it.
