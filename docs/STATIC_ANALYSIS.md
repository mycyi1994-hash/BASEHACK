# Static analysis

`npm run analyze` in `onchain/` runs Slither on every contract in `contracts/` (`onchain/scripts/slither.sh`).
This page records the triage of the High and Medium findings on the contracts added since the script
was written; a finding fixed in the code is not listed.

## GrabitSessionGuard

Slither 0.11 on 28 Nov 2026, `--optimize --optimize-runs 200 --evm-version cancun`.

| Impact | Detector | Where | Triage |
| --- | --- | --- | --- |
| High | `weak-prng` | `(day + 4) % 7`, `local % DAY` | False positive. The modulo is calendar arithmetic (the weekday and the minute of the day), not randomness; nothing is drawn from `block.timestamp`. |
| Medium | `divide-before-multiply` | `_days`, `_civil` | Intended. These are Howard Hinnant's `days_from_civil` and `civil_from_days`, whose integer divisions (eras of 400 years, 5-month groups) are the algorithm. The tests check every hour of 2026 and 2027 against the app's `Intl`-based calendar. |
| Medium | `incorrect-equality` | `_isHoliday`, `_nextOpen` | Intended. A holiday is an exact day number; `ahead == 0` is the loop's first day. No balance or amount is compared. |

Low and informational findings: `timestamp` (the guard is about the time; that is its purpose).

## SessionAwareConsumer (example)

| Impact | Detector | Where | Triage |
| --- | --- | --- | --- |
| Medium | `unused-return` | `latestRoundData()`, `sessionStatus()` | Intended. Only the answer and `updatedAt` of the round, and the state and next open of the session, are needed; the rest is destructured away. |
