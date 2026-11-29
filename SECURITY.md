# Security

MAG7 is a demo fund on Base Sepolia. It is bought with demo dollars (dUSD) that have no value, and no real asset, deposit or payment is held anywhere. The contracts are not audited. This file says who can do what, what we trust, how it is tested, and how to report a problem.

## Who can do what

Every role below can be read from the contracts on Base Sepolia once they are deployed there (none is yet); the developer page (`/developers#proof-controls`) reads them in your browser and shows whether anything is paused. No administrator can issue MAG7, change a recorded NAV or move anyone's MAG7 or demo dollars.

| Contract | Roles | What they can do | What nobody can do |
| --- | --- | --- | --- |
| `GrabitNavRegistry` | administrator, publisher (the settlement relayer) | The publisher adds NAV records. The administrator can pause new records, name the publisher, and hand over administration in two steps. | Edit or delete a published record. |
| `GrabitBasketFund` (MAG7) | administrator | Pause investing and redeeming; hand over administration in two steps. | Issue MAG7 except by investing at the latest recorded NAV; redeem at another price; move a holder's MAG7. |
| `GrabitDemoDollar` (dUSD) | administrator, minter (the MAG7 fund) | Anyone claims 10,000 dUSD once a day. The minter issues dUSD for redemptions; the administrator names the minter. | Give dUSD a value or exchange it for money. |
| `GrabitLendingMarket` | administrator | Pause new lending, borrowing and collateral; hand over administration in two steps. | Block repaying, withdrawing or liquidating (a pause never does); move a depositor's MAG7 or dUSD. |
| `GrabitMag7Pool` | none | — | Pause it, change its 0.30% fee or move its liquidity. |
| `GrabitNavArbitrage` | none | Anyone closes the pool's gap to the NAV through the fund in one transaction. | Keep anything between trades. |
| `GrabitNavFeed` | none | Serves the registry's MAG7 NAV in Chainlink's `AggregatorV3Interface`. | Configure it. |
| `GrabitRwaLiquidityHook` | none | Moves its Uniswap v4 pool to each NAV record and holds liquidity for its depositors. | Call its hooks except through Uniswap's PoolManager; move depositors' liquidity. |
| `GrabitV4Router` | none | Swaps on a v4 pool for whoever calls it, with the least they accept and a deadline. | Keep anything between transactions. |
| `GrabitRangeLiquidityHook` | none | Opens each provider's bins near the NAV and closes them for their owner at any time, with their tokens and fees. | Call its hooks except through Uniswap's PoolManager; move another provider's position; let a swap leave the price more than about 5% from the NAV. |
| `GrabitRangeArbitrage` | none | Anyone brings the range pool back to the NAV through the fund in one transaction, making up the fund's $10 minimum when the pool pays less. | Keep anything between trades; take demo dollars from anyone but its caller. |
| Uniswap v4 `PoolManager` | owner | Uniswap v4-core as published; the owner can set Uniswap's protocol fee, left at zero. | Move pool liquidity or change the hook. |

Administrator actions on the deployed contracts are taken only with the project owner's approval.

## What you trust

- **The prices.** The NAV is the basket's stock prices from the price source, recorded every five minutes by the relayer's key. Anyone can recompute each record from its published holdings and compare the prices with a second source; a price wrong in both sources would pass.
- **The publisher key.** A stolen publisher key could record a wrong NAV, at which the fund would issue and redeem and the lending market would value collateral, until the administrator paused the registry and named a new publisher. Nothing on chain caps how far one record moves the NAV: the browser's comparison with the second price source shows such a record as disagreeing, and records cannot be rewritten afterwards, so a wrong one stays visible. Before real money, the registry would cap each record's move, take records from more than one publisher, and the administrator would be a multisig behind a timelock.
- **Freshness.** The fund and the lending market refuse a NAV more than one hour old, so a stalled publisher stops wallet orders and new loans rather than filling them at an old price. Repaying and withdrawing never depend on it except where collateral must be valued, and liquidations wait for a fresh NAV too: a loan opened at the 50% limit is liquidatable at 65%, so the NAV would have to fall about 23% during a stall before a loan could be liquidated, and 50% before one was short of collateral. If the chain stops producing blocks, transactions sent meanwhile may never be included while some RPC nodes keep counting them, so no record lands; the fund, the lending market and the two NAV-guarded pools then stop as designed, and only the constant-product pool trades, drifting from the NAV. The relayer and the keeper detect transactions the chain has not taken (more ahead of the chain than one queue keeps in flight, or the oldest waiting two minutes) and send again from the chain's own count, paying enough to replace any copy a node still holds.
- **The web app.** It builds every transaction in your browser, dry-runs it, and asks your wallet to sign; it never holds a key of yours. Public requests cannot gain operator access, and public GET requests never write to the server's database. Every response refuses MIME sniffing and carries HSTS, and pages refuse to be framed by another site (only the badges under `/embed/` may be). Every script the pages write carries a nonce made for that response; the script policy built on it (`script-src 'self' 'nonce-…'`: this site's files, or inline with the nonce) is reported in `Content-Security-Policy-Report-Only` rather than enforced, because enforced it would also refuse `eval` inside a wallet's injected provider (measured with a test extension), and it waits for a test with the wallets people use, in their extensions and apps.
- **The one-click basket buy (real funds, Base mainnet).** The one place real funds move, and they are yours, from your own wallet: an approval of exactly the order's USDC to Aerodrome's Slipstream swap router (`0x9Ee35Bf1bd69a03c6F0393582030fCe8Bb93D418`), then one swap per stock to your own address, each with a minimum from a fresh quote and a ten-minute deadline. Grabit holds no key and no funds on Base mainnet. You trust the tokens, the pools and the router (other parties' contracts, which we have not audited), the public Base RPC the quotes are read from, and this site's code to build the calls it shows: the page rebuilds the server's calls, refuses any difference or an approval that is not the reviewed total, and simulates them before your wallet opens. The limits ($25 an order, $50 a wallet a day, counted on the server) bound what one order prepared here can spend; they are not a control on your wallet. Enabled by the owner's decision of 29 Nov 2026 and not yet used with a real wallet (`lib/oneclick/`).

## How it is tested

- Contract tests in `onchain/test`, run with `npm test` in `onchain/`.
- Invariant fuzzing of the v4 hook (providers lose nothing at the NAV between records), of the range hook (the hook and its arbitrage hold nothing, the pool manager always holds what the positions are owed, no swap leaves the NAV's band, each close pays what was owed, and everyone can leave) and of the lending market (books balance, the market holds and is owed what it owes lenders, no loan is opened or left past its limit, only loans past the threshold are liquidated, a pause never blocks an exit, and everyone can leave at the end). Run longer with `HOOK_FUZZ_SEEDS`/`HOOK_FUZZ_STEPS`, `RANGE_FUZZ_SEEDS`/`RANGE_FUZZ_STEPS` and `LENDING_FUZZ_SEEDS`/`LENDING_FUZZ_STEPS`.
- Slither over every contract (`npm run analyze` in `onchain/`).
- Each contract's source is to be verified on Basescan when it is deployed to Base Sepolia (`npm run verify:export` in `onchain/` writes the files for the manual form).

## Reporting a vulnerability

Please report privately through GitHub's **Report a vulnerability** on this repository's Security tab, not in a public issue. Include the contract or page, the steps, and what an attacker gains. We aim to reply within three days. As everything is on testnet with demo dollars, there is no bounty.
