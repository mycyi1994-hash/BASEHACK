# Build-in-public plan on X: Tue 1 Dec – Thu 10 Dec 2026

Base's official X rules post (https://x.com/base/status/2118282398022479974) is reported to weight
judging 25% on building in public: dated progress posts and community growth. Every post below is
dated, at most 280 characters counted as typed (links included at full length; X counts each link as
23, so the real count is lower), and says only what is true on its date. Rules for every post:

- Facts only. No users, volume, integrations or partners that do not exist. Basegate is independent:
  "reads Coinbase's NAV feeds", never "with" or "powered by" Coinbase, Base or Chainlink.
- **What is true on 1 Dec 2026:** the Base Sepolia stack is deployed since Mon 30 Nov (14 contracts,
  every source an exact match on Sourcify and verified on Blockscout); the app is live at
  https://grabit-base.gana003.workers.dev and records a MAG7 NAV every five minutes while the US
  session is open; both option desks' first epochs started on 1 Dec and expire on 8 Dec. The
  read-only contracts meant for Base mainnet are **not deployed**: say "not deployed yet" of them
  until they are.
- Demo funds: wherever a post mentions investing, trading, pools, loans or options, it says "demo
  funds, no value" and "not for U.S. persons". No post speaks of returns, yield or income.
- Team activity is labelled as team activity (Official Rules §13; see "Traction" in `CHECKLIST.md`).
  Every transaction so far is the team's.
- Each post carries one real link: a page of the live app, or the commit it describes
  (`https://github.com/mycyi1994-hash/BASEHACK/commit/<sha>`; the repository is public). Open the
  link in a logged-out browser before posting.
- Screenshots are in `docs/submission/screenshots/`, captured on 1 Dec 2026 after the US close
  (01:05 UTC, so they show the weeknight state): `status`, `permissions`, `weekend` and `start` from
  the live app; `home-right-now`, `primitives` and `options` from that day's release build, read from
  the same chains, just before it was deployed; `e2e-run` and `rpc-limits` are the run's and the
  fixture's own text. Recapture from the live URL on the day of each post: a fresh capture is better
  than a dated one, and two posts say so.
- A post marked **check on the day** describes something that has to have happened; if it has not,
  post the alternative given, never the claim.
- Recount any post you edit: `python3 -c "import sys; print(len(sys.stdin.read().strip()))" < post.txt`.
  The counts below are of the text between the quote marks, as typed.

## The posts

**Tue 1 Dec: live on Base Sepolia** (274 characters)

> Basegate is live on Base Sepolia: 14 contracts, and a MAG7 basket NAV recorded on chain every 5 minutes while the US market is open. The status page shows the last record, every pricing gate and every cron.
>
> Demo funds, no value.
> https://grabit-base.gana003.workers.dev/status

Screenshot: `docs/submission/screenshots/status.png`.

**Wed 2 Dec: verified source** (256 characters)

> All 14 Basegate contracts on Base Sepolia have verified source: an exact match on Sourcify and verified on Blockscout, with no API key. Addresses are written by the deploy script, never typed by hand.
> https://github.com/mycyi1994-hash/BASEHACK/commit/9e0d546

Screenshot: `docs/submission/screenshots/permissions.png` (every contract with its address and keys).

**Thu 3 Dec: the app, clicked end to end** (280 characters)

> A script clicked our testnet app end to end: connect, invest, redeem, borrow, add liquidity, buy a put and a call. 17 steps, 19 transactions, every receipt read. Our test wallet. Demo funds, no value. Not for U.S. persons.
> https://github.com/mycyi1994-hash/BASEHACK/commit/394c101

Screenshot: `docs/submission/screenshots/e2e-run.png` (the run's own output).

**Fri 4 Dec: our own security review** (280 characters)

> We reviewed our contracts as an attacker would. Not an audit. 3 Medium findings, each fixed with a test that failed first: a record dated ahead of the chain, an option settled on a later record, interest on a dust deposit.
> https://github.com/mycyi1994-hash/BASEHACK/commit/43caebd

Screenshot: `docs/submission/screenshots/permissions.png`.

**Sat 5 Dec: one recorded weekend** (268 characters)

> One weekend, recorded: Coinbase's NAV feeds for tokenized stocks on Base last moved on Friday. On Saturday NVDAc's Aerodrome pool was 0.90% below its feed, on Sunday 1.30% above. The feed showed none of it. Stop by stop:
> https://grabit-base.gana003.workers.dev/weekend

Screenshot: `docs/submission/screenshots/weekend.png`. Add a fresh capture of the home page's
"Right now" tiles from that Saturday ("Closed · weekend", "Frozen for …").

**Sun 6 Dec: when is a stock feed live?** (275 characters)

> When is a stock feed live? We read 1,941 rounds of 7 Coinbase NAV feeds on Base: all fall between Sun 20:00 and Fri 20:00 New York, nights included. So our session guard has two modes: US trading hours, or feed hours.
> https://github.com/mycyi1994-hash/BASEHACK/commit/98a13fe

Screenshot: `docs/submission/screenshots/primitives.png`.

**Mon 7 Dec: the session, read from a contract (check on the day)** (246 characters)

> Monday open. Our session guard on Base Sepolia says the US session is open, the app's calendar says the same, and the first MAG7 NAV record after the weekend is on chain. The home page reads all three live.
> https://grabit-base.gana003.workers.dev

Screenshot: recapture `docs/submission/screenshots/home-right-now.png` after 09:05 UTC that Monday.
Check first: the session tile says "Open" and "The app's calendar says the same", and `/status`
shows a record of that morning. If no record has landed, post the session line alone and say so.

**Tue 8 Dec: the first option epochs settle (check on the day)** (276 characters)

> Our first option epochs on Base Sepolia expired today. Each settles on the first NAV record at or after expiry; no other is accepted. Strikes: calls $102.61, puts $98.58. Team wallets, demo funds, no value. Not for U.S. persons.
> https://grabit-base.gana003.workers.dev/options

Post after `npm run desk:settle` has submitted both settlement records (from about 00:25 UTC; the
second run, from about 02:30 UTC, calls `settle()`). If no record lands before the 01:00 UTC close,
the epochs wait for the first record after 09:00 UTC: post then, and say they waited for the open,
which is the rule working. Screenshot: recapture `docs/submission/screenshots/options.png` once the
epochs show as settled.

**Wed 9 Dec: what we learned** (276 characters)

> Building on tokenized stocks on Base, we learned:
> - public RPCs prune old headers and cap eth_getLogs at 200 blocks: read state, not logs
> - one RPC can lie: a quote real funds follow needs two networks to agree exactly
> https://github.com/mycyi1994-hash/BASEHACK/commit/4789620

Screenshot: `docs/submission/screenshots/rpc-limits.png` (the two refusals, as recorded).

**Thu 10 Dec: the submission post (with the video)** (280 characters with a 59-character Loom share link; if the link is longer, drop "Session guard, basket NAV feed, weekend pools.")

> Basegate for @buildonbase Stocks Maxxing Season: programmable stock markets on Base, built to stay correct when the oracle sleeps. Session guard, basket NAV feed, weekend pools. Demo funds, no value. Not for U.S. persons.
>
> <Loom URL>

Attach the 60-second cut (`DEMO_SCRIPT.md`). Pin it. Reply to it with
https://grabit-base.gana003.workers.dev/start and the repository link. This is the public X post the
Official Rules §5 require; submit the form the same day (`CHECKLIST.md`). Screenshot:
`docs/submission/screenshots/start.png` (for the reply).

## If the Base mainnet read-only contracts are deployed before 10 Dec

Only then, and with the real addresses from `onchain/deployments/base-mainnet.json` (insert it on any
free day, or as a reply to the Sunday post):

> GrabitFeedNav, two session guards and the index factory are on Base: read-only contracts that hold nothing. A basket NAV from Coinbase's feeds as a Chainlink-style feed, with no owner.
> <Basescan link>

## Community growth (honest actions only)

Do:

- **Reply to other builders' posts in the quest** with something specific: a question about their
  design, a bug or a doc link. One useful reply a day, not a link drop.
- **Share the Session Guard for others to use.** Post the two Solidity snippets from the README
  ("For integrators") as an image, and offer to review any Base protocol that settles against a
  Coinbase NAV feed. The Base Sepolia guard's address is in the README's deployments table; reads
  cost nothing.
- **Post in partner and community channels** (the Base builders' Telegram and Discord groups, the
  quest's channels) once a week with what shipped, the `/start` link and a question, following each
  group's rules. Ask people outside the United States to try the testnet flow and tell us what broke.
- **Answer every reply within a day.** If someone finds a problem, fix it in public and link the
  commit.
- **Write down what was hard** (the Wednesday post) and name the documentation that helped.

Never: buy followers, likes or reposts; join engagement pods or "like for like" groups; run giveaways
for follows; create or use fake or sock-puppet accounts; ask friends to transact only to raise the
usage figure; post usage without saying whose it is. The Official Rules §13 disqualify "manipulating
engagement or traction metrics".
