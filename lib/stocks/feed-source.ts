/**
 * Which RPC endpoint served the NAV feeds for a record, and the publisher's rule for a fallback.
 *
 * The Worker reads Base through an ordered list of endpoints (lib/rpc/server.ts). The first is the
 * one the operator chose: the private endpoint in the secret BASE_MAINNET_RPC_URL, else Base's own
 * public RPC. Any later one is a public fallback run by a third party, and a public RPC can answer
 * anything. A wrong price would also have to pass the pool comparison (1%) and the browser's own
 * re-check against Base, but both of those can be read from the same endpoint by the publisher, so:
 *
 *   when a fallback served any part of the feed read, `latestRoundData()` of every feed is read
 *   again at the same block from a second, different endpoint, and the record is refused unless
 *   every round, answer and update time is the same.
 *
 * One batch of seven calls. When no second endpoint answers, the record goes ahead with a warning
 * that names the single endpoint it rests on, like a pool read that could not be made.
 *
 * Server only: the browser reads the public RPC directly and has no list.
 */
import { traceRpc } from "../rpc/failover";
import type { RpcServed, RpcTransport } from "../rpc/transport";
import { decodeRound, type ChainlinkPrices } from "./chainlink-prices";
import { BASE_MAINNET } from "./constituents";
import { batch, type Call } from "./mainnet";

const LATEST_ROUND_DATA = "0xfeaf968c";
/** A second endpoint can be a block behind the first; one more try after this pause. */
const SECOND_READ_RETRY_MS = 1_500;

export type FeedSource = {
  /** Every endpoint that served part of the feed and registry reads, first used first: a host, or "private:<provider's domain>". */
  hosts: string[];
  /** True when any of them was not the first endpoint of the Worker's list. */
  fallback: boolean;
  /** The second endpoint the rounds were read from again and whether they were the same; null when none was needed or none answered. */
  crossCheck: { host: string; blockNumber: number; agrees: boolean } | null;
};

export type FeedSourceCheck = { source: FeedSource | null; blockers: string[]; warnings: string[] };

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/**
 * `served` is what the trace of the feed read noted (empty under a plain fetch: then nothing is known
 * and nothing is claimed). `transport` is the Worker's installed transport, the only way to a second
 * endpoint.
 */
export async function checkFeedSource(feeds: ChainlinkPrices | null, served: readonly RpcServed[], transport: RpcTransport | null, options: { wait?: (ms: number) => Promise<void> } = {}): Promise<FeedSourceCheck> {
  const base = served.filter(entry => entry.chainId === BASE_MAINNET.chainId);
  if (!base.length) return { source: null, blockers: [], warnings: [] };
  const hosts = base.map(entry => entry.host);
  const fallback = base.some(entry => entry.rank > 0);
  const source: FeedSource = { hosts, fallback, crossCheck: null };
  if (!fallback || !feeds) return { source, blockers: [], warnings: [] };

  const named = hosts.join(" and ");
  const second = transport?.without(BASE_MAINNET.chainId, hosts) ?? null;
  if (!second) return { source, blockers: [], warnings: [`The NAV feeds were read from ${named}, a fallback RPC, and there is no second endpoint to read them from again.`] };

  const tag = `0x${feeds.blockNumber.toString(16)}`;
  const calls: Call[] = feeds.prices.map(price => ({ method: "eth_call", params: [{ to: price.feed, data: LATEST_ROUND_DATA }, tag] }));
  const trace = traceRpc(second);
  let results: unknown[];
  try {
    const wait = options.wait ?? sleep;
    results = await batch(calls, trace.fetch, wait).catch(async () => { await wait(SECOND_READ_RETRY_MS); return batch(calls, trace.fetch, wait); });
  } catch (error) {
    return { source, blockers: [], warnings: [`The NAV feeds were read from ${named}, a fallback RPC, and could not be read again from a second endpoint: ${error instanceof Error ? error.message : "unknown error"}`] };
  }
  const secondHost = trace.served.map(entry => entry.host).join(" and ") || "a second endpoint";
  const differing = feeds.prices.filter((price, index) => {
    try {
      const round = decodeRound(results[index], price.symbol);
      return round.roundId.toString() !== price.roundId || round.answer.toString() !== price.answer || new Date(round.updatedAt * 1000).toISOString() !== price.updatedAt;
    } catch { return true; }
  }).map(price => price.symbol);
  source.crossCheck = { host: secondHost, blockNumber: feeds.blockNumber, agrees: differing.length === 0 };
  if (!differing.length) return { source, blockers: [], warnings: [] };
  return { source, warnings: [], blockers: [`The NAV feeds read from ${named}, a fallback RPC, differ from ${secondHost} at Base block ${feeds.blockNumber} (${differing.join(", ")}); a record is taken only when two endpoints agree`] };
}
