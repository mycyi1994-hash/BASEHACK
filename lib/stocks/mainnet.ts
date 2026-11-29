/**
 * Read-only access to the Coinbase tokenized stocks on Base mainnet (8453). The browser calls the
 * public RPC directly; the Worker's requests to the same URL go through its failover transport
 * (lib/rpc/transport.ts). Nothing is signed or sent, and the browser holds no key. The tokens are B20
 * precompiles (`eth_getCode` answers `0xef`) that answer the standard ERC-20 reads
 * (fixtures/base-tokenized-stocks/b20-balance-and-feed-batch.json).
 */
import { BASE_MAINNET, COINBASE_STOCKS, CTOKEN_DECIMALS } from "./constituents";
import { rpcFetch } from "../rpc/transport";

export const MAINNET = BASE_MAINNET;

/** The c-token contracts, pinned in code (lib/stocks/constituents.ts), never read from an API response. */
export const STOCK_TOKENS = COINBASE_STOCKS.map(stock => ({ symbol: stock.symbol, address: stock.token }));

export const tokenExplorerUrl = (address: string) => `${MAINNET.explorerUrl}/token/${address}`;
export const addressExplorerUrl = (address: string) => `${MAINNET.explorerUrl}/address/${address}`;

const SYMBOL = "0x95d89b41";
const DECIMALS = "0x313ce567";
const BALANCE_OF = "0x70a08231";
export type Call = { method: string; params: unknown[] };

/** Calls per batch request. The public RPC answered 31 in one batch on 28 Nov 2026; ten keeps headroom. */
const BATCH_LIMIT = 10;
/**
 * The public RPC counts every call in a batch against a limit of 25 a second and answers the excess
 * with error -32007 ("25/second request limit reached", seen 28 Nov 2026). Batches go one after
 * another, and one refused that way is sent again after a pause.
 */
const RATE_LIMIT_CODE = -32007;
const RATE_LIMIT_RETRIES = [1_100, 2_200] as const;
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

class RateLimited extends Error {}

async function batchOnce(calls: Call[], fetcher: typeof fetch): Promise<unknown[]> {
  const response = await fetcher(MAINNET.rpcUrl, {
    method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(15_000),
    body: JSON.stringify(calls.map((call, id) => ({ jsonrpc: "2.0", id, method: call.method, params: call.params }))),
  });
  if (response.status === 429) throw new RateLimited("Base RPC rate limit");
  if (!response.ok) throw new Error(`Base RPC ${response.status}`);
  const payload = await response.json() as { id: number; result?: unknown; error?: { code?: number } }[];
  if (!Array.isArray(payload)) throw new Error("Base RPC returned an invalid batch response.");
  if (payload.some(entry => entry?.error?.code === RATE_LIMIT_CODE)) throw new RateLimited("Base RPC rate limit");
  return calls.map((_, id) => {
    const item = payload.find(entry => entry?.id === id);
    if (!item || item.error !== undefined || item.result === undefined) throw new Error("Base RPC did not answer every request.");
    return item.result;
  });
}

/** Sends any number of calls, ten to a request and one request at a time, and returns the results in order. */
export async function batch(calls: Call[], fetcher: typeof fetch, wait: (ms: number) => Promise<void> = sleep): Promise<unknown[]> {
  const results: unknown[] = [];
  for (let index = 0; index < calls.length; index += BATCH_LIMIT) {
    const chunk = calls.slice(index, index + BATCH_LIMIT);
    for (let attempt = 0; ; attempt += 1) {
      try {
        results.push(...await batchOnce(chunk, fetcher));
        break;
      } catch (error) {
        if (!(error instanceof RateLimited)) throw error;
        if (attempt >= RATE_LIMIT_RETRIES.length) throw new Error("Base RPC rate limit reached; try again shortly.");
        await wait(RATE_LIMIT_RETRIES[attempt]);
      }
    }
  }
  return results;
}

export const hex = (value: unknown) => {
  if (typeof value !== "string" || !/^0x[0-9a-f]*$/i.test(value)) throw new Error("Base RPC returned an invalid value.");
  return value;
};
export const quantity = (value: unknown) => BigInt(hex(value) === "0x" ? "0x0" : hex(value));

const text = (data: string) => new TextDecoder().decode(new Uint8Array(data.match(/../g)?.map(byte => parseInt(byte, 16)) ?? []));

/** Decodes an ABI string, or a bytes32 string used by older tokens. */
export function decodeSymbol(value: unknown): string | null {
  try {
    const data = hex(value).slice(2);
    if (data.length === 64) return text(data).replace(/\0+$/, "") || null;
    if (data.length < 128) return null;
    const length = Number(BigInt(`0x${data.slice(64, 128)}`));
    if (length > 64 || data.length < 128 + length * 2) return null;
    return text(data.slice(128, 128 + length * 2));
  } catch { return null; }
}

export function chainCheck(results: unknown[]) {
  if (quantity(results[0]) !== BigInt(MAINNET.chainId)) throw new Error("The RPC is not Base mainnet (8453).");
}

/** The latest block, pinned by number so every later read in a pass sees the same state. */
export async function headBlock(fetcher: typeof fetch): Promise<{ number: bigint; tag: string }> {
  const head = await batch([{ method: "eth_chainId", params: [] }, { method: "eth_blockNumber", params: [] }], fetcher);
  chainCheck(head);
  const number = quantity(head[1]);
  return { number, tag: `0x${number.toString(16)}` };
}

/** A block header's time; throws when the RPC returned no header. */
export function blockTimeOf(header: unknown, what = "Base RPC"): string {
  const block = header as { timestamp?: unknown } | null;
  if (!block || block.timestamp === undefined) throw new Error(`${what} did not return the block.`);
  return new Date(Number(quantity(block.timestamp)) * 1000).toISOString();
}

export type TokenFact = { symbol: string; address: string; hasCode: boolean; chainSymbol: string | null; decimals: number | null; matches: boolean };

/** Confirms each pinned address holds a contract with the expected symbol and 8 decimals. */
export async function readTokenFacts(fetcher: typeof fetch = rpcFetch): Promise<TokenFact[]> {
  const calls: Call[] = [{ method: "eth_chainId", params: [] }];
  for (const token of STOCK_TOKENS) calls.push({ method: "eth_getCode", params: [token.address, "latest"] }, { method: "eth_call", params: [{ to: token.address, data: SYMBOL }, "latest"] }, { method: "eth_call", params: [{ to: token.address, data: DECIMALS }, "latest"] });
  const results = await batch(calls, fetcher);
  chainCheck(results);
  return STOCK_TOKENS.map((token, index) => {
    const code = hex(results[1 + index * 3]);
    const chainSymbol = decodeSymbol(results[2 + index * 3]);
    const decimals = Number(quantity(results[3 + index * 3]));
    // B20 tokens are precompiles whose code reads as the single byte 0xef; any code counts.
    const hasCode = code.length > 2;
    return { symbol: token.symbol, address: token.address, hasCode, chainSymbol, decimals, matches: hasCode && chainSymbol === token.symbol && decimals === CTOKEN_DECIMALS };
  });
}

/** Token balances in each token's base units (8 decimals for every c-token). */
export type WalletBalances = { owner: string; blockNumber: number; blockTime: string; balances: { symbol: string; address: string; units: string }[] };

const addressWord = (owner: string) => owner.toLowerCase().replace(/^0x/, "").padStart(64, "0");

/** Reads every balance at one block, so the statement can name exactly what was read. */
export async function readBalances(owner: string, fetcher: typeof fetch = rpcFetch): Promise<WalletBalances> {
  if (!/^0x[0-9a-f]{40}$/i.test(owner)) throw new Error("Enter a valid public EVM address.");
  const head = await headBlock(fetcher);
  const calls: Call[] = [{ method: "eth_getBlockByNumber", params: [head.tag, false] }];
  for (const token of STOCK_TOKENS) calls.push({ method: "eth_call", params: [{ to: token.address, data: `${BALANCE_OF}${addressWord(owner)}` }, head.tag] });
  const results = await batch(calls, fetcher);
  return {
    owner: owner.toLowerCase(),
    blockNumber: Number(head.number),
    blockTime: blockTimeOf(results[0]),
    balances: STOCK_TOKENS.map((token, index) => ({ symbol: token.symbol, address: token.address, units: quantity(results[1 + index]).toString() })),
  };
}
