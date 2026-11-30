# Demo video script (2:30–3:00) and 60-second cut

For the Loom attached to the X post that tags @buildonbase (Rules §5), posted with the form on the
target day, **Thu 10 Dec 2026** (deadline 12 Dec, 23:59 UTC). Plain English, one idea per shot.
Show real states only. Never stage a figure the app does not show.

- **Team activity is labelled.** Any order, deposit or index the team makes on camera is the
  team's own demo activity: say so in the voice-over or a caption ("our test wallet"), and never
  present it, or the usage panel while it shows only team activity, as users (Rules §13).
- **No claims of a relationship.** Say "reads Coinbase's NAV feeds", never "with" or "powered by"
  Coinbase, Base or Chainlink. MAG7 and dUSD are demo tokens with no value, and holding them gives
  no rights in any company (`docs/COMPLIANCE.md`).

## Before recording

- Record on the live URL: https://grabit-base.gana003.workers.dev. The Base Sepolia contracts are
  deployed since 30 Nov 2026, so Pools, MAG7 orders and the options desks show live figures. Record
  from outside the United States: there the transacting panels are replaced by the region notice.
- **Pick the time on purpose.** The closed-market states (the frozen-feed gauge, the closed-market
  pool fee) show only outside the US session: weekends, NYSE holidays, weekdays before 04:00 or
  after 20:00 New York. The NAV record and cash orders need the session open.
  - Best: record shots 1–5 on Sat 5 Dec, and shot 6 (a fresh NAV record verified) on a weekday in
    session (Mon 7 – Wed 9 Dec). Splice them, and say on screen which day each shot is. Edit by
    Wed 9 Dec for the Thu 10 Dec post.
  - On a Sunday or early Monday, feeds can be older than 24 h 15 min. The index builder then says
    "… older than 24 h 15 min (US market closed); the factory refuses until the next update". That
    is a real state and worth one sentence, but do not plan the `createIndex` shot for then.
- Browser: a clean profile with one wallet (Base Account or an injected wallet) on Base Sepolia,
  holding test ETH. Zoom 110–125%. Close other tabs. Hide bookmarks.
- Have Basescan open in a second tab for the deployed contracts (links in the README's deployments
  table, once filled).

## The opening ten seconds

Say the one sentence, on the home page, before anything else: **"Programmable stock markets on Base,
built to stay correct when the oracle sleeps."** The sentence before it sets up the problem (the feeds
stop, the pools do not); everything after it is a demonstration of a primitive. MAG7, Borrow, the
options desks and the index builder are shown as what was built with the primitives, not as separate
products.

## Shot list (about 2:50)

| Time | Screen and route | What to click | What to say |
| --- | --- | --- | --- |
| 0:00–0:10 | Home, `/`: the line and "Right now" | Nothing. Let the three tiles load: the session, how long the feeds have been frozen, the widest gap. | "Coinbase prices its tokenized stocks on Base with NAV feeds that stop when the US market closes. The pools keep trading. Grabit is programmable stock markets on Base, built to stay correct when the oracle sleeps." |
| 0:10–0:35 | The story page, `/weekend` | Click "Saturday", then "Sunday". Point at NVDAc's row, then at the "Example" box and the primitives beside it. | "Here is one recorded weekend. Friday, the feeds update for the last time. Saturday, NVDAc's pool is 0.90% below its feed. Sunday, 1.30% above. The feed never moved. A protocol that reads it as it is acts on Friday's price all weekend. Each of our primitives is a rule for exactly that." |
| 0:35–1:00 | MAG7, `/products/mag7`, DEX-vs-NAV gauge | Scroll to the gauge. Hover one row. | "Here is each stock's Aerodrome price against its NAV feed. It is Saturday, so the label says the NAV feed is frozen since Friday, US market closed. The pools keep trading. That gap is the risk we design for." |
| 1:00–1:25 | Pools, `/pools` | Point at "US market now", then "Closed-market fee" and "Toward the NAV". | "Our Uniswap v4 pools read the US session from an on-chain guard. While the market is closed, a swap that moves the price away from the last NAV pays 1%, rising to 5% over a day. A swap back toward it pays 0.30%. So providers are not picked off on Monday's news." |
| 1:25–1:55 | Indexes, `/indexes` | Pick four stocks, set weights (for example NVDAc 50, MSFTc 20, GOOGLc 15, METAc 15), show units per share and the value. If the factory is deployed and feeds are fresh, click "Create on Base" and confirm in the wallet. | "Anyone can build an index. The preview reads every feed live from Base mainnet and computes units per share with the same arithmetic the factory runs on chain. Create it, and it becomes its own Chainlink-compatible price feed on Base." |
| 1:55–2:20 | Options desk, `/options` (covered calls; `/calls` redirects there) | Point at "How a week's call is priced". Use "Try another NAV" once. | "This is a weekly covered call desk on MAG7. The premium is a Black–Scholes price computed on chain. The app recomputes it in your browser and flags any gap. A weekend expiry settles on the first NAV record after the open, never on a frozen feed." |
| 2:20–2:45 | Transparency, `/products/mag7/transparency` | Let the browser checks run to the end. Then open Integrations, `/developers`, and show the evidence download. | "Nothing here asks you to trust us. Your browser recomputes the latest record and checks it against the Base feeds and pools. You can download the evidence and re-check it from the command line." |
| 2:45–2:55 | README on GitHub, "For integrators" | Scroll the two Solidity snippets. | "If you build on Base, read our basket feed or the session guard like any Chainlink feed. Outside the session the guard reverts MarketClosed, with the next open." |
| 2:55–3:00 | `/start` | — | "Grabit, on Base. Testnet demo dollars with no value, not for US users, not affiliated with Coinbase or Base. Links below." |

Optional, if time allows (replace the options shot): invest 10 dUSD in MAG7 on
`/products/mag7` during the session from the team's test wallet (say it is ours), then open the
transaction on Basescan. The put desk's tab, `/options/puts`, can replace the call desk shot. Mention the Builder Code
suffix only if `BASE_BUILDER_CODE` is set on the deployed Worker.

## States to show (checklist)

- [ ] Home: the line, and the three "Right now" tiles marked LIVE (weekend: "Closed · weekend", "Frozen for …").
- [ ] `/weekend`: the Saturday and Sunday stops with their recorded tables, each labelled with its time.
- [ ] DEX-vs-NAV gauge with "NAV feed frozen since <time> (US market closed)" (weekend).
- [ ] Pools: the session closed and the closed-market fee by direction (weekend).
- [ ] Index preview with live Base mainnet feed reads (block number visible).
- [ ] Options desk (`/options`): the call pricing explained from the latest NAV, and "Try another NAV".
- [ ] Transparency: the browser checks completing.
- [ ] One deployed contract on Basescan: the NAV registry, https://sepolia.basescan.org/address/0x6ca0207434E8c97eE3981AbA9f47DE35245A5760, with its `NavPublished` events every five minutes in the US session.
- [ ] The testnet notice in the header ("You are on Base Sepolia. Balances are demo funds with no real value.").

Do not show: a US-blocked notice as a feature, any wallet seed or private key, the operator API,
figures from a local development server.

## 60-second cut for X

| Time | Screen | What to say |
| --- | --- | --- |
| 0:00–0:08 | Home, `/` | "Coinbase's stock price feeds on Base freeze when the US market closes. Grabit is programmable stock markets built to stay correct when the oracle sleeps." |
| 0:08–0:20 | MAG7 DEX-vs-NAV gauge (weekend) | "Here is Saturday: feeds frozen since Friday, Aerodrome still trading." |
| 0:20–0:32 | Pools, closed-market fee | "Our v4 pools read the session on chain and charge 1% to 5% to swaps away from the last NAV, 0.30% back toward it." |
| 0:32–0:46 | Indexes preview | "Anyone can build an index of Coinbase stocks and get its own Chainlink-compatible price on Base." |
| 0:46–0:55 | Transparency checks completing | "Every number is re-checked in your browser against Base." |
| 0:55–1:00 | `/start` with the URL visible | "Grabit. Testnet demo, no real value, not for US users. @buildonbase" |

Captions on screen: burn in short captions; many people watch muted on X.
