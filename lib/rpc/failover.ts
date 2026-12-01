/**
 * Server-side JSON-RPC failover for Base mainnet and Base Sepolia.
 *
 * Why: https://mainnet.base.org limits requests per caller address, and a Worker leaves Cloudflare
 * from addresses it shares with every other Worker, so the server's reads were refused ("rate limit")
 * while a visitor's browser, on its own address, read the same RPC without trouble.
 *
 * What it does. Each chain has an ordered list of endpoints: a private one from a Worker secret
 * first when set, then the pinned public ones (lib/rpc/server.ts). A request a reader addresses to
 * the chain's public RPC URL is sent to the first endpoint that is not cooling down; when that one is
 * rate limited, refuses, errors, times out or answers with something that is not the JSON-RPC answer
 * to the request, the next is tried, and the failing one is left alone for a short while. Before an
 * endpoint is used at all it must answer `eth_chainId` with the chain's id (kept for the isolate), so
 * an endpoint for another network is never read. One upstream request at a time: the readers' own
 * "one batch at a time" pacing and their retries are unchanged.
 *
 * A request that sends a transaction (the faucet's `eth_sendRawTransaction`) moves on only when the
 * endpoint plainly refused it. After a timeout or a server error it may have been taken, so it is
 * not sent a second time.
 *
 * What a caller sees. The answer of the endpoint that served it, with headers naming that endpoint
 * (a label, never a URL: a private endpoint's URL carries its key). When every endpoint failed: HTTP
 * 429 if any of them was rate limited, so the readers' pause-and-retry runs, otherwise 503; the body
 * names labels and reasons only. Nothing an endpoint or the network said is ever thrown or logged
 * verbatim, because such text can quote the URL.
 *
 * This file knows no environment and holds no secret; tests give it endpoints and a fetch.
 */
import type { RpcServed, RpcTransport } from "./transport";

/** `thirdParty`: a public fallback run by someone other than the chain or the operator. */
export type RpcEndpoint = { url: string; label: string; thirdParty?: boolean };
export type RpcChain = { chainId: number; name: string; publicUrl: string; endpoints: readonly RpcEndpoint[] };

/** Response headers naming the endpoint that served a JSON-RPC answer. */
export const RPC_HOST_HEADER = "x-grabit-rpc-host";
export const RPC_RANK_HEADER = "x-grabit-rpc-rank";
export const RPC_CHAIN_HEADER = "x-grabit-rpc-chain";

/** How long a failing endpoint is left alone, and a wrong-chain or misconfigured one. */
export const RPC_COOLDOWN_MS = 60_000;
export const RPC_WRONG_CHAIN_COOLDOWN_MS = 10 * 60_000;
/** One endpoint's time to answer, shorter than any reader's own limit so the next can still be tried. */
export const RPC_ATTEMPT_TIMEOUT_MS = 5_000;

export type FailoverOptions = {
  fetch?: typeof fetch;
  now?: () => number;
  /** Operator log lines: labels and reasons only. */
  log?: (line: string) => void;
  cooldownMs?: number;
  attemptTimeoutMs?: number;
};

type Call = { id?: unknown; method?: unknown; params?: unknown };
type Entry = { id?: unknown; result?: unknown; error?: { code?: unknown; message?: unknown } | null };
/**
 * `cool`: leave the endpoint alone for a while; without it only this request moves on.
 * `refused`: the endpoint said no before doing anything, so even a transaction may go to the next one.
 */
type Failure = { reason: string; cool: boolean; rateLimited: boolean; refused: boolean; coolMs?: number };
const RATE_LIMITED: Failure = { reason: "rate limited", cool: true, rateLimited: true, refused: true };
const BEHIND: Failure = { reason: "has not reached the block yet", cool: false, rateLimited: false, refused: true };
const broken = (reason: string): Failure => ({ reason, cool: true, rateLimited: false, refused: false });
const WRITES = /^eth_send(Raw)?Transaction$/;
type Outcome = { ok: true; status: number; text: string } | ({ ok: false; answer?: { status: number; text: string } } & Failure);
type State = { verified: boolean; coolUntil: number; verifying: Promise<Failure | null> | null };

const RATE_LIMIT_CODES = new Set([-32005, -32007, -32011, -32029, -32097, 429]);
const RATE_LIMIT_TEXT = /rate.?limit|too many requests|request limit|usage limit|quota|throttl/i;
const UNSUPPORTED_TEXT = /method .*(not (found|supported|available|allowed|whitelisted)|disabled|unsupported)|unsupported method|does not exist\/is not available/i;
const BEHIND_TEXT = /header not found|unknown block|block not found|missing trie node|not yet available/i;

const urlOf = (input: RequestInfo | URL) => (typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
const sameUrl = (a: string, b: string) => a.replace(/\/+$/, "") === b.replace(/\/+$/, "");

function errorFailure(error: Entry["error"], method: unknown): Failure | null {
  if (!error) return null;
  const message = typeof error.message === "string" ? error.message : "";
  // A revert is the contract's answer, whatever its reason string says ("limit", "quota", …).
  if (error.code === 3 || /^execution reverted/i.test(message)) return null;
  if (RATE_LIMIT_CODES.has(Number(error.code)) || RATE_LIMIT_TEXT.test(message)) return RATE_LIMITED;
  if (error.code === -32601 || UNSUPPORTED_TEXT.test(message)) return { reason: `does not serve ${typeof method === "string" ? method : "the method"}`, cool: false, rateLimited: false, refused: true };
  if (BEHIND_TEXT.test(message)) return BEHIND;
  return null;
}

/** A block the endpoint was asked for by number and does not have: a node a moment behind the others. */
const missingBlock = (call: Call, entry: Entry) => call.method === "eth_getBlockByNumber" && entry.result === null && Array.isArray(call.params) && /^0x[0-9a-f]+$/i.test(String(call.params[0]));

/**
 * Whether `text` is the JSON-RPC answer to `request`, and if not, why. An error that is the node's
 * honest answer (a revert, bad parameters) is an answer: it goes back to the reader as it is.
 */
export function judgeAnswer(status: number, text: string, request: unknown): Failure | null {
  if (status === 429) return RATE_LIMITED;
  // 4xx: the provider turned the request away (no key, a plan limit, a retired endpoint). 5xx: unknown.
  if (status < 200 || status >= 300) return { ...broken(`answered HTTP ${status}`), refused: status >= 400 && status < 500 };
  let payload: unknown;
  try { payload = JSON.parse(text); } catch { return broken("answered with something that is not JSON"); }
  const calls = (Array.isArray(request) ? request : [request]) as Call[];
  const refusal = (value: unknown): Failure => errorFailure((value as Entry | null)?.error, calls[0]?.method) ?? { ...broken("refused the request"), refused: Boolean((value as Entry | null)?.error) };
  if (Array.isArray(request)) {
    // A provider that refuses a whole batch answers with one error object instead of a list.
    if (!Array.isArray(payload)) return { ...refusal(payload), cool: true };
    for (const call of calls) {
      const entry = (payload as Entry[]).find(item => item?.id === call.id);
      if (!entry || (entry.error == null && entry.result === undefined)) return broken("did not answer every request");
      const failure = errorFailure(entry.error, call.method) ?? (missingBlock(call, entry) ? BEHIND : null);
      if (failure) return failure;
    }
    return null;
  }
  const entry = payload as Entry | null;
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return broken("answered with something that is not a JSON-RPC answer");
  // An error with no id, or another request's id, is the provider speaking (a plan limit, a missing key), not the node.
  if (entry.id !== calls[0]?.id) return { ...refusal(entry), cool: true };
  if (entry.error == null && entry.result === undefined) return broken("answered without a result");
  return errorFailure(entry.error, calls[0]?.method) ?? (missingBlock(calls[0], entry) ? BEHIND : null);
}

export function createRpcFailover(chains: readonly RpcChain[], options: FailoverOptions = {}): RpcTransport {
  // Resolved at call time, so the global can be replaced (tests) after the transport is built.
  const send: typeof fetch = (input, init) => (options.fetch ?? fetch)(input, init);
  const now = options.now ?? Date.now;
  const log = options.log ?? (line => console.warn(line));
  const cooldownMs = options.cooldownMs ?? RPC_COOLDOWN_MS;
  const attemptTimeoutMs = options.attemptTimeoutMs ?? RPC_ATTEMPT_TIMEOUT_MS;
  const states = new Map<string, State>();
  const stateOf = (chain: RpcChain, endpoint: RpcEndpoint) => {
    const key = `${chain.chainId}:${endpoint.url}`;
    let state = states.get(key);
    if (!state) states.set(key, state = { verified: false, coolUntil: 0, verifying: null });
    return state;
  };

  /** One POST to one endpoint. Throws only the caller's own abort; everything else is an outcome. */
  async function post(endpoint: RpcEndpoint, body: string, request: unknown, signal: AbortSignal | null | undefined): Promise<Outcome> {
    const timeout = AbortSignal.timeout(attemptTimeoutMs);
    let response: Response;
    let text: string;
    try {
      response = await send(endpoint.url, { method: "POST", headers: { "Content-Type": "application/json" }, body, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
      text = await response.text();
    } catch {
      if (signal?.aborted) throw signal.reason;
      return { ok: false, ...broken(timeout.aborted ? "did not answer in time" : "could not be reached") };
    }
    const failure = judgeAnswer(response.status, text, request);
    if (!failure) return { ok: true, status: response.status, text };
    // An answer that only this request cannot use (a method the endpoint does not serve) is kept: if no endpoint does better, the reader gets it as it is.
    return { ok: false, ...failure, ...(failure.cool ? {} : { answer: { status: response.status, text } }) };
  }

  /** Confirms once per isolate that the endpoint is on the chain; null when it is. */
  function verify(chain: RpcChain, endpoint: RpcEndpoint, signal: AbortSignal | null | undefined): Promise<Failure | null> {
    const state = stateOf(chain, endpoint);
    if (state.verified) return Promise.resolve(null);
    state.verifying ??= (async (): Promise<Failure | null> => {
      const request = { jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] };
      // Not tied to one caller's signal: every request waiting on this endpoint shares the check.
      const outcome = await post(endpoint, JSON.stringify(request), request, null);
      // Nothing but the chain check was sent, so whatever it answered, the request itself may go elsewhere.
      if (!outcome.ok) return { reason: outcome.reason, cool: true, rateLimited: outcome.rateLimited, refused: true };
      const result = (JSON.parse(outcome.text) as Entry).result;
      if (typeof result !== "string" || !/^0x[0-9a-f]+$/i.test(result) || BigInt(result) !== BigInt(chain.chainId)) {
        return { ...broken(`is not ${chain.name} (chain ${chain.chainId})`), refused: true, coolMs: RPC_WRONG_CHAIN_COOLDOWN_MS };
      }
      state.verified = true;
      return null;
    })().finally(() => { state.verifying = null; });
    const check = state.verifying;
    if (!signal) return check;
    // The caller's abort ends its own wait, not the shared check.
    return new Promise<Failure | null>((resolve, reject) => {
      const abort = () => reject(signal.reason);
      if (signal.aborted) return abort();
      signal.addEventListener("abort", abort, { once: true });
      check.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
    });
  }

  async function request(chain: RpcChain, init: RequestInit | undefined, excluded: ReadonlySet<string>): Promise<Response> {
    const body = init?.body;
    if (typeof body !== "string") throw new TypeError("A JSON-RPC request body must be a string.");
    let parsed: unknown;
    try { parsed = JSON.parse(body); } catch { throw new TypeError("A JSON-RPC request body must be JSON."); }
    const sends = (Array.isArray(parsed) ? parsed : [parsed]).some(call => WRITES.test(String((call as Call | null)?.method)));
    const candidates = chain.endpoints.map((endpoint, rank) => ({ endpoint, rank })).filter(entry => !excluded.has(entry.endpoint.label));
    const at = now();
    // Endpoints that are cooling down come last: they are tried only when nothing else answered.
    const order = [...candidates.filter(entry => stateOf(chain, entry.endpoint).coolUntil <= at), ...candidates.filter(entry => stateOf(chain, entry.endpoint).coolUntil > at)];
    const failures: string[] = [];
    let rateLimited = false;
    let kept: { status: number; text: string; endpoint: RpcEndpoint; rank: number } | null = null;
    const fail = (entry: { endpoint: RpcEndpoint }, failure: Failure) => {
      const state = stateOf(chain, entry.endpoint);
      failures.push(`${entry.endpoint.label} ${failure.reason}`);
      rateLimited ||= failure.rateLimited;
      if (!failure.cool) return;
      const wasCooling = state.coolUntil > now();
      state.coolUntil = now() + (failure.coolMs ?? cooldownMs);
      if (!wasCooling) log(`${chain.name} RPC: ${entry.endpoint.label} ${failure.reason}; trying the next endpoint and leaving this one for ${Math.round((failure.coolMs ?? cooldownMs) / 1000)} s`);
    };
    for (const entry of order) {
      const unverified = await verify(chain, entry.endpoint, init?.signal);
      if (unverified) { fail(entry, unverified); continue; }
      const outcome = await post(entry.endpoint, body, parsed, init?.signal);
      if (outcome.ok) return answer(chain, outcome, entry.endpoint, entry.rank);
      if (outcome.answer) kept ??= { ...outcome.answer, endpoint: entry.endpoint, rank: entry.rank };
      fail(entry, outcome);
      // A transaction that may have been taken is never sent to a second endpoint.
      if (sends && !outcome.refused) { failures.push("the transaction may have been sent, so no other endpoint was tried"); break; }
    }
    if (kept) return answer(chain, kept, kept.endpoint, kept.rank);
    const reason = failures.length ? failures.join("; ") : "no endpoint is configured";
    log(`${chain.name} RPC: no endpoint answered (${reason})`);
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32000, message: `No ${chain.name} RPC endpoint answered: ${reason}` } }), { status: rateLimited ? 429 : 503, headers: { "Content-Type": "application/json", [RPC_CHAIN_HEADER]: String(chain.chainId) } });
  }

  const answer = (chain: RpcChain, outcome: { status: number; text: string }, endpoint: RpcEndpoint, rank: number) => new Response(outcome.text, {
    status: outcome.status,
    headers: { "Content-Type": "application/json", [RPC_CHAIN_HEADER]: String(chain.chainId), [RPC_HOST_HEADER]: endpoint.label, [RPC_RANK_HEADER]: String(rank) },
  });

  const chainOf = (input: RequestInfo | URL) => { const url = urlOf(input); return chains.find(chain => sameUrl(chain.publicUrl, url)); };
  const none: ReadonlySet<string> = new Set();
  return {
    fetch: (input, init) => { const chain = chainOf(input); return chain ? request(chain, init, none) : send(input, init); },
    without(chainId, hosts) {
      const chain = chains.find(entry => entry.chainId === chainId);
      const excluded = new Set(hosts);
      if (!chain || !chain.endpoints.some(endpoint => !excluded.has(endpoint.label))) return null;
      return (input, init) => (chainOf(input) === chain ? request(chain, init, excluded) : send(input, init));
    },
    own(chainId) {
      const chain = chains.find(entry => entry.chainId === chainId);
      const excluded = new Set((chain?.endpoints ?? []).filter(endpoint => endpoint.thirdParty).map(endpoint => endpoint.label));
      return (input, init) => (chain && chainOf(input) === chain ? request(chain, init, excluded) : send(input, init));
    },
    only(chainId, hosts) {
      const chain = chains.find(entry => entry.chainId === chainId);
      const kept = new Set(hosts);
      if (!chain || !chain.endpoints.some(endpoint => kept.has(endpoint.label))) return null;
      const excluded = new Set(chain.endpoints.filter(endpoint => !kept.has(endpoint.label)).map(endpoint => endpoint.label));
      return (input, init) => (chainOf(input) === chain ? request(chain, init, excluded) : send(input, init));
    },
    endpoints: chainId => (chains.find(entry => entry.chainId === chainId)?.endpoints ?? []).map((endpoint, rank) => ({ chainId, host: endpoint.label, rank })),
  };
}

/**
 * Wraps a fetch and notes which endpoint served each JSON-RPC answer, from the headers the failover
 * transport sets. Under a plain fetch (the browser, tests, a script) nothing is noted.
 */
export function traceRpc(fetcher: typeof fetch): { fetch: typeof fetch; served: RpcServed[] } {
  const served: RpcServed[] = [];
  return {
    served,
    fetch: async (input, init) => {
      const response = await fetcher(input, init);
      const host = response.headers.get(RPC_HOST_HEADER);
      const chainId = Number(response.headers.get(RPC_CHAIN_HEADER));
      const rank = Number(response.headers.get(RPC_RANK_HEADER));
      if (host && Number.isInteger(chainId) && Number.isInteger(rank) && !served.some(entry => entry.chainId === chainId && entry.host === host)) served.push({ chainId, host, rank });
      return response;
    },
  };
}
