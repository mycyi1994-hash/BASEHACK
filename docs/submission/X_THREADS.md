# Build-in-public posts on X

Every post is at most 280 characters (checked with `python3`, counting a URL as typed; X counts
each link as 23). Tag @buildonbase where marked. Never claim users, volume or integrations that do
not exist yet. Recount a post after filling its `<…>` placeholders. Posts marked **after deploy** wait for the deployment they describe, with the real
address or link from the deploy output. Replace each `<…>` before posting.

## Launch thread (post now, 28–29 Nov)

**1/7**
> Coinbase tokenized stocks are live on Base, priced by Chainlink NAV feeds.
>
> Those feeds freeze when the US market closes. The tokens keep trading all weekend.
>
> We're building Grabit for @buildonbase Stocks Maxxing Season: the pieces you need to build on that safely.

Visual: screenshot of the MAG7 DEX-vs-NAV gauge on a Saturday, with "NAV feed frozen since …".

**2/7**
> Piece 1: GrabitFeedNav.
>
> A basket's NAV computed on chain from Coinbase's feeds, served as a standard Chainlink AggregatorV3 feed. No owner, no setters.
>
> On a Base mainnet fork it matched our app's NAV to the last unit: 10000000005 at block 63287574.

Visual: `feed-nav-fork-run.json` excerpt (`answer`, `exactMatchAt8Decimals: true`).

**3/7**
> Piece 2: GrabitSessionGuard.
>
> Wrap any feed. It computes the US session on chain: Mon–Fri 04:00–20:00 New York, DST, NYSE holidays 2026–27.
>
> Outside the session, latestRoundData() reverts MarketClosed(state, nextOpen). No settling on a frozen price.

Visual: the `Settler` Solidity snippet from the README.

**4/7**
> Piece 3: weekend-aware Uniswap v4 pools.
>
> While the market is closed, a swap away from the last NAV pays 1%, rising to 5% over 24h. A swap back toward it pays 0.30%.
>
> Liquidity stays open. Providers aren't picked off on Monday's news.

Visual: Pools page, "Closed-market fee" and "Toward the NAV" panel.

**5/7**
> Piece 4: build your own index.
>
> Pick 1–10 of 13 Coinbase tokenized stocks, set weights, and get an on-chain Chainlink-compatible price for it on Base. It starts at $100.00.
>
> The preview reads every feed live from Base mainnet.

Visual: GIF of the `/indexes` builder, picking four stocks and moving a weight.

**6/7**
> Piece 5: a covered call desk on our demo MAG7 basket.
>
> Weekly calls, Black–Scholes computed on chain (about 25k gas), within 1 micro of our app's math over 1,620 inputs. A weekend expiry settles on the first NAV record after the open.

Visual: Covered calls page, "How a week's call is priced".

**7/7**
> Testnet demo dollars only, closed to US users, not audited.
>
> Everything is checked in your browser against Base. Code and fork runs are public: <repo URL>
>
> Deploying to Base Sepolia this week. Follow along.

Visual: Transparency page with the browser checks completed.

## Daily progress posts (to the deadline)

Planned dates follow `docs/submission/CHECKLIST.md`. Move a post if its milestone moves.

**Day 1, Sun 29 Nov: session guard tests**
> GrabitSessionGuard is checked against our app's calendar at every hour from 30 Dec 2025 to 2 Jan 2028, one second either side of every open and close, every DST change and every NYSE holiday.
>
> From 2028 it fails closed until a new calendar ships. @buildonbase

Visual: terminal output of `npx hardhat test` filtered to the guard tests.

**Day 2, Mon 30 Nov: Base Sepolia deploy (after deploy)**
> Grabit is on Base Sepolia: NAV registry, demo dollar, MAG7 fund, v4 hooks with the session guard, and the covered call desk.
>
> Contracts verified on Basescan: <Basescan link>
>
> Demo dollars only. @buildonbase

Visual: Basescan page of the fund contract.

**Day 3, Tue 1 Dec: first NAV record (after deploy)**
> First MAG7 NAV record on Base Sepolia, taken from Coinbase's NAV feeds on Base mainnet during the US session: <tx link>
>
> Open Transparency and your browser re-checks it against the feeds and the Aerodrome pools: <app URL>

Visual: Transparency page with the checks completed.

**Day 4, Wed 2 Dec: integrator snippet**
> Building on Base with tokenized stocks? Don't settle on a frozen feed.
>
> Read the price through GrabitSessionGuard. Outside the US session it reverts MarketClosed(state, nextOpen), so your keeper knows when to come back.
>
> Snippet: <README link>

Visual: the two Solidity snippets from the README, as an image.

**Day 5, Thu 3 Dec: first index created (after deploy, mainnet factory approved)**
> First index created with GrabitIndexFactory on Base: <index name>, <constituents and weights>.
>
> It is its own Chainlink-compatible feed. Anyone can read it: <Basescan link>
>
> Build yours at <app URL>/indexes @buildonbase

Visual: the `/indexes/<address>` page with the on-chain `navStatus()` check.

**Day 6, Fri 4 Dec: first call desk epoch (after deploy)**
> First covered call epoch on the MAG7 desk, Base Sepolia: strike 2% above the NAV, expiry in 7 days, premium priced on chain.
>
> Start tx: <tx link>
>
> It expires on <date>; settlement waits for the first NAV record at or after that.

Visual: the Covered calls page with the epoch's strike, expiry and premium.

**Day 7, Sat 5 Dec: weekend pool behaviour (after deploy) and submission**
> Saturday on Base: Coinbase NAV feeds frozen since Friday, Aerodrome still trading.
>
> Our v4 pool is still open. Right now a swap away from the last NAV pays <fee>%, toward it 0.30%: <app URL>/pools
>
> Demo video: <Loom URL> @buildonbase

Visual: 60-second cut of the demo video (see `DEMO_SCRIPT.md`).

**Day 8, Mon 7 Dec: re-centring at the open (after deploy)**
> Monday open: the first NAV record after the weekend re-centred the v4 pool on the new NAV: <tx link>
>
> Gap between the frozen Friday NAV and the new one: <gap>%. That's what the weekend fee is for.

Visual: Pools page before and after the record, side by side.

**Day 9, Wed 9 Dec: what we learned (optional)**
> Things we learned building on Coinbase tokenized stocks on Base:
> - the public RPC refuses eth_getLogs, so our index factory lists indexes from views
> - feed updatedAt is often hours old in session; we time records by block
> - the API needs no key
> @buildonbase

Visual: none, or `getlogs-refused.json`.

## Notes

- Post the X submission post (with the demo video and @buildonbase) separately from the threads, as
  required by the rules. Pin it.
- Reply to every question. Link the README for code questions.
- If a milestone slips, say so plainly in the next post.
