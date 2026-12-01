# Submission checklist: 28 Nov – 12 Dec 2026

**Deadline: Sat 12 Dec 2026, 23:59 UTC.** The quest FAQ: the submission form must be in "by 11:59 PM
UTC on December 12, 2026"; the Official Rules (https://www.base.org/stocksmaxxing/rules) end the quest
on 12 Dec 2026. Some press (CryptoBriefing, 6 Nov 2026) said 5 Dec; the official page says 12 Dec and
wins. **Target: submit on Thu 10 Dec**, leaving two days of buffer.

What a submission is (Rules §5): a **public X post with the demo video, tagging @buildonbase**, and
the **submission form**. Testnet projects are allowed and "will not be judged less favorably".

Every deployment, key, administrator action and transaction needs the owner's explicit approval
(`AGENTS.md`, "What needs the user's approval"). Items that need it are marked **(approval)**.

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
  "Usage since launch" panel. Any demo activity the team creates (deploy seeding, the first index,
  the first call desk epoch, the video's invest) is **team activity**: say so wherever it is shown or
  posted, and never count it as usage. Never ask anyone to transact only to raise a number; no paid
  or incentivised transactions, no bots, no wallets made to look like users.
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
usage endpoint shows for wallets outside the team's.

## Sat 28 Nov (today)

- [x] Compliance copy audit, CI, the OracleRegistry pause check, these docs. Run the three suites.
- [ ] Register the project on the Base Dashboard and get the Builder Code (Settings → Project
      Settings → Builder Code). Set `BASE_BUILDER_CODE` for the deploy. **(approval)**
- [ ] Decide the mainnet footprint (`docs/BASE_PLAN.md` §7): `GrabitFeedNav`, `GrabitSessionGuard`
      and `GrabitIndexFactory` on Base mainnet, read-only, real gas. **(approval)**
- [x] Make the repository public (the X posts link its commits): https://github.com/mycyi1994-hash/BASEHACK.

## Sun 29 Nov

- [ ] Post the Sun 29 Nov post (`X_THREADS.md`, ready now).
- [x] `npm run rehearse` in `onchain/` (no keys, nothing broadcast).
- [x] Create the keys (administrator, relayer, keeper, faucet) and fund them with Base Sepolia ETH.
      Never print or commit a key. **(approval)**
- [x] Create the relayer's D1 database (`relayer/README.md`). **(approval)**

## Mon 30 Nov – Wed 2 Dec: deploy (Base Sepolia, then the mainnet read-only set)

- [ ] Post Mon 30 Nov, Tue 1 Dec and Wed 2 Dec (`X_THREADS.md`).
- [x] `npm run deploy:sepolia` in `onchain/` on a weekday in the US session: done Mon 30 Nov 2026,
      09:32 UTC, fresh from `main` (14 contracts, `onchain/deployments/base-sepolia.json`). **(approval)**
- [x] Verify the sources: all 14 an exact match on Sourcify and verified on Blockscout, without a key
      (`npm run verify:sourcify`, `onchain/deployments/verification/base-sepolia/README.md`).
- [ ] Basescan's own verification (optional): its upload form with the files of `npm run
      verify:export`, or `ETHERSCAN_API_KEY` and `npm run verify:sepolia`.
- [x] Build from a clean tree and deploy the app Worker, the relayer and the keeper
      (`AGENTS.md`, "Deploying"). **(approval)**
- [x] Check the home page (`/`), `/weekend`, `/primitives`, Pools, MAG7, Borrow, Transparency, Portfolio, `/start` and the legacy redirects
      on the public URL. Confirm each cron runs in the Worker's logs. (30 Nov: every cron beating on
      `/status`, two NAV cycles watched, the keeper re-pegging the v4 pool.)
- [x] `npm run e2e:sepolia` on the live deployment with the team's test wallet: API-only, nine steps
      and 12 transactions (`onchain/rehearsal/e2e-sepolia-live.json`).
- [ ] The same in the **browser mode from a machine outside the United States** (from a US host it
      stops at the region notice): the pages' transacting flows are not yet exercised.
- [ ] `npm run deploy:mainnet-readonly` if approved (weekday, feeds fresh, no MAG7 token paused in
      Coinbase's OracleRegistry: the pre-flight checks it). It waits for the owner: the deployer
      `0xc01C41D87EC94AC2Ee4413552a13A171a151A3A4` must hold about 0.001 ETH on Base. **(approval)**
- [ ] Set the app Worker's secret `BASE_MAINNET_RPC_URL` to a private Base endpoint (`npx wrangler
      secret put BASE_MAINNET_RPC_URL --name grabit-base`): until then Base's own RPC refuses the
      Worker most of the time and the one-click server quote answers 503. **(approval)**
- [ ] The owner's own first one-click order at the $1 minimum, in the US session, from outside the
      United States (`AGENTS.md`, "Not yet done, the owner's"), after the private RPC is set. **(approval)**
- [x] Fill the README deployments table and the `FILL AFTER DEPLOY` markers in `docs/submission/`
      (Base Sepolia; the Base mainnet link in `FORM.md` waits for that deploy).
- [x] Add every team wallet (administrator, relayer, keeper, faucet from the pins; the end-to-end
      test wallet by address) to `lib/stocks/team-wallets.ts` before any traction is reported. Add the
      mainnet deployer and any other wallet the team uses before it acts.

## Thu 3 – Mon 7 Dec: first activity, outreach, weekend shots

- [ ] Post Thu 3 Dec to Mon 7 Dec (`X_THREADS.md`; the Fri, Sat and Mon posts wait for the deploy).
- [x] Confirm the first MAG7 NAV record in the US session and the browser checks on Transparency
      (30 Nov, 09:35:05 UTC, `0x54de33f8…0980`; "Record matches" on Transparency).
- [ ] Download an evidence file and run `npm run verify:evidence -- <file>`.
- [x] Start the first call desk epoch, and the first put desk epoch, as team activity; label it.
      Done Tue 1 Dec 2026, 00:14–00:15 UTC (Mon 19:14 New York, in session), with `npm run desk:start`
      from the team's test wallet (the owner delegated the decision): call epoch 1, strike $102.607220,
      expiry 8 Dec 00:14:23 UTC, 0.5 MAG7 deposited and 0.1 MAG7 of calls bought at $0.890106 a share;
      put epoch 1, strike $98.583406, expiry 8 Dec 00:15:40 UTC, $200 of collateral and puts on
      0.5 MAG7 bought at $0.811895 a share. Every premium equals the app's recomputation to the micro
      (`onchain/rehearsal/first-epochs.json`).
- [ ] Before 8 Dec (app change and deploy, **approval**): the calls page shows no "One call now" price
      and cannot price an order while under 1 MAG7 is left in an epoch (0.4 MAG7 is left in epoch 1),
      and the pages' "Submit the settlement record" lookup fails on the public Base Sepolia RPC
      (`onchain/rehearsal/first-epochs.json`, `findings`). `npm run desk:settle` does not depend on either.
- [ ] Sat 5 Dec: record the weekend shots (the frozen-feed gauge, the closed-market pool fee).
- [ ] Mon 7 Dec: watch the first record after the weekend re-centre the v4 pool.
- [ ] Outreach (`X_THREADS.md`, "Community growth"): Base builders working on lending, perps or
      vaults over tokenized stocks; offer the feed and guard addresses and the README snippets. Non-US
      builders only.
- [x] Check that `GET /api/v1/mag7/usage` counts the team's wallets apart (30 Nov: the deploy's
      seeding, the keeper's arbitrage and the end-to-end run are all under `team`; `outside` is 0).

## Tue 8 – Wed 9 Dec: freeze and draft

- [ ] **8 Dec: settle the first epochs — command `npm run desk:settle`**, twice: once from about
      00:25 UTC on Tue 8 Dec (it submits each desk's settlement record, the first NAV record at or
      after the expiries of 00:14:23 and 00:15:40 UTC, and exits 2 saying when `settle()` opens), and
      again two hours after that submission, from about 02:30 UTC (it calls `settle()` on both desks
      and exits 0; any later time works). Anyone can do both steps: it needs no privileged key, only
      a wallet with a little Base Sepolia test ETH (the script reads `E2E_PRIVATE_KEY` from
      `onchain/.env.e2e`, or from the environment). `npm run desk:status` shows both desks at any time.
      Then claim on the Options pages and screenshot the settled epochs for the video.
- [ ] Create the first index on Base mainnet through `/indexes` with a team wallet, labelled team
      activity, then invite others to create theirs. **(approval: real gas)**
- [ ] Record the in-session shots (`DEMO_SCRIPT.md`). Edit the 2:30–3:00 video and the 60-second
      cut; upload to Loom; check it plays logged out.
- [ ] Fill `FORM.md`: links, team, the commit hashes of the docs commits.
- [ ] Run `npm test`, `cd onchain && npm test`, `cd relayer && npm test`; CI green; update
      the counts in the README if they changed.
- [ ] No risky changes after Wed 9 Dec. Hotfixes only, each checked on the public URL.

## Thu 10 Dec: post and submit (target)

- [ ] Publish the submission post on X with the video, tagging @buildonbase (`X_THREADS.md`,
      Thu 10 Dec). Pin it.
- [ ] Submit the official form (paste from `FORM.md`). It must clearly describe what was built during
      the quest period (§6). Save a copy or screenshot of the submitted form.

## Fri 11 – Sat 12 Dec: buffer

- [ ] Fix anything the submission check found; nothing new.
- [ ] Sat 12 Dec, before 23:59 UTC: confirm the form was received and the X post is public.

## After submission (judging window)

- [ ] Keep the app Worker, the relayer, the keeper and the crons running. Do not let the relayer or
      faucet run out of Base Sepolia ETH.
- [ ] Check the public URL, `/start`, Transparency and `/api/health` every day.
- [ ] No risky deploys. Any hotfix: a clean build, the three test suites, then a check on the
      public URL.
- [ ] Keep every link in the form working (app, repository, video, X post, Basescan).
- [ ] Keep posting progress, facts only, with team activity labelled.
- [ ] Answer judges' and users' questions on X within a day.
