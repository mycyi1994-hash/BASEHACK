# Submission checklist: 28 Nov – 12 Dec 2026

Target: **submit on Sat 5 Dec**. Hard deadline: **Sat 12 Dec 2026** (23:59 UTC per
`docs/BASE_PLAN.md`; confirm the exact time and time zone on https://www.base.org/stocksmaxxing/rules).

> **Flag: the end date.** The quest period is 5 Nov – 12 Dec 2026 by our reading, but some press
> said 5 Dec. Re-read the Official Rules before 1 Dec. If 5 Dec is the deadline, the target below
> already meets it; move every "buffer" item before it.

Every deployment, key, administrator action and transaction needs the owner's explicit approval
(`AGENTS.md`, "What needs the user's approval"). Items that need it are marked **(approval)**.

## What judging rewards (as reported; confirm in the rules)

- 50% traction verified on chain: transactions other people send to our contracts.
- 25% product.
- 25% building in public, plus a community-voted build-in-public award.

On-chain traction means transactions. An `eth_call` read of our feeds leaves no trace on chain, so
integrators who only read count for the story, not the number. A contract that reads the feed
inside its own transaction does leave a trace.

## Sat 28 Nov (today)

- [ ] Merge the submission docs and the README. Run `npm test`.
- [ ] Post the launch thread (`X_THREADS.md`, 1/7–7/7). No usage claims.
- [ ] Register the project on the Base Dashboard and get the Builder Code (Settings → Project
      Settings → Builder Code). Set `BASE_BUILDER_CODE` for the deploy. **(approval)**
- [ ] Decide the mainnet footprint (`docs/BASE_PLAN.md` §7): `GrabitFeedNav`, `GrabitSessionGuard`
      and `GrabitIndexFactory` on Base mainnet, read-only, real gas. **(approval)**
- [ ] Note the times for the closed-market demo shots (a Saturday) and the in-session shots.

## Sun 29 Nov: deploy rehearsal

- [ ] Rehearse every deploy script on a fork (`npm run fork:v4`, `fork:range`, `fork:feed-nav`,
      `fork:index-factory` in `onchain/`).
- [ ] Create the keys (administrator, relayer, keeper, faucet) and fund them with Base Sepolia ETH.
      Never print or commit a key. **(approval)**
- [ ] Create the relayer's D1 database (`relayer/README.md`). **(approval)**
- [ ] Post Day 1 (session guard tests).

## Mon 30 Nov: deploy day (Base Sepolia)

- [ ] Deploy the registry, dUSD, fund, NAV feed, pool, arbitrage, lending market, v4 hook and range
      hook (each with the session guard), and the call desk (`npm run deploy*` in `onchain/`).
      **(approval)**
- [ ] Verify each on Basescan (`npm run verify:export`).
- [ ] Record every address and block in `lib/deployment.ts` from the deploy output, never by hand.
- [ ] Build from a clean tree and deploy the app Worker, the relayer and the keeper
      (`AGENTS.md`, "Deploying"). **(approval)**
- [ ] Check Markets, Pools, MAG7, Borrow, Transparency, Portfolio and the legacy redirects on the
      public URL. Confirm each cron runs in the Worker's logs.
- [ ] Fill the README deployments table and every `FILL AFTER DEPLOY` marker in `docs/submission/`.
- [ ] Post Day 2 (after deploy).

## Tue 1 Dec: first record, mainnet contracts

- [ ] Confirm the first MAG7 NAV record during the US session and the browser checks on
      Transparency.
- [ ] Download an evidence file and run `npm run verify:evidence -- <file>`.
- [ ] Deploy the mainnet read-only contracts if approved, and pin the session guard and the index
      factory (address and block) in `lib/deployment.ts`. **(approval)**
- [ ] Post Day 3 (after deploy).

## Wed 2 Dec: traction outreach

- [ ] Post Day 4 (integrator snippet).
- [ ] Contact Base builders working on lending, perps or vaults over tokenized stocks. Offer the
      feed and guard addresses and the README snippets. Ask non-US builders only.
- [ ] Ask non-US community members to try the testnet flow: claim dUSD, invest in MAG7, swap on
      the v4 pool, deposit in the call desk. Share `/start`.
- [ ] Check that `GET /api/v1/mag7/usage` counts the team's wallets apart, and that every team
      wallet is listed in `lib/stocks/team-wallets.ts`, so reported usage is other people's only.

## Thu 3 Dec: first index, first epoch, weekday shots

- [ ] Create the first index on Base mainnet through `/indexes` with a team wallet (team usage,
      label it so), then invite others to create theirs. **(approval: real gas)**
- [ ] Deposit MAG7 in the call desk and start the first epoch while the NAV is under an hour old.
      **(approval)**
- [ ] Record the in-session shots (`DEMO_SCRIPT.md`): a fresh record, Transparency checks, an
      invest, the index creation.
- [ ] Post Day 5 (first index, after deploy).

## Fri 4 Dec: freeze and draft

- [ ] Post Day 6 (first epoch, after deploy).
- [ ] Fill `FORM.md`: links, team, commit hashes of the docs commits.
- [ ] Run `npm test`, `cd onchain && npx hardhat test`, `cd relayer && npm test`; update the counts
      in the README if they changed.
- [ ] No risky changes after today. Hotfixes only, each checked on the public URL.

## Sat 5 Dec: record, post, submit (target)

- [ ] Record the weekend shots: the frozen-feed gauge and the closed-market pool fee.
- [ ] Edit the 2:30–3:00 video and the 60-second cut. Upload to Loom; check it plays logged out.
- [ ] Publish the submission post on X with the video, tagging @buildonbase. Pin it.
- [ ] Submit the official form. Paste from `FORM.md`. It must clearly describe what was built
      during the quest period (Rules §6(2)). Save a copy or screenshot of the submitted form.
- [ ] Post Day 7.

## Sun 6 – Fri 11 Dec: buffer and traction

- [ ] Mon 7 Dec: watch the first record after the weekend re-centre the v4 pool. Post Day 8.
- [ ] Keep posting progress every day or two; reply to every question.
- [ ] Follow up with every integrator contacted. Report only what happened on chain.
- [ ] Check the NAV cron's outcome, the relayer settlements (`GET /api/operations/status`) and the
      test ETH faucet balance each day.
- [ ] If the first epoch expires (7 days after its start), submit the settlement record and call
      `settle()` once a record at or after expiry exists. **(approval)**

## Sat 12 Dec: hard deadline

- [ ] Nothing new. Confirm the form was received and the X post is public.

## After submission (judging window)

- [ ] Keep the app Worker, the relayer, the keeper and the crons running. Do not let the relayer or
      faucet run out of Base Sepolia ETH.
- [ ] Check the public URL, `/start`, Transparency and `/api/health` every day.
- [ ] No risky deploys. Any hotfix: a clean build, the three test suites, then a check on the
      public URL.
- [ ] Keep every link in the form working (app, repository, video, X post, Basescan).
- [ ] Keep posting for the community-voted award, with facts only.
- [ ] Answer judges' and users' questions on X within a day.
