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
  deployed since 30 Nov 2026 and both option desks have had a live epoch since 1 Dec, so Pools, MAG7
  orders and the options desks show live figures. Record from outside the United States: inside it
  the transacting panels are replaced by the region notice.
- **The app has three states of the clock, and each shows different things:**
  - **In session** (Mon–Fri 09:00–01:00 UTC in December, 04:00–20:00 New York): the session tile
    says "Open", the feed tile "Last update … ago", the gauge "Live", a NAV record lands every five
    minutes, and orders at the fund and new loans work. **The main shot list below is for this.**
  - **Weeknight** (Mon–Thu 01:00–09:00 UTC): the session tile says "Closed · after 20:00 New York",
    the feed tile "US session closed; feeds live (24/5)", the gauge "US session closed; feeds live
    (24/5), last update …" with the "Closed-market indicative value", and the v4 pools charge the
    closed-market fee. No record is taken, and after an hour the fund refuses orders.
  - **Weekend** (Sat 01:00 UTC to Mon 09:00 UTC, and NYSE holidays): "Closed · weekend", "Frozen
    for …", "NAV feed frozen since …" and the "Weekend indicative value".
- Best plan: record the main list on a weekday in session (Mon 7 – Wed 9 Dec), and the two weekend
  replacement shots on Sat 5 Dec. Splice them and say on screen which day each shot is. Edit by
  Wed 9 Dec.
- On a Sunday or early Monday the feeds can be older than 24 h 15 min. The index builder then says
  "… older than 24 h 15 min (US market closed); the factory refuses until the next update". That is
  a real state and worth one sentence.
- Browser: a clean profile with one wallet (Base Account or an injected wallet) on Base Sepolia,
  holding test ETH. Zoom 110–125%. Close other tabs. Hide bookmarks.
- Have Basescan open in a second tab at the NAV registry:
  https://sepolia.basescan.org/address/0x6ca0207434E8c97eE3981AbA9f47DE35245A5760

## The opening ten seconds

Say the one sentence, on the home page, before anything else: **"Programmable stock markets on Base,
built to stay correct when the oracle sleeps."** The sentence before it sets up the problem (the feeds
stop, the pools do not); everything after it is a demonstration of a primitive. MAG7, Borrow, the
options desks and the index builder are shown as what was built with the primitives, not as separate
products.

## Shot list, on a weekday in session (about 2:50)

| Time | Screen and route | What to click | What to say |
| --- | --- | --- | --- |
| 0:00–0:10 | Home, `/`: the line and "Right now" | Nothing. Let the three tiles load: "Open", with the line "The session guard on Base Sepolia says the session is open … The app's calendar says the same"; the feeds' last update; the widest gap. | "Coinbase prices its tokenized stocks on Base with NAV feeds that stop when the US market closes. The pools keep trading. Basegate is programmable stock markets on Base, built to stay correct when the oracle sleeps. This tile is a contract answering: the US session, computed on chain." |
| 0:10–0:38 | The story page, `/weekend` | Click "Saturday", then "Sunday". Point at NVDAc's row, then at the "Example" box and the primitives beside it. | "Here is one recorded weekend. Friday, the feeds update for the last time. Saturday, NVDAc's pool is 0.90% below its feed. Sunday, 1.30% above. The feed never moved. A protocol that reads it as it is acts on Friday's price all weekend. Each of our primitives is a rule for exactly that." |
| 0:38–0:58 | Status, `/status` | Scroll from the last NAV record to the gates and the scheduled jobs. | "This is live on Base Sepolia. A basket NAV is recorded on chain every five minutes, only when every gate passes: the session open, the feeds fresh, no stock paused, the pools within one percent. Each part says live, stale or unavailable, with the reason." |
| 0:58–1:22 | Pools, `/pools#closed-market` (the link opens "Pool details and more options"; "When the US market is closed") | Point at each pool's line ("Its session guard says the market is …", with the fee each direction pays now), then at "Closed-market fee" and "Toward the NAV". | "Our Uniswap v4 pools read that session guard before every swap. While the market is closed, a swap that moves the price away from the last NAV pays 1%, rising to 5% over a day. A swap back toward it pays 0.30%. So providers are not picked off on Monday's news." |
| 1:22–1:48 | Options desk, `/options` | Point at the live epoch (strike, expiry) and "One call now". Use "Try another NAV" once. Open the Puts tab. | "Weekly calls and puts on the basket, priced by Black–Scholes on chain; the app recomputes it in your browser. The epoch settles on the first NAV record at or after expiry, and the contract refuses any other record. A weekend expiry waits for Monday." |
| 1:48–2:12 | MAG7, `/products/mag7` | From the team's test wallet: Buy, $10, "Review order", "Confirm in wallet". Open the transaction on Basescan. | "The demo market built on those pieces. This is our own test wallet, with demo dollars that have no value: ten dollars into the basket at the recorded NAV, one transaction on Base Sepolia." |
| 2:12–2:35 | Transparency, `/products/mag7/transparency` | Let the browser checks run to the end. Then Integrations, `/developers`: the evidence download. | "Nothing here asks you to trust us. Your browser recomputes the latest record and checks it against the Base feeds and pools. You can download the evidence and re-check it from the command line." |
| 2:35–2:50 | Permissions, `/permissions`, then the README on GitHub, "For integrators" | Scroll one contract's keys; then the two Solidity snippets. | "Every contract's keys are listed, with what nobody can do. If you build on Base, read the session guard like any Chainlink feed: outside the session it reverts MarketClosed, with the next open." |
| 2:50–3:00 | `/start` | — | "Basegate, on Base. Testnet demo funds with no value, not for US persons, not affiliated with Coinbase or Base. Links below." |

If the Base mainnet read-only contracts are deployed by then, replace the Status shot with Indexes,
`/indexes`: pick four stocks, set weights, show units per share, "Create on Base" from a team wallet
(say it is ours), and say "it becomes its own Chainlink-compatible price feed on Base". While they
are not, the page says "Index factory not deployed on Base yet" and the preview still works: do not
click a button that is not there, and do not say the factory is live.

## If you record on a weekend (or splice weekend shots in)

Replace these shots; the others stay as they are.

| Replaces | Screen | What it shows then | What to say |
| --- | --- | --- | --- |
| The opening (to 0:10) | Home, `/` | "Closed · weekend", "Opens in …", "Frozen for … h", the widest gap. | "It is Saturday. The feeds have been frozen since Friday's close; the pools have not stopped." |
| Status (0:38–0:58) | MAG7, `/products/mag7#dex-gauge` | "NAV feed frozen since <Friday> (US market closed)" and the "Weekend indicative value", badged "Indicative, not a NAV". | "Each stock's Aerodrome price against its frozen feed. Beside it, an indicative value from the pools' 30-minute average: labelled indicative, never a NAV, and nothing settles on it." |
| Pools (0:58–1:22) | Pools, `/pools#closed-market` | "Its session guard says the market is closed since …", and the fee each direction pays at this hour (`docs/submission/screenshots/pools-closed.png` is a weeknight capture). | The same words, with the live figure: "right now a swap away from the last NAV pays <fee>%." |
| The order (1:48–2:12) | MAG7 order panel | The notice that orders at the fund wait for the next record. Do not try to invest: the fund refuses a NAV over an hour old. | "The fund will not sell at Friday's price either: orders wait for the first record after the open." |

`/status` on a weekend shows the last attempt's outcome as "market closed" and the session gate
closed: that is the system working, and worth showing if there is time.

## States to show (checklist)

- [ ] Home: the line, and the three "Right now" tiles marked LIVE, with the session guard's sentence.
- [ ] `/weekend`: the Saturday and Sunday stops with their recorded tables, each labelled with its time.
- [ ] `/status`: a NAV record minutes old, every gate passing, every scheduled job beating (weekday).
- [ ] Pools: the session and the closed-market rule; the fee by direction when recorded off-hours.
- [ ] Options desk (`/options`): the live epoch with its strike and expiry, the price of one call now,
      "Try another NAV"; after 8 Dec, the settled first epoch and its "settled on the first record" check.
- [ ] MAG7: one $10 order from the team's test wallet, said to be ours (weekday), or the gauge with the
      frozen label and the indicative value (weekend).
- [ ] Transparency: the browser checks completing.
- [ ] One deployed contract on Basescan: the NAV registry with its `NavPublished` events every five
      minutes in the US session.
- [ ] The testnet notice in the header ("You are on Base Sepolia. Balances are demo funds with no real value.").

Do not show: a US-blocked notice as a feature, any wallet seed or private key, the operator API,
figures from a local development server, the "Usage since launch" panel as if its team activity were users.

## 60-second cut for X

| Time | Screen | What to say |
| --- | --- | --- |
| 0:00–0:08 | Home, `/` | "Coinbase's stock price feeds on Base freeze when the US market closes. Basegate is programmable stock markets built to stay correct when the oracle sleeps." |
| 0:08–0:20 | `/weekend`, the Saturday and Sunday stops | "One recorded weekend: a pool 0.90% below its feed on Saturday, 1.30% above on Sunday. The feed never moved." |
| 0:20–0:32 | Pools, `/pools#closed-market` | "Our v4 pools read the session from a contract and charge 1% to 5% to swaps away from the last NAV, 0.30% back toward it." |
| 0:32–0:44 | Options, the live epoch | "Options settle on the first price after the market reopens, never on a frozen feed." |
| 0:44–0:55 | Transparency checks completing | "Every number is re-checked in your browser against Base." |
| 0:55–1:00 | `/start` with the URL visible | "Basegate. Testnet demo, no real value, not for US persons. @buildonbase" |

Captions on screen: burn in short captions; many people watch muted on X.
