/**
 * Two-endpoint agreement: a fetch that answers a block-pinned JSON-RPC read only when two endpoints
 * on **different networks** give the same answer.
 *
 * Why. A third-party RPC endpoint can answer anything. One read through one of them is not enough
 * for a figure a visitor's real funds follow (the one-click server quote, lib/oneclick/server.ts).
 * Two endpoints run by unrelated networks that return the same block hash and byte-identical call
 * results at that block would both have to lie in the same way at the same moment.
 *
 * The rule, per request (one call or a batch):
 *   - `eth_blockNumber` picks the block and is asked of the first endpoint only: the second may be a
 *     block ahead or behind, and nothing is trusted from the number itself, since every later read
 *     names that block and is compared.
 *   - `eth_chainId` must be equal on both.
 *   - `eth_getBlockByNumber(<number>)` must give the same `hash`, `number`, `parentHash` and
 *     `timestamp` on both (providers differ in the optional header fields they add). The agreed hash
 *     is kept in `blocks`, so the caller can require that the block it used was compared.
 *   - `eth_call` at a block **number** must return byte-identical data on both, or revert on both.
 *   - Anything else (a read at "latest", a log query, a transaction) is refused: it cannot be compared.
 *
 * A second endpoint that has not reached the block yet is asked again a few times. Any difference,
 * an unanswered request, or a refused method throws `RpcDisagreement`; the caller prepares nothing.
 * Messages carry labels and block numbers only, never a URL.
 *
 * This file knows no endpoint and no environment; lib/rpc/server.ts chooses the pair.
 */
import { RPC_HOST_HEADER } from "./failover";

export type AgreementSide = {
  /** A fetch that reaches this side's endpoint(s) only. */
  fetch: typeof fetch;
  /** Who runs it. The two sides of a pair must differ here. */
  network: string;
};

export class RpcDisagreement extends Error {}

export type Agreement = {
  fetch: typeof fetch;
  /** Block tag (0x…) → the block hash both networks returned for it. */
  blocks: Map<string, string>;
  /** The endpoint labels that served, first side then second, as the failover names them. */
  hosts: () => string[];
  /** How many calls both networks answered identically. */
  compared: () => number;
};

type Call = { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown };
type Entry = { id?: unknown; result?: unknown; error?: { code?: unknown } | null };

const BLOCK_NUMBER = /^0x[0-9a-f]+$/i;
const HEADER_FIELDS = ["hash", "number", "parentHash", "timestamp"] as const;
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/** The block a call is pinned to, or null when it is not a read this rule can compare. */
function pinnedBlock(call: Call): string | null {
  const params = Array.isArray(call.params) ? call.params : [];
  const tag = call.method === "eth_call" ? params[1] : call.method === "eth_getBlockByNumber" ? params[0] : null;
  return typeof tag === "string" && BLOCK_NUMBER.test(tag) ? tag.toLowerCase() : null;
}

const entryOf = (payload: unknown, call: Call, single: boolean): Entry | null => {
  const entry = single ? payload : Array.isArray(payload) ? payload.find(item => (item as Entry | null)?.id === call.id) : null;
  return entry && typeof entry === "object" && !Array.isArray(entry) && (entry as Entry).id === call.id ? entry as Entry : null;
};

/** Whether the second side simply does not have the block yet: no answer, an error where the first had a result, or a null header. */
const notThere = (first: Entry, second: Entry | null) => !second || (second.error != null && first.error == null) || (second.result === null && first.result !== null);

/** Why two answers to one call differ, or null when they are the same. */
function difference(call: Call, first: Entry, second: Entry): string | null {
  if (first.error != null || second.error != null) return first.error != null && second.error != null ? null : "one network answered and the other returned an error";
  if (call.method === "eth_getBlockByNumber") {
    const [a, b] = [first.result, second.result] as (Record<string, unknown> | null)[];
    if (!a || !b || typeof a !== "object" || typeof b !== "object") return "a block header is missing";
    const missing = HEADER_FIELDS.find(name => typeof a[name] !== "string" || typeof b[name] !== "string");
    if (missing) return `a block header has no ${missing}`;
    const field = HEADER_FIELDS.find(name => String(a[name]).toLowerCase() !== String(b[name]).toLowerCase());
    return field ? `the block's ${field} differs` : null;
  }
  if (typeof first.result !== "string" || typeof second.result !== "string") return "an answer is not hex data";
  return first.result.toLowerCase() === second.result.toLowerCase() ? null : "the returned data differs";
}

export function agreeingFetch(first: AgreementSide, second: AgreementSide, options: { attempts?: number; waitMs?: number; wait?: (ms: number) => Promise<void> } = {}): Agreement {
  // Two gateways of one network are one witness, not two.
  if (!first.network || !second.network || first.network === second.network) throw new RpcDisagreement(`The two RPC endpoints must be on different networks (both are ${first.network || "unnamed"}).`);
  const attempts = options.attempts ?? 4;
  const waitMs = options.waitMs ?? 400;
  const wait = options.wait ?? sleep;
  const blocks = new Map<string, string>();
  const served = new Map<AgreementSide, Set<string>>([[first, new Set()], [second, new Set()]]);
  let compared = 0;
  const pair = `${first.network} and ${second.network}`;

  const ask = async (side: AgreementSide, input: RequestInfo | URL, init: RequestInit | undefined, body: unknown) => {
    const response = await side.fetch(input, { ...init, body: JSON.stringify(body) });
    const text = await response.text();
    const host = response.headers.get(RPC_HOST_HEADER);
    if (response.ok && host) served.get(side)!.add(host);
    let payload: unknown = null;
    try { payload = JSON.parse(text); } catch { /* judged below as no answer */ }
    return { response, text, payload };
  };

  const fetcher: typeof fetch = async (input, init) => {
    if (typeof init?.body !== "string") throw new RpcDisagreement("A JSON-RPC request body must be a string.");
    const request = JSON.parse(init.body) as Call | Call[];
    const single = !Array.isArray(request);
    const calls = single ? [request as Call] : request as Call[];
    for (const call of calls) {
      if (call.method === "eth_chainId" || call.method === "eth_blockNumber") continue;
      if (!pinnedBlock(call)) throw new RpcDisagreement(`${typeof call.method === "string" ? call.method : "A request"} is not a read at a block number, so two networks cannot be compared on it.`);
    }
    const checked = calls.filter(call => call.method !== "eth_blockNumber");
    // The block is chosen by the first side; everything read at it is asked of both, at the same time.
    const theirBody = single ? checked[0] : checked;
    const theirFirst = checked.length ? ask(second, input, init, theirBody) : null;
    theirFirst?.catch(() => {});
    const mine = await ask(first, input, init, request);
    if (!mine.response.ok) return new Response(mine.text, { status: mine.response.status, headers: { "Content-Type": "application/json" } });
    if (theirFirst) {
      for (let attempt = 1; ; attempt += 1) {
        const theirs = await (attempt === 1 ? theirFirst : ask(second, input, init, theirBody)).catch(() => ({ response: new Response(null, { status: 503 }), text: "", payload: null }));
        const pairs = checked.map(call => ({ call, a: entryOf(mine.payload, call, single), b: theirs.response.ok ? entryOf(theirs.payload, call, single) : null }));
        const unanswered = pairs.find(({ a }) => !a);
        if (unanswered) throw new RpcDisagreement(`The ${first.network} endpoint did not answer every request.`);
        const behind = pairs.find(({ a, b }) => notThere(a!, b));
        if (behind) {
          if (attempt < attempts) { await wait(waitMs); continue; }
          throw new RpcDisagreement(`Only one of two RPC networks (${pair}) answered${pinnedBlock(behind.call) ? ` at block ${Number(BigInt(pinnedBlock(behind.call)!))}` : ""}; a quote needs both.`);
        }
        for (const { call, a, b } of pairs) {
          const why = difference(call, a!, b!);
          if (why) throw new RpcDisagreement(`Two RPC networks (${pair}) disagree on ${String(call.method)}${pinnedBlock(call) ? ` at block ${Number(BigInt(pinnedBlock(call)!))}` : ""}: ${why}.`);
          if (call.method === "eth_getBlockByNumber" && a!.result) blocks.set(pinnedBlock(call)!, String((a!.result as { hash: string }).hash).toLowerCase());
          compared += 1;
        }
        break;
      }
    }
    return new Response(mine.text, { status: mine.response.status, headers: { "Content-Type": "application/json" } });
  };
  return { fetch: fetcher, blocks, hosts: () => [...served.get(first)!, ...served.get(second)!], compared: () => compared };
}
