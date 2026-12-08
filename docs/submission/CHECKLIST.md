# Submission checklist: to Thu 10 Dec 2026 (deadline Sat 12 Dec)

**Deadline: Sat 12 Dec 2026, 23:59 UTC.** The quest FAQ: the submission form must be in "by 11:59 PM
UTC on December 12, 2026"; the Official Rules (https://www.base.org/stocksmaxxing/rules) end the quest
on 12 Dec 2026. Some press (CryptoBriefing, 6 Nov 2026) said 5 Dec; the official page says 12 Dec and
wins. **Target: submit on Thu 10 Dec**, leaving two days of buffer.

What a submission is (Rules §5): a **public X post with the demo video, tagging @buildonbase**, and
the **submission form**. Testnet projects are allowed and "will not be judged less favorably".

Every deployment, key, administrator action and transaction needs the owner's explicit approval
(`AGENTS.md`, "What needs the user's approval"). Items that need it are marked **(approval)**.

## Where things stand (Tue 1 Dec 2026)

Done, and checked on the public URL:

- [x] The app is live: https://grabit-base.gana003.workers.dev (Worker `grabit-base`), with `/status`
      showing the last record, each gate and every cron.
- [x] The Base Sepolia stack: 14 contracts deployed on Mon 30 Nov from `main`
      (`onchain/deployments/base-sepolia.json`, README "Deployments"), every source an exact match on
      Sourcify and verified on Blockscout. The relayer and the keeper run.
- [x] A MAG7 NAV record every five minutes in the US session (first: 30 Nov, 09:35:05 UTC,
      `0x54de33f8…0980`); "Record matches" on Transparency.
- [x] An evidence file downloaded from `/developers` and re-checked: `npm run verify:evidence`
      answered PASS on all five checks (1 Dec, the 00:15:04 UTC record).
- [x] End to end with the team's test wallet: the deployed contracts through the app's own calldata
      (30 Nov, nine steps, 12 transactions, `onchain/rehearsal/e2e-sepolia-live.json`), and **the
      pages themselves in a browser** (1 Dec, 17 steps, 19 transactions,
      `onchain/rehearsal/e2e-sepolia-browser.json`; served by the dev server, since the deployed app
      shows this US host the region notice).
- [x] Both option desks' first epochs, as team activity (1 Dec 00:14–00:15 UTC, `npm run desk:start`):
      call epoch 1, strike $102.607220, expiry 8 Dec 00:14:23 UTC; put epoch 1, strike $98.583406,
      expiry 8 Dec 00:15:40 UTC (`onchain/rehearsal/first-epochs.json`).
- [x] The two faults that run found, fixed the same day: the desks now price an order while under one
      share is left, and the settlement record is found from the registry's state within the public
      RPC's limits (the pages' "Submit the settlement record" works on 8 Dec).
- [x] The one-click server quote can be served without a private RPC, only when two networks agree on
      every read (`AGENTS.md`, one-click section; the owner delegated the decision).
- [x] `GET /api/v1/mag7/usage` counts the team's wallets apart: everything so far is under `team`,
      `outside` is 0. **No outside usage exists yet; say so wherever usage is shown or posted.**
- [x] The repository is public, MIT licensed, CI green on `main`.

Not done, and not deployed:

- The read-only contracts for Base mainnet (`GrabitFeedNav`, two `GrabitSessionGuard`s,
  `GrabitIndexFactory`): **not deployed**; the deployer wallet holds no ETH. Until then `/indexes`
  previews an index and cannot create one.
- No Builder Code is set, so transactions carry no attribution suffix.
- The one-click buy has never been used with a real wallet and real USDC.
- No private Base RPC is set: the Worker's Base reads run on public fallbacks.

## Only the owner can do these, in order

1. **Every day, 1–10 Dec: post that day's post** (`X_THREADS.md`), with its screenshot from
   `docs/submission/screenshots/`. Open the link logged out first. Reply to other builders once a day.
2. **Now: check the live app from a browser outside the United States.** Either by hand (follow
   `/start`: connect a wallet on Base Sepolia, test ETH, demo dollars, invest, Portfolio,
   Transparency; then Borrow, Pools, Options), or with the harness:
   `E2E_PRIVATE_KEY=0x… E2E_SITE=https://grabit-base.gana003.workers.dev npm run e2e:sepolia`
   (exit 0: every step passed). From a US host it stops at the region notice, as it must.
3. **Register the project on the Base Dashboard** and get the Builder Code (Settings → Project
   Settings → Builder Code). Build with `BASE_BUILDER_CODE=<code>` and redeploy the app. **(approval)**
4. **Fund the mainnet deployer** `0xc01C41D87EC94AC2Ee4413552a13A171a151A3A4` with about 0.001 ETH on
   Base, then, on a weekday while the feeds are fresh, `npm run deploy:mainnet-readonly` in
   `onchain/` (four transactions, about $0.10; it checks every feed and Coinbase's pause registry
   first and asks for a typed confirmation). Commit `onchain/deployments/base-mainnet.json` and
   `lib/deployment-generated.ts`, add the deployer to `lib/stocks/team-wallets.ts` before it acts,
   run `npm run verify:sourcify -- --mainnet`, rebuild and redeploy the app, and fill the README
   table and `FORM.md`. **(approval: real gas)**
5. **Set a private Base endpoint**: `npx wrangler secret put BASE_MAINNET_RPC_URL --name grabit-base`
   (a CDP or Alchemy Base node). The Worker's Base reads stop depending on public fallbacks, and the
   one-click quote stops using third parties at all. **(approval)**
6. **Your own first one-click order at the $1 minimum**, in the US session, from outside the United
   States (`AGENTS.md`, "Not yet done, the owner's"): check the wallet shows the exact approval, the
   c-tokens arrive and Portfolio shows them. Then remove "has not yet been used with a real wallet"
   from Risks (`/limitations`) and the README. **(approval: real funds)**
7. **Done on 8 Dec: both first epochs are settled** (records submitted 09:21 UTC, `settle()` 11:25 UTC;
   calls out of the money, pay 0; puts in the money, pay $4.189714; settlement NAV $95.790263; hashes
   in `onchain/rehearsal/first-epochs.json` under `settled`). How it was done, for the next epochs —
   `npm run desk:settle`, twice: from about 00:25 UTC (it
   submits each desk's settlement record, the first NAV record at or after the expiries of 00:14:23
   and 00:15:40 UTC, and exits 2 saying when `settle()` opens), and again two hours later, from about
   02:30 UTC (it calls `settle()` on both desks and exits 0; any later time works). If no record
   lands before the 01:00 UTC close, run it after 09:00 UTC instead: the epochs wait for the first
   record of the next session, which is the rule. It needs no privileged key, only a wallet with a
   little Base Sepolia test ETH (`E2E_PRIVATE_KEY`, from `onchain/.env.e2e` or the environment).
   A run is also scheduled automatically for 8 Dec 09:20 UTC as a backstop; check afterwards.
   `npm run desk:status` shows both desks at any time. Then claim on the Options pages, and start
   the second epochs with `npm run desk:start` if wanted (team activity).
8. **Sat 5 – Wed 9 Dec: record the video** (`DEMO_SCRIPT.md`): the weekend shots on Sat 5 Dec, the
   in-session shots on a weekday; edit the 2:30–3:00 video and the 60-second cut; upload to Loom;
   check it plays logged out.
9. **Wed 9 Dec: fill `FORM.md`** (team, video URL, usage figures outside the team's wallets with the
   time read, Builder Code, mainnet links if deployed). Run `npm test`, `cd onchain && npm test`,
   `cd relayer && npm test`; CI green. No risky changes after Wed 9 Dec.
10. **Thu 10 Dec: publish the submission post** on X with the video, tagging @buildonbase; pin it;
    **submit the form** the same day. Save a copy of the submitted form.
11. **Throughout:** keep test ETH in the relayer (`0x96f8…7e8B`), the keeper (`0xD99f…F129`) and the
    faucet (`0x6b21…3233`); look at `/status` once a day.

Optional: Basescan's own verification (its upload form with the files of `npm run verify:export`, or
`ETHERSCAN_API_KEY` and `npm run verify:sepolia`); Sourcify and Blockscout already hold every source.

## How judging is weighted

- **Reported by Base's official X rules post** (https://x.com/base/status/2118282398022479974; X
  does not serve it to plain readers, so this rests on search results and press, CryptoBriefing
  6 Nov 2026): **50% traction** (real usage, verified on chain), **25% product** (utility,
  creativity, execution), **25% build in public** (dated progress posts and community growth).
- **The web rules** (§7): criteria are "weighted equally unless the Quest Page sets different
  weights"; **the quest page sets none**.
- So plan for the X post's 50/25/25, and make sure nothing depends on it: product quality and a
  dated build-in-public record count under either reading.

## Rules to keep in front of us

- **§13: disqualification for "manipulating engagement or traction metrics".** The team's wallets are
  listed in `lib/stocks/team-wallets.ts` and counted apart by `GET /api/v1/mag7/usage` and the
  "Usage since launch" panel. Any demo activity the team creates (deploy seeding, the end-to-end
  runs, the desks' first epochs, the first index, the video's invest) is **team activity**: say so
  wherever it is shown or posted, and never count it as usage. Never ask anyone to transact only to
  raise a number; no paid or incentivised transactions, no bots, no wallets made to look like users.
- **§6: pre-existing code is allowed** if the form "clearly describes what was built during the Quest
  Period" (`FORM.md`, "What was built during the quest period"). The project must comply with
  securities, lending, derivatives, prediction-market and sanctions laws; must not misrepresent a
  relationship with the Sponsor, Partners, issuers or public companies; must not claim rights the
  asset does not give (`docs/COMPLIANCE.md`, `tests/compliance.test.mjs`).
- **FAQ: "projects that enable trading for US users are not eligible".** The geoblock covers every
  transacting path (`docs/COMPLIANCE.md`, "US geoblock").

## Traction: what counts and what does not

On-chain traction means transactions other people send to our contracts. An `eth_call` read of our
feeds leaves no trace on chain, so integrators who only read count for the story, not the number; a
contract that reads the feed inside its own transaction does leave a trace. Report only what the
usage endpoint shows for wallets outside the team's. On 1 Dec 2026 that is zero.

Honest ways to earn it before 10 Dec: the `/start` link in every post and reply; asking builders
outside the United States to try the testnet flow and say what broke; offering the session guard's
address and the README snippets to protocols on Base that settle against a Coinbase NAV feed
(`X_THREADS.md`, "Community growth").

## Day by day

### Sat 28 – Mon 30 Nov (done)

- [x] Compliance copy audit, CI, the OracleRegistry pause check, the submission docs.
- [x] The repository made public: https://github.com/mycyi1994-hash/BASEHACK.
- [x] `npm run rehearse` in `onchain/`; the keys created and funded with Base Sepolia ETH; the
      relayer's D1 database. **(approved)**
- [x] `npm run deploy:sepolia` on Mon 30 Nov, 09:32 UTC, fresh from `main`; sources verified; the app
      Worker, the relayer and the keeper built from a clean tree and deployed; every page and cron
      checked on the public URL. **(approved)**
- [x] Every team wallet in `lib/stocks/team-wallets.ts` before it acted (administrator, relayer,
      keeper, faucet, the end-to-end test wallet).

### Tue 1 Dec

- [x] The desks' first epochs started; the final QA pass merged and deployed (this list's "Where
      things stand").
- [ ] Post "live on Base Sepolia". Owner's items 2 to 5 above, as early as possible: each makes the
      following days' posts and the video stronger.

### Wed 2 – Fri 4 Dec

- [ ] Post each day (verified source; the app clicked end to end; the security review).
- [ ] Owner's item 6 (first one-click order) once items 4 and 5 are done.
- [ ] If the mainnet contracts are deployed: create the first index through `/indexes` with a team
      wallet, labelled team activity, then invite others to create theirs. **(approval: real gas)**

### Sat 5 – Sun 6 Dec

- [ ] Sat: record the weekend shots (the "Frozen for …" tile, the frozen-feed gauge with the weekend
      indicative value, the closed-market pool fee). Post "one recorded weekend".
- [ ] Sun: post "when is a stock feed live?".

### Mon 7 Dec

- [ ] After 09:05 UTC: watch the first record after the weekend land and the keeper re-centre the v4
      pool; recapture the home tiles; post (check on the day).
- [ ] Record the in-session shots.

### Tue 8 Dec

- [ ] `npm run desk:settle` twice (owner's item 7). Recapture `/options`; post (check on the day).

### Wed 9 Dec: freeze

- [ ] Post "what we learned". Edit the video. Fill `FORM.md`. Run the three suites; CI green.
- [ ] No risky changes after today. Hotfixes only, each checked on the public URL.

### Thu 10 Dec: post and submit (target)

- [ ] Publish the submission post on X with the video, tagging @buildonbase. Pin it.
- [ ] Submit the official form (paste from `FORM.md`). It must clearly describe what was built during
      the quest period (§6). Save a copy or screenshot of the submitted form.

### Fri 11 – Sat 12 Dec: buffer

- [ ] Fix anything the submission check found; nothing new.
- [ ] Sat 12 Dec, before 23:59 UTC: confirm the form was received and the X post is public.

## After submission (judging window)

- [ ] Keep the app Worker, the relayer, the keeper and the crons running. Do not let the relayer,
      the keeper or the faucet run out of Base Sepolia ETH.
- [ ] Check the public URL, `/start`, `/status`, Transparency and `/api/health` every day.
- [ ] Settle each week's option epochs (`npm run desk:settle`) if new ones were started.
- [ ] No risky deploys. Any hotfix: a clean build, the three test suites, then a check on the
      public URL.
- [ ] Keep every link in the form working (app, repository, video, X post, Basescan).
- [ ] Keep posting progress, facts only, with team activity labelled.
- [ ] Answer judges' and users' questions on X within a day.
