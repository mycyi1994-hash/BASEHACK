/**
 * The fetch every chain reader sends its JSON-RPC requests through.
 *
 * In the browser nothing is installed, so `rpcFetch` is the page's own fetch and a reader talks to
 * the public RPC it names (https://mainnet.base.org, https://sepolia.base.org) from the visitor's
 * own address. That is the point of the browser's checks: they do not depend on Basegate's server.
 *
 * In the Worker, `installServerRpc` (lib/rpc/server.ts, called by worker/index.ts) installs the
 * failover transport of lib/rpc/failover.ts here. Requests a reader addresses to one of the two
 * public RPCs are then answered by the first healthy endpoint of that chain's list (a private
 * endpoint from a Worker secret first, then the pinned public ones); every other request passes
 * through untouched.
 *
 * This file is the only part of lib/rpc/ the browser bundle carries: a slot and two types. No
 * endpoint list and no secret is ever in it.
 */

/** An endpoint that served a JSON-RPC answer: the chain, a label safe to publish, and its place in the order. */
export type RpcServed = { chainId: number; host: string; rank: number };

export type RpcTransport = {
  /** A drop-in fetch: requests to a chain's public RPC URL fail over along that chain's endpoints. */
  fetch: typeof fetch;
  /** The same for one chain without the endpoints labelled `hosts`; null when none is left. */
  without(chainId: number, hosts: readonly string[]): typeof fetch | null;
  /**
   * The same for one chain through the operator's own endpoint and the chain's own public RPC only,
   * never a third-party fallback: for a read a visitor's real funds follow (the one-click server quote).
   */
  own(chainId: number): typeof fetch;
  /** The same for one chain through the endpoints labelled `hosts` only, in the chain's order; null when it has none of them. */
  only(chainId: number, hosts: readonly string[]): typeof fetch | null;
  /** The chain's endpoints in order, as publishable labels. */
  endpoints(chainId: number): RpcServed[];
};

// Kept on globalThis, so the Worker entry and the route modules share it even if a bundler gives
// each its own copy of this file.
const SLOT = Symbol.for("grabit.rpc.transport");
type Holder = { [SLOT]?: RpcTransport | null };
const holder = globalThis as unknown as Holder;

/** Installs the server's transport for this isolate, or removes it with null. Never called in the browser. */
export function installRpcTransport(transport: RpcTransport | null): void {
  holder[SLOT] = transport;
}

export const installedRpcTransport = (): RpcTransport | null => holder[SLOT] ?? null;

/** What every reader uses by default: the installed transport, or plain fetch when there is none. */
export const rpcFetch: typeof fetch = (input, init) => (holder[SLOT]?.fetch ?? fetch)(input, init);
