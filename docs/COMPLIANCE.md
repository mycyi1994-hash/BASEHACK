# Compliance copy audit

Audit date: 28 Nov 2026. Scope: Base Builder Quest "Stocks Maxxing Season" Official Rules §6
(https://www.base.org/stocksmaxxing/rules) and the quest FAQ ("projects that enable trading for US
users are not eligible"). This is an engineering review of the public copy, not legal advice.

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
| Pages | `/`, `/start`, `/products/mag7`, `/products/mag7/transparency`, `/pools`, `/borrow`, `/options` (`/calls` redirects there), `/options/puts`, `/indexes`, `/indexes/<address>`, `/portfolio`, `/methodology`, `/limitations`, `/developers`, `/issuers`, `/embed/mag7`, the footer and header of `ProductShell` |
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
| Ask Grabit action (`AskGrabit.tsx`) | "Earn fees in a pool" | "Provide liquidity in a pool" | 4 |
| MCP `get_mag7_holdings` | "The Coinbase tokenized stocks behind one MAG7 share" | "… one MAG7 share tracks … (the demo fund on Base Sepolia holds none of them)" | 2 |
| MCP `get_mag7_calls`, `llms.txt` | "earn the premiums" | "receive the premiums" | 4 |
| `README.md` | "a MAG7 basket fund", "issued by Coinbase" | "a demo MAG7 basket", "issued by Coinbase Onchain SPV Ltd"; the notice adds not an offer, no promised return, not affiliated; the compliance section adds "No affiliation" and "No offer and no promised return" | 1, 3, 4 |
| `docs/submission/FORM.md` | the Base Sepolia contracts "run with demo dollars" | "Built for Base Sepolia with demo dollars and not yet deployed"; compliance note adds no claim, no voting, no dividends, no affiliation, no offer | 2, 5 |

Left as they are, on purpose:

- "Coinbase tokenized stocks", "Coinbase’s Chainlink NAV feeds", "Aerodrome pools", "Base Account
  (Coinbase’s smart wallet)": they name the public data and the wallet the app reads or connects, with
  no claim of a relationship.
- Mechanics of the demo contracts ("Fee APR", "Supply APY", the covered call payoff chart): they
  describe what the contracts compute in demo dollars, each next to "demo dollars … have no value".
  The pool's "Fees over 30 days" line is already captioned "An illustration, not a forecast".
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
| Covered calls deposit, buy, settle, claim (`/calls`) | wallet sends only | `CoveredCalls`: `RegionNotice` |
| `createIndex` on Base mainnet (`/indexes`) | wallet sends only | `Indexes`: `RegionNotice` (and the button only exists once the factory is pinned) |
| Quick start (`/start`) | — | steps 3 and 4 "Unavailable" with the geoblock message |

Every wallet transaction in the app goes through `sendFromWallet` or `sendFromWalletOnBase`
(`app/product-ui/WalletInvest.tsx`), and both call `walletMayTransact` and throw the geoblock message
for a blocked visitor before anything reaches the wallet, so a control that slipped past a page gate
still cannot send. An unknown country follows `UNKNOWN_COUNTRY_POLICY` ("attestation"); every visitor
confirms "I am not a U.S. person and I am not in the United States" before a wallet's first
transaction. The country is a network location a VPN changes; the attestation is a convenience for
honest visitors, not a security control.

## Tests

`tests/compliance.test.mjs`:

- scans every rendered product page, `llms.txt`, the OpenAPI document, the MCP instructions, every
  MCP tool description, `README.md` and `docs/submission/*.md` for banned claims ("partnered with
  Coinbase", "powered by Chainlink", "voting rights", "earn dividends", "own the underlying shares",
  "guaranteed return", "risk-free", "real money fund", and similar); a negation in the same sentence
  ("not affiliated with, endorsed by …") is the disclaimer and passes, and a self-test checks that each
  pattern still catches its claim;
- checks that every product page carries the Not an offer note with each of its parts;
- checks that no file in `app/product-ui/` but `WalletInvest.tsx` reaches a wallet send primitive, that
  both gated sends check the geoblock before sending, and that each transacting page imports the
  region notice.

`tests/geoblock.test.mjs` already covers the 451 answers and the eligibility endpoint.
