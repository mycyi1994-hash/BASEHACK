import type { Chain } from "viem";

/**
 * The one RPC endpoint the relayer and the keeper read, simulate and send through.
 *
 * The chain's public RPC (https://sepolia.base.org) limits requests per caller address, and a Worker
 * leaves Cloudflare from addresses it shares with every other Worker, so it can be refused there. The
 * remedy is a private endpoint in the **secret** `BASE_SEPOLIA_RPC_URL` (the same name the app Worker
 * uses; the older `SETTLEMENT_RPC_URL` is read when it is unset). The URL carries the provider's key:
 * it is never logged and never put in an answer.
 *
 * One endpoint only, by design. The signer's nonce queue (submitter.ts, keeper.ts) counts on one
 * node's view of `latest` and `pending`, and a transaction that timed out at one endpoint must not be
 * sent again through another outside that queue. So the relayer does not rotate through public
 * endpoints as the app's read-only failover does (lib/rpc/ in the app); the app keeps asking with the
 * same Idempotency-Key until the relayer answers.
 */
export type RpcEnv = { BASE_SEPOLIA_RPC_URL?: string; SETTLEMENT_RPC_URL?: string };

const NAMES = ["BASE_SEPOLIA_RPC_URL", "SETTLEMENT_RPC_URL"] as const;

/** The secret's URL when it is an https URL without credentials, else null. */
function privateUrl(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

/** Which setting names the endpoint: a secret's name, or "public" for the chain's own RPC. Never the URL. */
export function settlementRpcSource(env: RpcEnv): (typeof NAMES)[number] | "public" {
  const name = NAMES.find((key) => env[key]?.trim());
  return name && privateUrl(env[name]!.trim()) ? name : "public";
}

export function settlementRpcUrl(env: RpcEnv, chain: Chain): string {
  const name = NAMES.find((key) => env[key]?.trim());
  if (!name) return chain.rpcUrls.default.http[0];
  const url = privateUrl(env[name]!.trim());
  // A malformed secret must not stop settlements, and its value must not reach a log.
  if (!url) console.error(`${name} is set but is not an https URL; it is ignored and the public ${chain.name} RPC is used`);
  return url ?? chain.rpcUrls.default.http[0];
}
