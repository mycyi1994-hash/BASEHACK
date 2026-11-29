/**
 * The Worker's RPC endpoints for Base mainnet and Base Sepolia, and their installation
 * (worker/index.ts calls `installServerRpc(env)` before it serves a request or runs a cron).
 *
 * Order per chain:
 *   1. A private endpoint from a Worker **secret**, when set: `BASE_MAINNET_RPC_URL` for Base (8453),
 *      `BASE_SEPOLIA_RPC_URL` for Base Sepolia (84532; the older `SETTLEMENT_RPC_URL` is read as the
 *      same thing when the new name is unset). Such a URL carries the provider's key, so it is never
 *      sent to the browser, never logged and never put in an answer or an error: what is published is
 *      a label, "private:<provider's domain>" (for example `private:alchemy.com`).
 *   2. The pinned public endpoints below, the chain's own public RPC first. That first one is also
 *      the URL every reader names and the only one the browser uses.
 *
 * The pinned public endpoints were read on 29 Nov 2026 from the build host and from a Worker with
 * one batch of `eth_chainId` + `eth_blockNumber` (+ `eth_call`), answering chain 8453 / 84532, and at
 * one block gave the same block hash, feed round and pool price as Base's own RPC; the refusals seen
 * from others are in fixtures/base-tokenized-stocks/rpc-refusals.json.
 *
 * A third-party endpoint can answer anything. So a record priced through one is read again from a
 * second endpoint before it is published (lib/stocks/feed-source.ts), and the one-click server quote,
 * whose minimums a visitor's real funds follow, never uses one (`own`, lib/oneclick/server.ts): with
 * no private endpoint and Base's own RPC refusing, no order is prepared.
 */
import { SETTLEMENT_CHAINS } from "../chains";
import { BASE_MAINNET } from "../stocks/constituents";
import { createRpcFailover, type FailoverOptions, type RpcChain, type RpcEndpoint } from "./failover";
import { installRpcTransport, installedRpcTransport, type RpcTransport } from "./transport";

const BASE_SEPOLIA = SETTLEMENT_CHAINS["base-sepolia"];

/**
 * Public, keyless endpoints run by third parties, in the order they are tried after the chain's own
 * public RPC. Chosen by what answers a Worker (fixtures/base-tokenized-stocks/rpc-cloudflare-egress.json,
 * 29 Nov 2026): from Cloudflare's shared addresses, mainnet.base.org, base-rpc.publicnode.com,
 * base.gateway.tenderly.co and base.meowrpc.com refuse most or all of a read's batches, while these
 * three answered every batch of every pass: bloXroute's, and two gateways of the Pocket network
 * (Nodies', then the network's own). Base Sepolia's public RPC answers a Worker, so its list is short.
 */
export const PUBLIC_RPC_FALLBACKS = {
  [BASE_MAINNET.chainId]: ["https://base.rpc.blxrbdn.com", "https://base-pokt.nodies.app", "https://base.api.pocket.network"],
  [BASE_SEPOLIA.chainId]: ["https://base-sepolia-rpc.publicnode.com", "https://base-sepolia.gateway.tenderly.co"],
} as const;

export type RpcEnv = { BASE_MAINNET_RPC_URL?: string; BASE_SEPOLIA_RPC_URL?: string; SETTLEMENT_RPC_URL?: string };

const publicEndpoint = (url: string, thirdParty: boolean): RpcEndpoint => ({ url, label: new URL(url).host, ...(thirdParty ? { thirdParty } : {}) });

/**
 * A secret's URL as an endpoint, or null when it is empty or not an https URL without credentials.
 * The label is the provider's domain only (the last two names of the host): a subdomain can name the
 * account or the endpoint, and the path or query carries the key.
 */
export function privateEndpoint(value: string | undefined): RpcEndpoint | null {
  const text = value?.trim();
  if (!text) return null;
  let url: URL;
  try { url = new URL(text); } catch { return null; }
  if (url.protocol !== "https:" || url.username || url.password || !url.hostname.includes(".")) return null;
  return { url: url.href, label: `private:${url.hostname.split(".").slice(-2).join(".")}` };
}

const same = (a: string, b: string) => a.replace(/\/+$/, "") === b.replace(/\/+$/, "");

/** The two chains with their endpoints in order. `problems` names (never quotes) a secret that was ignored. */
export function serverRpcChains(env: RpcEnv): { chains: RpcChain[]; problems: string[] } {
  const problems: string[] = [];
  const chain = (target: { chainId: number; name: string; rpcUrl: string }, secrets: readonly (keyof RpcEnv)[]): RpcChain => {
    const publics = [publicEndpoint(target.rpcUrl, false), ...PUBLIC_RPC_FALLBACKS[target.chainId as keyof typeof PUBLIC_RPC_FALLBACKS].map(url => publicEndpoint(url, true))];
    const name = secrets.find(key => env[key]?.trim());
    const secret = name ? privateEndpoint(env[name]) : null;
    if (name && !secret) problems.push(`${name} is set but is not an https URL; it is ignored and the public ${target.name} endpoints are used`);
    // A secret that only repeats a public endpoint adds nothing and stays public in the records.
    const first = secret && !publics.some(endpoint => same(endpoint.url, secret.url)) ? [secret] : [];
    return { chainId: target.chainId, name: target.name, publicUrl: target.rpcUrl, endpoints: [...first, ...publics] };
  };
  return {
    chains: [chain(BASE_MAINNET, ["BASE_MAINNET_RPC_URL"]), chain(BASE_SEPOLIA, ["BASE_SEPOLIA_RPC_URL", "SETTLEMENT_RPC_URL"])],
    problems,
  };
}

export function createServerRpc(env: RpcEnv, options: FailoverOptions = {}): RpcTransport {
  const { chains, problems } = serverRpcChains(env);
  for (const problem of problems) (options.log ?? (line => console.warn(line)))(problem);
  return createRpcFailover(chains, options);
}

let installedFor: string | null = null;

/**
 * Installs the failover transport for this isolate; later calls with the same settings keep the one
 * already installed, with its chain checks and cool-downs.
 */
export function installServerRpc(env: RpcEnv, options: FailoverOptions = {}): RpcTransport {
  const key = JSON.stringify([env.BASE_MAINNET_RPC_URL ?? "", env.BASE_SEPOLIA_RPC_URL ?? "", env.SETTLEMENT_RPC_URL ?? ""]);
  const current = installedRpcTransport();
  if (current && installedFor === key) return current;
  const transport = createServerRpc(env, options);
  installRpcTransport(transport);
  installedFor = key;
  return transport;
}

/** Removes the transport; for tests. */
export function uninstallServerRpc(): void {
  installRpcTransport(null);
  installedFor = null;
}
