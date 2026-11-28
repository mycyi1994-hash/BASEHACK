/**
 * The Worker-side paymaster proxy (CDP's "Paymaster proxy" guide,
 * docs.cdp.coinbase.com/paymaster/guides/paymaster-proxy): the wallet calls `/api/paymaster/<ticket>`
 * with ERC-7677 JSON-RPC, and only a request that passes our checks is forwarded to the CDP paymaster
 * URL, which stays a Worker secret (`CDP_PAYMASTER_URL`) and never reaches the browser.
 *
 * Checks, in order: a configured paymaster; the visitor's rate (per minute); one request, one of
 * the two ERC-7677 methods; the ticket (this wallet, today, issued after the geoblock and the
 * attestation); the policy (lib/paymaster/policy.ts: Base Sepolia, our contracts and selectors, exact
 * approvals); the wallet's and the site's daily counts. The geoblock itself runs before this, in the
 * Worker and the route.
 */
import { sha256Hex } from "../engine/fixed";
import type { Deployment } from "../deployment";
import { checkPaymasterRequest, readPaymasterRequest, sponsorPolicy } from "./policy";
import { readTicket } from "./ticket";

type D1 = {
  prepare(query: string): { bind(...values: unknown[]): { first<T>(): Promise<T | null>; run(): Promise<unknown> } };
};

export const PAYMASTER_CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "86400" };

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...PAYMASTER_CORS } });
/** A JSON-RPC error the wallet shows; HTTP 200, as JSON-RPC errors are. */
const rpcError = (id: unknown, code: number, message: string) => json({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

export type ProxyInput = {
  paymasterUrl: string | null | undefined;
  db: D1 | null | undefined;
  ticket: string;
  body: unknown;
  visitor: string;
  now: Date;
  pins: Deployment;
  limits: { perWalletPerDay: number; perSitePerDay: number; perVisitorPerMinute: number };
  fetcher?: typeof fetch;
};

async function bump(db: D1, key: string, at: string): Promise<number> {
  await db.prepare("INSERT INTO engine_state (key, value, updated_at) VALUES (?, '1', ?) ON CONFLICT(key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT), updated_at = excluded.updated_at").bind(key, at).run();
  return Number((await db.prepare("SELECT value FROM engine_state WHERE key = ?").bind(key).first<{ value: string }>())?.value ?? 0);
}

export async function proxyPaymaster(input: ProxyInput): Promise<Response> {
  const { paymasterUrl, db, body, now, limits } = input;
  if (!paymasterUrl || !db) return json({ error: "Gas sponsorship is not configured here.", code: "not_configured" }, 404);
  const at = now.toISOString();
  const minute = at.slice(0, 16);
  const visitorKey = `paymaster:visitor:${minute}:${(await sha256Hex(`${minute}:${input.visitor}`)).slice(0, 32)}`;
  if (await bump(db, visitorKey, at) > limits.perVisitorPerMinute) return json({ error: "Too many requests. Try again in a minute.", code: "rate_limited" }, 429);

  if (Array.isArray(body)) return rpcError(null, -32600, "Send one request at a time.");
  const request = readPaymasterRequest(body);
  if (!request) return rpcError((body as { id?: unknown } | null)?.id, -32601, "Only pm_getPaymasterStubData and pm_getPaymasterData with a user operation are answered here.");

  const owner = await readTicket(paymasterUrl, input.ticket, now);
  if (!owner || owner !== request.sender) return rpcError(request.id, -32001, "This sponsorship ticket is not valid for this wallet today. Reload the page and try again.");

  const verdict = checkPaymasterRequest(request, sponsorPolicy(input.pins));
  if (!verdict.ok) return rpcError(request.id, -32002, `Not sponsored: ${verdict.reason}`);

  // Every operation starts with a stub request (ERC-7677), so that is what the daily counts count.
  if (!request.final) {
    const day = at.slice(0, 10);
    if (await bump(db, `paymaster:wallet:${day}:${request.sender}`, at) > limits.perWalletPerDay) return rpcError(request.id, -32003, "This wallet has used today's sponsored transactions. Gas is paid by your wallet until 00:00 UTC.");
    if (await bump(db, `paymaster:site:${day}`, at) > limits.perSitePerDay) return rpcError(request.id, -32003, "Today's sponsored transactions here have run out. Gas is paid by your wallet until 00:00 UTC.");
  }

  let upstream: Response;
  try {
    upstream = await (input.fetcher ?? fetch)(paymasterUrl, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) });
  } catch {
    return rpcError(request.id, -32603, "The paymaster is unavailable right now. Gas is paid by your wallet.");
  }
  const text = await upstream.text();
  // The CDP answer as it came, never its URL (it carries the client key).
  return new Response(text, { status: upstream.ok ? 200 : upstream.status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...PAYMASTER_CORS } });
}
