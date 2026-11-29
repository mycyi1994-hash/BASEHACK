import { NOT_DEPLOYED_MAINNET } from "@/lib/deployment";
import { VAULT_SIMULATION as RUN } from "@/lib/vault/recorded";

// "Real tokens": the in-kind vault's recorded simulation against the real Coinbase tokenized stocks on
// Base mainnet (lib/vault/recorded.ts, written by `npm run simulate:vault` from the run in
// fixtures/base-tokenized-stocks/vault-simulation.json). Facts of that one run; the vault is not deployed.

const tokens = (units: string) => { const value = BigInt(units); return `${value / 100_000_000n}.${(value % 100_000_000n).toString().padStart(8, "0")}`; };
const shares = (units: string) => (Number(units) / 1e6).toFixed(2);
const multiplier = (wad: string) => (Number(BigInt(wad) / 10n ** 12n) / 1e6).toFixed(4);
const when = (iso: string) => `${new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })}, ${iso.slice(11, 16)} UTC`;

export function RealTokens() {
  const block = RUN.blockNumber.toLocaleString("en-US");
  const symbols = RUN.legs.map(leg => leg.symbol);
  const left = RUN.legs[0].left;
  return <article id="real-tokens" className="grb-base-item" aria-labelledby="base-real-tokens">
    <header><div><h3 id="base-real-tokens">Real tokens</h3><span className="grb-base-chain">Base mainnet · simulated on the public node, nothing sent</span></div><span className="grb-badge is-muted">UNAVAILABLE</span></header>
    <p className="grb-base-state" role="status">GrabitBasketVault, the in-kind vault: {NOT_DEPLOYED_MAINNET.toLowerCase()}, and no deployment is planned. What follows is one recorded simulation at Base block {block} ({when(RUN.blockTime)}), not a live reading.</p>
    <p>The vault was simulated end to end against the real {symbols.slice(0, -1).join(", ")} and {symbols[symbols.length - 1]} and Aerodrome’s pools with the public Base node’s <code>eth_simulateV1</code>. A simulated account with ${Number(RUN.usdcMicros) / 1e6} of simulated USDC deployed the vault, bought the seven tokens through the pools’ router, created {shares(RUN.shares)} shares by delivering them, and redeemed all of them from two accounts. Every token came back except {left} base units of each (0.0000000{left} of a token), the vault’s rounding allowance. {RUN.checks.passed} of {RUN.checks.total} checks passed.</p>
    <div className="grb-data-table-scroll"><table className="grb-table" aria-label="Recorded in-kind simulation, token amounts"><thead><tr><th>Token</th><th>Bought on Aerodrome</th><th>Delivered to the vault</th><th>Returned on redemption</th><th>Left in the vault</th></tr></thead><tbody>
      {RUN.legs.map(leg => <tr key={leg.symbol}><td>{leg.symbol}</td><td>{tokens(leg.bought)}</td><td>{tokens(leg.delivered)}</td><td>{tokens(leg.returned)}</td><td>{tokens(leg.left)}</td></tr>)}
    </tbody></table></div>
    <p>Two more simulations show how the tokens’ own rules reach the vault. A token’s multiplier is a display scale: with {RUN.multiplier.map(row => `${row.symbol}’s set from ${multiplier(row.before)} to ${multiplier(row.after)}`).join(" and ")} between creation and redemption, the balances the vault counts did not change and the redemption paid the same amounts. The tokens’ issuer keeps a transfer {RUN.blocklist.policyKind}: with the vault placed on it in the simulation, a transfer to the vault reverted <code>{RUN.blocklist.transferIn}</code> and <code>redeem</code> reverted <code>{RUN.blocklist.redeem}</code>, so the issuer’s policy could freeze every token such a vault holds.</p>
    <figure className="grb-code"><figcaption>Reproduce it (reads only, no key)</figcaption><pre tabIndex={0} role="region" aria-label="Real tokens code"><code>{`npm ci && (cd onchain && npm ci)
npm run simulate:vault   # eth_simulateV1 on https://mainnet.base.org at the latest block
# the recorded answers: fixtures/base-tokenized-stocks/vault-simulation.json`}</code></pre></figure>
  </article>;
}
