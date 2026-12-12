# Threat model

One page: who acts on the system, what is worth attacking, whom it trusts, and what happens when a
price feed stops moving. Written with the security review of 29 Nov 2026 (`docs/SECURITY_REVIEW.md`).
The contracts are unaudited and the Base Sepolia stack holds demo funds only.

## Actors

| Actor | Holds | Can |
| --- | --- | --- |
| Anyone with a wallet | Their own MAG7, dUSD and positions | Call every public function; read every record |
| Administrator (cold key) | No funds | Pause the fund, the lending market and the registry; name the publisher and the dUSD minter |
| Publisher (the relayer Worker's key) | No funds | Add NAV records, which every Base Sepolia contract prices from |
| Keeper, faucet (Worker keys) | Test ETH, demo dollars | Nothing a user cannot do |
| The app Worker | No chain key | Ask the relayer to publish; serve pages and the API |
| Third parties | — | Coinbase and Chainlink run the NAV feeds, the OracleRegistry and the Tokenized Stocks API; Uniswap runs the PoolManager; Cloudflare runs the Workers and their secrets; the public Base RPCs answer every read |

`/permissions` lists every contract's keys with what backs each statement.

## Assets

- Users' demo balances: MAG7, dUSD, pool shares and positions, collateral, deposits at the desks.
- The integrity of the NAV: the registry's records on Base Sepolia, and the answers of
  `GrabitFeedNav` and of every index on Base, which another protocol may read.
- The keys above, and the Workers' secrets.
- One real asset: a visitor's own USDC in the one-click basket buy on Base mainnet. It never
  passes through Basegate; that path is outside this document and the review.

## Trust boundaries

- **Coinbase's feeds, registry and API.** Prices are the feeds' answers, used as they stand. A
  wrong answer in a feed is a wrong NAV: the comparison with Aerodrome's pools (1% of the basket)
  stops a record only when the pools disagree. The API is public and keyless; unreachable, it stops
  the record.
- **The tokens' issuer.** Coinbase's tokenized stocks carry a transfer policy, a blocklist on the
  sender, the receiver and the caller, which their issuer controls. Nothing deployed here holds
  them. `GrabitBasketVault` would: blocklisted, it could pay nothing out, for any holder (it is
  not deployed, and this is one reason).
- **DEX prices (the weekend indicative value).** `GrabitIndicativeNav` values the basket at the
  Aerodrome pools' average prices while the market is closed. Whoever trades in those pools moves
  it, within its bounds (the average against the spot tick, and a band around the frozen NAV). It
  is a figure to show, labelled as such; nothing here settles, lends or liquidates on it, and a
  protocol that did would be trusting a thin weekend market.
- **RPC endpoints.** The browser reads the chains' own public RPCs (`mainnet.base.org`,
  `sepolia.base.org`). The server reads through a failover (`lib/rpc/`): a private endpoint from a
  Worker secret when one is set, then the chain's public RPC, then pinned third-party public
  fallbacks (bloXroute and two Pocket gateways for Base; publicnode and Tenderly for Base Sepolia).
  Each endpoint must first answer the chain's id. A third-party endpoint can answer anything, so
  when a fallback served the feeds the publisher reads them again from a second, different endpoint
  and records nothing if they differ (the two-endpoint rule; with only the two Pocket gateways
  answering, both reads come from one network, which is weaker); the comparison with the pools and
  the browser's own re-check against Base are the other defences. No endpoint URL is published or
  logged (a private one carries its key). The relayer and the keeper use one endpoint each. Every
  endpoint down stops records.
- **The one-click server quote's read of Base** (decided 1 Dec 2026 by the owner's delegation;
  `readServerQuote` in `lib/oneclick/server.ts`). The quote sets the minimum of a real swap, so a
  node that lies about the pools could set a minimum far below the market and let the order be
  sandwiched down to it. Its read, in order: the operator's private endpoint when set (then Base's
  own RPC, nothing else); else Base's own RPC alone; and only when that refuses the Worker, two
  third-party endpoints on **different networks** (bloXroute and one Pocket gateway; the two Pocket
  gateways are one network and never a pair) that must return the same block hash and byte-identical
  answers for every read of the quote at one block number (`lib/rpc/agreement.ts`). A lie now needs
  both networks to tell the same one at the same block; anything else is a 503 and no order.
  What remains: two networks colluding or both fed by one compromised upstream, and a correct but
  stale block (bounded: a read older than two minutes is refused). Three checks stand behind the
  server's read whatever served it: each pool within 1% of its Coinbase feed, the caps ($25 an
  order, $50 a wallet a day) and 0.5% slippage, and the visitor's own browser, which reads Base's
  RPC from its own address, rebuilds the calls, refuses any difference and simulates them
  (`eth_simulateV1`) before the wallet is asked. Setting the private endpoint removes the third
  parties from this path altogether.
- **The relayer key.** A stolen key, or a wrong request the relayer signs, records a wrong NAV.
  The fund issues and redeems at it, the lending market values collateral at it, the desks settle on
  it. The registry refuses a record dated ahead of the chain or before the last one, and nothing
  else: there is no cap on a record's move and no second publisher. Recovery is the administrator
  pausing the registry and naming a new publisher; wrong records stay visible.
- **The administrator key.** It cannot move or issue tokens. It can freeze every MAG7 transfer by
  pausing the fund, which also holds up the call desk's claims and the lending market's collateral
  and liquidations; it can stop records; and by naming a publisher or a minter it can do what they can.
- **Cloudflare.** It holds the relayer's, keeper's and faucet's keys as Worker secrets and serves
  the code users run. The geoblock trusts its country header.
- **No key at all:** `GrabitFeedNav`, `GrabitSessionGuard`, `GrabitIndicativeNav`, the two lending
  adapters (`GrabitMorphoOracle`, `GrabitGuardedAggregator`), `GrabitIndexFactory` and its indexes,
  both options desks, the pools, the hooks, the routers and the arbitrage contracts.

## When the feeds freeze

The NAV feeds update from Sunday 20:00 to Friday 20:00 New York, less NYSE holidays, and hold their
last value outside that (the guard's `FeedHours` mode, from the rounds recorded on Base). The app
records the NAV in a narrower window, 04:00–20:00 New York on trading days and to 17:00 on NYSE's
early-close days (the guard's `Extended` mode); the calendar in both runs to the end of 2028.

| Scenario | What happens | Fails closed? |
| --- | --- | --- |
| **Weekend, night** | No record is published outside the session (the app's calendar). An hour after the last record the fund, the lending market (loans, collateral withdrawals with a loan, liquidations) and the desks' sales and epoch starts refuse the NAV. The v4 pools follow the on-chain session guard: swaps away from the last NAV pay 1% rising to 5%, swaps toward it may not pass it, and after four days they stop. A desk whose epoch expires then settles on the first record of the next session, and on no other. On Base, the session guard's strict read reverts `MarketClosed`, and `GrabitFeedNav` answers until the oldest feed is 24 h 15 min old, then reverts. | Yes, except the constant-product pool, which has no NAV guard and trades at its own price throughout. |
| **Reopening gap** | Monday's first record can be far from Friday's. The v4 pool re-centres without trading; the range pool refuses swaps that end outside 5% of the new NAV until arbitrage brings it back; a loan at the 50% limit becomes liquidatable after a fall of about 23%, and a fall of about a half leaves debt that its collateral does not cover. | Prices are right again; losses from the gap fall on providers, writers and lenders. |
| **NYSE holiday, early close** | As a weekend, by the 2026–2028 calendar in the app and in the guard: full-day holidays are closed, and an early-close day is closed from 17:00, when the last NYSE venue stops. | Yes for what the calendar lists. **No for a closure it does not list** (an unscheduled closing): the frozen feed answer would be recorded as fresh every five minutes, and the guard would report the session open. From 2029 both the app and the guard report closed. |
| **Feed pause** (a corporate action in flight) | The feed keeps answering its last value. The publisher reads the OracleRegistry's pause flag and the API and records nothing; `GrabitFeedNav` reports `ConstituentPaused`; the one-click buy is refused. | Yes for MAG7. **No for indexes** made by the factory, which do not read the pause flag and keep answering. |
| **Multiplier change** (a split, a dividend) | The feed's answer already includes the multiplier, so the NAV is continuous across the change. The app pins each token's multiplier and stops recording when the API reports another, until the pin is updated. | Yes: records stop until a person confirms the new multiplier. |
| **Publisher or every RPC endpoint down** | No record. The contracts stop an hour later as on a weekend; in session the v4 pools stop too. One endpoint down or rate limited moves the server to the next. | Yes. |

## Out of scope

The one-click basket buy on Base mainnet; the web app's own security (script policy, the assistant,
the paymaster proxy); key storage and rotation; Uniswap's, Aerodrome's and Coinbase's contracts;
and whether any of this may be offered where a visitor lives.
