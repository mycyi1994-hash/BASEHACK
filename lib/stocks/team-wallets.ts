import { deployment } from "../deployment";

/**
 * Wallets the team uses to test the deployed app, by lowercase address: they hold no role on any
 * contract and are not in the pins, so they are named here. Their activity is the team's, never
 * an outside wallet's.
 *
 *   - the end-to-end test wallet of `npm run e2e:sepolia` (scripts/e2e-sepolia.mjs), Base Sepolia
 *     only, first used on 30 Nov 2026 against the live deployment.
 *
 * Addresses only; no key is kept here.
 */
export const TEAM_TEST_WALLETS: Readonly<Record<string, string>> = {
  "0x15b94d3370194bfa3238f08f467063712079e8cc": "End-to-end test wallet",
};

/**
 * Wallets run by the Basegate team, left out of the usage figures (lib/stocks/usage.ts) so they
 * show only what other wallets did: the operator wallets lib/deployment.ts pins (the
 * administrator, the relayer, the keeper and the faucet, once deployed) and the team's test
 * wallets above. Addresses only; no key is kept here.
 */
export function teamWallets(): Record<string, string> {
  const pins = deployment();
  const named: Array<[string | null, string]> = [
    [pins.administrator, "Basegate administrator"],
    [pins.relayer, "Settlement relayer"],
    [pins.keeper, "Arbitrage keeper"],
    [pins.faucet, "Test ETH faucet"],
  ];
  return { ...Object.fromEntries(named.filter((entry): entry is [string, string] => entry[0] !== null)), ...TEAM_TEST_WALLETS };
}
