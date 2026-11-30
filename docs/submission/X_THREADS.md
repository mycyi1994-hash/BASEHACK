# Build-in-public plan on X: Sun 29 Nov – Thu 10 Dec 2026

Base's official X rules post (https://x.com/base/status/2118282398022479974) is reported to weight
judging 25% on building in public: dated progress posts and community growth. Every post below is
dated, at most 280 characters counted as typed (links included at full length; X counts each link as
23, so the real count is lower), and says only what is true on its date. Rules for every post:

- Facts only. No users, volume, integrations or partners that do not exist. Grabit is independent:
  "reads Coinbase's NAV feeds", never "with" or "powered by" Coinbase, Base or Chainlink.
- The Base Sepolia stack is deployed since Mon 30 Nov 2026 (README, "Deployments"); the Base mainnet
  read-only contracts are not. Say "not deployed yet" of anything until it is. Posts marked **after deploy** wait for the deployment they
  describe and carry the real address or transaction from the deploy output. If a deploy slips, post
  the slip plainly instead and move the post.
- Team activity is labelled as team activity (Official Rules §13; see "Traction" in `CHECKLIST.md`).
- Each post links the commit it describes: `https://github.com/mycyi1994-hash/BASEHACK/commit/<sha>`.
  The links resolve once the repository is public; check one in a logged-out browser before posting.
- Screenshots come from `outputs/screenshots/`, which holds today: `1-dex-nav-gauge.png`,
  `2-wallet-picker.png`, `3-geoblock-invest-panel.png`, `4-builder-code-config.png`,
  `5-indexes-builder.png`, `6-index-detail.png`, `7-weekend-pools.png`. Posts that need a new
  capture say so.
- Recount any post you edit: `python3 -c "import sys; print(len(sys.stdin.read().strip()))" < post.txt`.

## Ready to post now (true on 28 Nov 2026)

**Sun 29 Nov: the frozen feed** (266 characters)

> Sunday on Base: Coinbase's NAV feeds for tokenized stocks hold Friday's close, while Aerodrome pools trade on.
>
> We built a gauge of each stock's pool price vs its feed, labelled frozen off-hours. Open source:
> https://github.com/mycyi1994-hash/BASEHACK/commit/aa4d1f4

Screenshot: `outputs/screenshots/1-dex-nav-gauge.png`.

**Mon 30 Nov: the US session on chain** (277 characters)

> GrabitSessionGuard wraps any Chainlink feed and computes the US session on chain: Mon–Fri 04:00–20:00 NY, DST, NYSE holidays.
>
> Our v4 hooks use it: while closed, swaps away from the last NAV pay 1%→5%. Not deployed yet.
> https://github.com/mycyi1994-hash/BASEHACK/commit/93ec83e

Screenshot: `outputs/screenshots/7-weekend-pools.png`.

**Tue 1 Dec: build your own index** (276 characters)

> Build your own index of Coinbase tokenized stocks: pick 1–10 of 13, set weights; the preview prices it from their NAV feeds.
>
> GrabitIndexFactory gives each index its own Chainlink-style feed. Fork-tested, not deployed.
> https://github.com/mycyi1994-hash/BASEHACK/commit/1943625

Screenshot: `outputs/screenshots/5-indexes-builder.png`.

## Planned, to post on the date

**Wed 2 Dec: Coinbase's pause flag** (true now; 265 characters)

> Coinbase's NAV feeds read a pause flag from an on-chain registry during corporate actions. We found its verified source and wired it in: a paused stock now stops our basket NAV on chain and in the publisher.
> https://github.com/mycyi1994-hash/BASEHACK/commit/f419734

Screenshot: new capture of the terminal output of `npm run fork:oracle-registry` in `onchain/`
(the "NVDAc paused … ConstituentPaused" lines).

**Thu 3 Dec: how we keep it honest** (true now; 274 characters)

> Grabit is a testnet demo: demo dollars with no value, closed to US users (HTTP 451 on every transacting path), and a test that fails the build on copy promising returns or claiming partners. CI runs it on every push.
> https://github.com/mycyi1994-hash/BASEHACK/commit/66a855d

Screenshot: `outputs/screenshots/3-geoblock-invest-panel.png`.

**Fri 4 Dec: on Base Sepolia (after deploy)** (about 210 characters with the link)

> Grabit is on Base Sepolia: NAV registry, demo dollar, MAG7 demo fund, v4 hooks with the session guard, and the covered call desk. Verified on Basescan:
> <Basescan link>
>
> Demo dollars only. Try it: <app URL>/start

Screenshot: new capture of the fund contract on Basescan. If the deploy has not happened, post instead:
"The Base Sepolia deploy moved to <day>: <reason>. Everything is rehearsed on a fork: <commit link>".

**Sat 5 Dec: a weekend on the v4 pool (after deploy)**

> Saturday: Coinbase's NAV feeds frozen since Friday, Aerodrome trading. Our testnet v4 pool is open too: right now a swap away from the last NAV pays <fee>%, back toward it 0.30%.
> <app URL>/pools

Screenshot: new capture of `/pools` with "US market now: closed" (compare with
`outputs/screenshots/7-weekend-pools.png`).

**Sun 6 Dec: covered calls priced on chain** (true now; 278 characters)

> A weekly covered call desk on our demo MAG7 basket: the premium is Black–Scholes computed on chain (~25k gas), within 1 micro of our app's math over 1,620 inputs. A weekend expiry settles on the first NAV after the open.
> https://github.com/mycyi1994-hash/BASEHACK/commit/e80fbec

Screenshot: new capture of the options desk (`/options`, covered calls; `/calls` redirects there), "How a week’s call is priced".

**Mon 7 Dec: the first record after a weekend (after deploy)**

> Monday open: the first MAG7 NAV record after the weekend re-centred our testnet v4 pool: <tx link>
>
> Gap between Friday's frozen NAV and today's: <gap>%. That is what the weekend fee is for.

Screenshot: new capture of `/pools` before and after the record.

**Tue 8 Dec: the first index on Base (after the mainnet deploy, approved)**

> First index created with GrabitIndexFactory on Base, by our team wallet as a test (team activity, not counted as usage): <name>, <weights>. It is its own Chainlink-compatible feed: <Basescan link>
>
> Build yours: <app URL>/indexes

Screenshot: `outputs/screenshots/6-index-detail.png` style, captured on the live index page.

**Wed 9 Dec: what we learned** (true now; 243 characters)

> Building on Coinbase tokenized stocks on Base, we learned:
> - the public RPC refuses eth_getLogs, so indexes are listed from views
> - feed updatedAt is often hours old in session; we time records by block
> - B20 tokens don't run on a Hardhat fork

Screenshot: none.

**Thu 10 Dec: the submission post (with the video)**

> Grabit for @buildonbase Stocks Maxxing Season: programmable baskets of Coinbase tokenized stocks on Base, a US-session guard and weekend-aware pools. Testnet demo, not for US users.
>
> 3-min demo: <Loom URL>
> Code: <repo URL>

Attach the 60-second cut (`DEMO_SCRIPT.md`). Pin it. This is the public X post the Official Rules
§5 require; submit the form the same day (`CHECKLIST.md`).

## Community growth (honest actions only)

Do:

- **Reply to other builders' posts in the quest** with something specific: a question about their
  design, a bug or a doc link. One useful reply a day, not a link drop.
- **Share the Session Guard for others to use.** Post the two Solidity snippets from the README
  ("For integrators") as an image, and offer to review any Base protocol that settles against a
  Coinbase NAV feed. Once deployed, give the guard's address so others can read it; reads cost them
  nothing.
- **Post in partner and community channels** (the Base builders' Telegram and Discord groups, the
  quest's channels) once a week with what shipped, the `/start` link and a question, following each
  group's rules. Ask non-US people to try the testnet flow and tell us what broke.
- **Answer every reply within a day.** If someone finds a problem, fix it in public and link the
  commit.
- **Write down what was hard** (the DX notes above) and tag the projects whose docs helped.

Never: buy followers, likes or reposts; join engagement pods or "like for like" groups; run giveaways
for follows; create or use fake or sock-puppet accounts; ask friends to transact only to raise the
usage figure; post usage without saying whose it is. The Official Rules §13 disqualify "manipulating
engagement or traction metrics".
