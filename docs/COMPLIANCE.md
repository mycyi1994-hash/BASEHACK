# Compliance copy audit

Audit date: 28 Nov 2026. Scope: Base Builder Quest "Stocks Maxxing Season" Official Rules §6
(https://www.base.org/stocksmaxxing/rules) and the quest FAQ ("projects that enable trading for US
users are not eligible"). This is an engineering review of the public copy, not legal advice.

Updated 29 Nov 2026: the owner approved enabling the one-click basket buy on Base mainnet, the one
path here where real funds move (the visitor's own, from the visitor's own wallet). The copy and the
geoblock rows for it are in "One-click basket buy: the one real-funds path" below. Whether offering
that path is permitted where a visitor lives is a legal question this review does not answer.

## What the rules ask

- §6: the project must comply with securities, lending, derivatives, prediction-market and sanctions
  laws; must not misrepresent a relationship with the Sponsor, Partners, issuers or public companies;
  must not claim rights (for example voting rights) that the asset does not give.
- FAQ: no trading for US users.
- §13: no manipulation of engagement or traction metrics (see `docs/submission/CHECKLIST.md`).

## What was checked

Every user-facing string in these places, read in source and, for pages, as rendered by the built
Worker (every page under `app/`, no wallet connected, nothing deployed):

| Surface | Where |
| --- | --- |
| Pages | `/`, `/weekend`, `/primitives`, `/start`, `/products/mag7`, `/products/mag7/transparency`, `/pools`, `/borrow`, `/options` (`/calls` redirects there), `/options/puts`, `/indexes`, `/indexes/<address>`, `/portfolio`, `/methodology`, `/limitations`, `/permissions` (added 29 Nov 2026 with the security review: who holds a key on each contract, read with the same scan), `/developers`, `/issuers`, `/embed/mag7`, the footer and header of `ProductShell` |
| Assistant | the prompts and the action labels of `app/product-ui/AskGrabit.tsx` |
| API messages | `lib/geoblock.ts` (451 message), `NOT_DEPLOYED`, the OpenAPI document (`app/api/v1/openapi.json/route.ts`) |
| MCP | `MCP_INSTRUCTIONS` (`lib/mcp/server.ts`) and every tool's title, description and input schema (`app/mcp/tools.ts`) |
| Agent file | `public/llms.txt` |
| Docs | `README.md`, `docs/submission/*.md` |

Each string was checked for:

1. A partnership, endorsement or affiliation with Coinbase, Base, Chainlink, Aerodrome, Uniswap or a
   listed company ("powered by", "partnered with", "official").
2. Shareholder rights: a claim on the underlying shares, voting, cash dividends.
3. MAG7 or dUSD presented as an investment with value, a fund offering, a security or a real-money
   product.
4. A promised return or yield.
5. Something described as working that is not deployed.
6. The US geoblock on every transacting path.

## What changed

| Where | Before | After | Why |
| --- | --- | --- | --- |
| Footer (`ProductShell.tsx`), every product page | "Market data from Coinbase Chainlink NAV feeds on Base · Not investment advice" and no disclaimer | "Reads Coinbase’s Chainlink NAV feeds on Base", plus a **Not an offer** note: no value, no offer or solicitation of a security or fund, no promised return, no claim on shares and no shareholder, voting or dividend rights, not affiliated with or endorsed by Coinbase, Base, Chainlink, Aerodrome, Uniswap or any company named, not for U.S. persons | 1–4; the rules ask for no implied relationship |
| MAG7 summary (`ProductScreens.tsx`) | "Priced by Coinbase Chainlink NAV feeds on Base" | "Priced from Coinbase’s Chainlink NAV feeds on Base" | 1: reads their feeds, not a Coinbase product |
| `/start` step 1 (`Start.tsx`) | "MAG7 is one share of seven Coinbase tokenized stocks on Base" | "MAG7 is a demo basket token on Base Sepolia that tracks seven Coinbase tokenized stocks on Base, holding none of them" | 2–3: the demo fund holds no tokens |
| Methodology intro (`ProductGuide.tsx`) | "the combined value of the holdings represented by one share" | "the combined value of the token amounts one share tracks. On Base Sepolia, MAG7 holds none of these tokens and gives no claim on them." | 2 |
| Fund overview (`Fund.tsx`) | "Investors", "Minimum investment $10" | "Holders", "Minimum order $10 in demo dollars" | 3 |
| Pools heading (`Pools.tsx`, `app/pools/page.tsx`) | "Provide liquidity to MAG7 and earn a fee on every trade" | "Provide liquidity to MAG7 with demo dollars; providers receive a share of the fee on every trade" | 4 |
| Covered calls heading (`CoveredCalls.tsx`, now the Options page's Calls tab, `Options.tsx`) | "earn the premium of a call" | "receive the premium of a call … Neither has any value." (the Puts tab says the same of a put) | 4 |
| Borrow heading (`Lending.tsx`, `app/borrow/page.tsx`) | "lend them and earn what borrowers pay" | "lend them and receive the interest borrowers pay, in demo dollars" | 4 |
| Ask Basegate action (`AskGrabit.tsx`) | "Earn fees in a pool" | "Provide liquidity in a pool" | 4 |
| Covered calls tiles (`CoveredCalls.tsx`) | "Premium for a week … N% a year if every week paid the same"; "Most a deposit makes" | "Of the starting NAV, for this week only, in demo dollars"; "Cap on a deposit’s gain" | 4: an annualised premium reads as a yield |
| Cash-secured puts tile (`CashSecuredPuts.tsx`) | "Of the collateral; N% a year if every week paid the same" | "Of the collateral, for this week only, in demo dollars" | 4: the same, for a put |
| Pools figures (`Pools.tsx`) | "Fee APR" (annualised) in the summary, the pool list and the pool card; "Over the last 7 days, annualized"; "Fees over 30 days: +$x at the current fee APR" | "Fees per LP token" / "Fees, last 7 days": the fees' growth over that window, not annualised; "… in demo dollars; past fees, not a forecast"; "Past fees on $1,000: +$x over the fee window above" | 4: an annualised or projected fee reads as income |
| Ask Basegate on Pools (`AskGrabit.tsx`) | "The classic pool's fee APR is N% over 7 days" | "Over the last 7 days the classic pool's fees added N% to each LP token (a past figure in demo dollars, not a forecast)" | 4 |
| OpenAPI, Integrations page, pools API rule | "fee APR" | "the fees of the last 7 days … past demo-dollar fees, not a forecast or a return"; the `feeApr` field keeps its name and its annualised value for API compatibility, described as for comparison only | 4 |
| MCP `get_mag7_holdings` | "The Coinbase tokenized stocks behind one MAG7 share" | "… one MAG7 share tracks … (the demo fund on Base Sepolia holds none of them)" | 2 |
| MCP `get_mag7_calls`, `llms.txt` | "earn the premiums" | "receive the premiums" | 4 |
| `README.md` | "a MAG7 basket fund", "issued by Coinbase" | "a demo MAG7 basket", "issued by Coinbase Onchain SPV Ltd"; the notice adds not an offer, no promised return, not affiliated; the compliance section adds "No affiliation" and "No offer and no promised return" | 1, 3, 4 |
| `docs/submission/FORM.md` | the Base Sepolia contracts "run with demo dollars" | "Built for Base Sepolia with demo dollars and not yet deployed"; compliance note adds no claim, no voting, no dividends, no affiliation, no offer | 2, 5 |
| Footer note (`ProductShell.tsx`), while the one-click buy is on (29 Nov 2026) | "A testnet demo: MAG7, dUSD and every balance here have no value …" with no exception | the same, plus "The one exception to the demo is the one-click basket buy on the MAG7 and index pages: there a visitor buys Coinbase tokenized stocks on Aerodrome’s pools with their own funds from their own wallet on Base mainnet. Basegate never holds those funds, issues nothing and gives no advice." | 3, 5: the note may not call everything a demo while one path uses real funds |
| `/start` heading and step 6 (`Start.tsx`), while it is on | "Nothing here is real money."; "… with USDC, in one wallet confirmation." | "Steps 1 to 5 use demo funds only; step 6 has one optional action with real funds, marked as such."; "Real funds, optional: buy the real Coinbase tokenized stocks on Base mainnet … with your own USDC, within small limits per order and per day." | 3, 5 |
| Risks (`ProductGuide.tsx`, `/limitations`), while it is on | "No real money moves … Orders run only on Base Sepolia" | "Apart from buying the stocks directly, described next, no real money moves …", and a new section "Buying the stocks directly uses real funds" (what it buys, that it cannot be undone, pool prices and failed swaps, other parties’ unaudited contracts, not yet used with a real wallet, Basegate holds and issues nothing, not for U.S. persons) | 3, 5 |
| `README.md`, `docs/submission/FORM.md` (29 Nov 2026) | "Demo funds only"; "Base mainnet use is read-only … built but disabled"; "No US users, no real money." | the demo with one named exception, the one-click basket buy, with who holds what, the caps, the gates, the geoblock and that it is untested with a real wallet | 3, 5 |

Added 29 Nov 2026 (session guard adapters and the weekend indicative value), checked against the same six points:

- `/developers#base`, "Session guard adapters": names Morpho Blue's oracle interface and Chainlink's
  `latestAnswer()` as the interfaces the two contracts implement, says "Basegate is not affiliated with
  those protocols", shows no address (nothing is deployed) and links the guide in the public source.
- `docs/INTEGRATING_SESSION_GUARD.md`: opens with "not affiliated with, endorsed by or sponsored by
  Coinbase, Base, Chainlink, Morpho, Aave or NYSE", "unaudited" and "nothing here is deployed yet";
  it describes what a lending market does while the US session is closed, with no return or yield.
- DEX-vs-NAV gauge, "Weekend indicative value" (`DexNavGauge.tsx`), `GET /api/v1/mag7/dex-gauge`
  (`indicative`, `indicativeRule`), the OpenAPI document, `llms.txt` and the MCP holdings tool: the
  figure carries the badge "Indicative, not a NAV" (`notANav: true` in the API), says it comes from
  Aerodrome pool prices with the stablecoin counted at $1, that it is "what recent traders paid in a
  thin market, not what the stocks will open at", and that "no order, loan or settlement here uses
  it". It is shown only while the US session is closed and is replaced by a reason, never a number,
  when it cannot be trusted. It names Aerodrome as the pools' venue, with no claim of a relationship.

The home page, `/weekend` and `/primitives` (added 29 Nov 2026) were written to the same rules: they
name Coinbase's NAV feeds and the Aerodrome pools as data the contracts read, with no claim of a
relationship; "protect liquidity providers" describes a fee rule and promises nothing; the story page's
hypothetical cases are marked "Example" and its figures are dated recordings, not forecasts; each
primitive says "Not deployed …" while its pin is `null`. All three are in the rendered-page scans.

Left as they are, on purpose:

- "Coinbase tokenized stocks", "Coinbase’s Chainlink NAV feeds", "Aerodrome pools", "Base Account
  (Coinbase’s smart wallet)": they name the public data and the wallet the app reads or connects, with
  no claim of a relationship.
- The lending market's "Supply APY" and "Borrow APY": they are the interest rates the contract's
  rate model sets now (not a past return projected forward), next to "Paid by borrowers" and
  "demo dollars … have no value"; the market is not deployed, so no figure shows. The covered call
  payoff chart shows the outcome at expiry for each settlement NAV, not a yield.
- "For issuers" and "Partner access": they address integrators who might use the price feeds, and
  say "No paid issuer service or real-money fund is currently offered".
- The feed's multiplier text ("reinvested dividends and corporate actions"): it explains how
  Coinbase's feed is computed; it gives MAG7 holders nothing.

## Not deployed

Every view, API and MCP tool that needs a contract says "Not deployed on Base Sepolia yet" or "not
deployed on Base yet" (`NOT_DEPLOYED`) while its pin in `lib/deployment.ts` is `null`; none shows a
figure. The submission docs say which posts and links wait for a deploy (`docs/submission/`).

## US geoblock: every transacting path

| Path | Server | Page |
| --- | --- | --- |
| Test ETH (`POST /api/faucet`) | 451 from US, PR, GU, VI, AS, MP, UM (`lib/geoblock.ts`, `worker/index.ts`), repeated in the route | `/start` step 3 unavailable; `GasNotice` hidden |
| MCP `prepare_mag7_order` (single and batched) | 451 | — |
| Invest / redeem (`/products/mag7`) | wallet sends only | `InvestPanel`, `WalletInvest`: `RegionNotice` |
| Pools liquidity, claim dUSD (`/pools`) | wallet sends only | `LiquidityParts`: `RegionNotice` |
| Borrow and lend (`/borrow`) | wallet sends only | `Lending`: `RegionNotice` |
| Covered calls deposit, buy, settle, claim (`/options`, Calls tab) | wallet sends only | `CoveredCalls`: `RegionNotice` |
| Cash-secured puts deposit, withdraw, buy, claim (`/options/puts`) | wallet sends only | `CashSecuredPuts`: `RegionNotice` |
| `createIndex` on Base mainnet (`/indexes`) | wallet sends only | `Indexes`: `RegionNotice` (and the button only exists once the factory is pinned) |
| One-click basket buy on Base mainnet (`/products/mag7#one-click`, `/indexes/<address>`), **enabled 29 Nov 2026, real funds** | `POST /api/one-click/quote` answers 451 in the Worker and again in the route, and no order can be prepared without it; `intent: "sign"` also needs `attested: true` (403 `attestation_required`), and answers 403 `one_click_disabled` when the var is off | `OneClickBuy`: `RegionNotice` in place of every control for a blocked visitor (`oneClickStep` "region", before any other state); the wallet's attestation (`TransactGate`) before the Buy button exists; `sendBasketOrder` refuses a blocked or unattested visitor before it simulates or sends |
| Gas sponsorship (`POST /api/paymaster-ticket`, `POST /api/paymaster/<ticket>`), off until configured | 451, and the ticket needs the attestation | — |
| Quick start (`/start`) | — | steps 3 and 4 "Unavailable" with the geoblock message |

Every wallet transaction in the app goes through `sendFromWallet` or `sendFromWalletOnBase`
(`app/product-ui/WalletInvest.tsx`), and both call `walletMayTransact` and throw the geoblock message
for a blocked visitor before anything reaches the wallet, so a control that slipped past a page gate
still cannot send. The two EIP-5792 batch paths apply the same refusal before they simulate or send:
`sendCallsOnTestnet` (`app/product-ui/WalletBatch.ts`, for an approval and its action on Base
Sepolia) and `sendBasketOrder` (`lib/oneclick/send.ts`, the one-click buy on Base mainnet, given the
page's `walletMayTransact`); without a batching wallet each of its calls goes through
`sendFromWalletOnBase` and is checked again. An unknown country follows `UNKNOWN_COUNTRY_POLICY` ("attestation"); every visitor
confirms "I am not a U.S. person and I am not in the United States" before a wallet's first
transaction. The country is a network location a VPN changes; the attestation is a convenience for
honest visitors, not a security control.

## One-click basket buy: the one real-funds path

Enabled by the owner's decision of 29 Nov 2026 (`ONE_CLICK_BUY_ENABLED` is `"true"` in
`vite.config.ts`; set it to `"false"` there and redeploy to switch it off). Still untested with a
real wallet and real USDC until the owner's own first small order.

What it is, and what the copy must and does say:

| Fact | Where the visitor reads it |
| --- | --- |
| Real USDC on Base mainnet, unlike the rest of the page; at most $25 an order and $50 a wallet a day | the panel's first line ("Real USDC on Base mainnet, at most $25 an order.") and the line under the amount |
| Basegate never holds the funds and issues nothing; the visitor buys Coinbase tokenized stocks on Aerodrome's pools from their own wallet and the tokens go straight to it | the panel's terms ("Not an offer and not advice."), "Where the tokens go" in the totals, the footer note's exception, Risks |
| Basegate takes no fee; pool fees and gas are the visitor's | the review ("Fees") |
| No investment advice, no promised return; what the tokens are and any rights they carry are their issuer's terms, not Basegate's | the panel's terms |
| No affiliation with Coinbase, Aerodrome, Base or any company named | the panel's terms and the footer note |
| Not available to U.S. persons or in the United States and its territories | the panel's terms, the caption above them, the footer note, the region notice, the attestation |
| What the wallet will be asked to do | the review: the exact USDC approval to the router (with its Basescan link, never unlimited), the minimum received for each stock, the slippage limit, the deadline; then the server's own minimums before the wallet opens |
| When it is refused | the caption (US session closed, a feed over 24 hours old, a paused token, a pool more than 1% from its feed) and, when one holds, the list "Buying would be refused now" with no control that sends |

Caps and gates are enforced off the page as well: the order's cap and the day's cap on the server
(the day's total per wallet in D1, counted when an order is prepared), the gates on the server's own
fresh quote with the Coinbase Tokenized Stocks API check, and the approval, the calls and a simulation
again in the browser before the wallet is asked (`lib/oneclick/send.ts`).

What the geoblock and the attestation do not do, here as elsewhere: the country is a network location
a VPN changes, the attestation is the visitor's own statement, and neither identifies a person. A
visitor could also trade with the same public pools without this site. The site's own controls are
that its server prepares no order for a blocked country and its page offers a blocked visitor no
control.

Not changed by this, and still a contradiction to weigh: the header's "You are on Base Sepolia.
Balances are demo funds with no real value." stays on every page, including the two with the
one-click panel; the panel's first line says it is the exception.

## Tests

`tests/compliance.test.mjs` (pages are rendered with the vars the build pins, so with the one-click
buy on, and the banned-phrase scan runs again with it off):

- scans every rendered product page, `llms.txt`, the OpenAPI document, the MCP instructions, every
  MCP tool description, `README.md` and `docs/submission/*.md` for banned claims ("partnered with
  Coinbase", "powered by Chainlink", "voting rights", "earn dividends", "own the underlying shares",
  "guaranteed return", "risk-free", "real money fund", "a year if every week paid the same", "fee APR", "earn the premium", "earn a fee", "earn interest",
  "at the current fee APR", and similar); a negation in the same sentence
  ("not affiliated with, endorsed by …") is the disclaimer and passes, and a self-test checks that each
  pattern still catches its claim;
- scans the copy (string literals and JSX text) of every file in `app/product-ui/` with the same
  patterns and for any "annualized"/"annualised" figure, since most figures render only once the
  contracts are deployed;
- checks that every product page carries the Not an offer note with each of its parts, and, while the
  one-click buy is on, the note's exception and the panel's own terms (real funds, nothing held or
  issued by Basegate, no fee, no advice, no affiliation, not for U.S. persons);
- scans the mini app manifest copy and embeds and the text of the one-click, paymaster and batch code
  (`lib/oneclick/`, `lib/paymaster/`, `lib/wallet/batch.ts`, their routes, `WalletBatch.ts`);
- checks that no file in `app/product-ui/` but `WalletInvest.tsx` reaches a single-transaction send
  primitive and none but `WalletBatch.ts` a batch, that in `lib/` only `lib/stocks/wallet-send.ts` and
  `lib/wallet/batch.ts` ask a wallet to send and only `lib/oneclick/send.ts` calls the batch, that every
  gated send (`sendFromWallet`, `sendFromWalletOnBase`, `sendCallsOnTestnet`, `sendBasketOrder`) refuses
  a blocked or unattested visitor before sending, that each transacting page imports the region
  notice, and that the one-click panel's Buy control exists once, in the review step, inside the
  attestation gate.

`tests/geoblock.test.mjs` already covers the 451 answers and the eligibility endpoint.
