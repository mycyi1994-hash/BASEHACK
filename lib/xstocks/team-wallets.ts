import { deployment } from "../deployment";

/**
 * Wallets run by the Ganymede team, left out of the usage figures (lib/xstocks/usage.ts) so they
 * show only what other wallets did: the operator wallets lib/deployment.ts pins (none yet on Base
 * Sepolia). Addresses only; no key is kept here.
 */
export function teamWallets(): Record<string, string> {
  const pins = deployment();
  const named: Array<[string | null, string]> = [
    [pins.administrator, "Ganymede administrator"],
    [pins.relayer, "Settlement relayer"],
    [pins.keeper, "Arbitrage keeper"],
    [pins.faucet, "Test ETH faucet"],
  ];
  return Object.fromEntries(named.filter((entry): entry is [string, string] => entry[0] !== null));
}
