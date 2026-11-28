/**
 * A fresh quote for a one-click basket order, read from Base mainnet at one block: the feeds
 * (readChainlinkPrices, which checks each feed's description and decimals), the pools
 * (readPoolPrices, which checks each pool's tokens, factory and decimals), the router's factory, each
 * pool's fee and the metaquoter's answer for each leg, and each leg's pause flag in Coinbase's
 * OracleRegistry (a paused token, or a registry that cannot be read, blocks the order, as the publisher
 * does; the Coinbase API check is the server's). The browser runs it for the preview and the
 * Worker runs it again in POST /api/one-click/quote before any order is prepared.
 */
import { decodeFunctionResult, encodeFunctionData, type Hex } from "viem";
import { readChainlinkPrices } from "../stocks/chainlink-prices";
import { marketSession, type MarketSession } from "../stocks/market-session";
import { batch, hex, type Call } from "../stocks/mainnet";
import { oracleRegistryGate } from "../stocks/oracle-registry";
import { POOL_FACTORY, differenceBps, readPoolPrices, STOCK_POOLS } from "../stocks/pool-prices";
import { AERO_QUOTER, AERO_ROUTER_ABI, AERO_SWAP_ROUTER, POOL_FEE_ABI, decodeQuote, quoteData } from "./aero";
import { minimumOut, oneClickGates, priceImpactBps, splitOrder, type Leg, type QuotedLeg } from "./route";

export type BasketQuote = {
  blockNumber: number;
  blockTime: string;
  session: MarketSession;
  totalMicros: bigint;
  slippageBps: number;
  legs: QuotedLeg[];
  routerChecked: boolean;
  /** Gate blockers found from these reads (the Coinbase API check is added by the server). */
  blockers: string[];
};

/** The on-chain pause gate for an order's legs at `blockNumber`: Coinbase's OracleRegistry flag for each leg's token. */
export async function legsRegistryGate(blockNumber: number, legs: readonly Pick<Leg, "symbol" | "token">[], fetcher: typeof fetch): Promise<string[]> {
  return (await oracleRegistryGate(blockNumber, fetcher, legs.map(leg => ({ symbol: leg.symbol, token: leg.token })))).blockers;
}

/** Reads and quotes; throws only when Base cannot be read, so the caller shows UNAVAILABLE with the reason. */
export async function readBasketQuote(input: { legs: readonly Leg[]; totalMicros: bigint; slippageBps: number; fetcher?: typeof fetch; now?: number; listingBlockers?: readonly string[] | null }): Promise<BasketQuote> {
  const fetcher = input.fetcher ?? ((url, init) => fetch(url, init));
  const feeds = await readChainlinkPrices(fetcher);
  const pools = await readPoolPrices(fetcher, STOCK_POOLS.filter(entry => input.legs.some(leg => leg.pool === entry.pool)));
  const tag = `0x${pools.blockNumber.toString(16)}`;
  const amounts = splitOrder(input.totalMicros, input.legs);
  const call = (to: string, data: Hex): Call => ({ method: "eth_call", params: [{ to, data }, tag] });
  const results = await batch([
    call(AERO_SWAP_ROUTER as Hex, encodeFunctionData({ abi: AERO_ROUTER_ABI, functionName: "factory" })),
    ...input.legs.flatMap((leg, index) => [call(leg.pool as Hex, encodeFunctionData({ abi: POOL_FEE_ABI, functionName: "fee" })), call(AERO_QUOTER as Hex, quoteData(leg.pool, amounts[index]))]),
  ], fetcher);
  const routerFactory = `0x${hex(results[0]).slice(-40)}`.toLowerCase();
  const registryBlockers = await legsRegistryGate(pools.blockNumber, input.legs, fetcher);
  const legs = input.legs.map((leg, index): QuotedLeg => {
    const feed = feeds.prices.find(price => price.symbol === leg.symbol && price.token === leg.token);
    const pool = pools.prices.find(price => price.pool === leg.pool);
    if (!feed || !pool) throw new Error(`The ${leg.symbol} ${feed ? "pool" : "feed"} returned no price.`);
    const feePips = Number(decodeFunctionResult({ abi: POOL_FEE_ABI, functionName: "fee", data: hex(results[1 + index * 2]) as Hex }));
    const amountOut = decodeQuote(hex(results[2 + index * 2])).amountOut;
    const spotMicros = BigInt(pool.priceMicros);
    const navMicros = BigInt(feed.priceMicros);
    return {
      ...leg, amountIn: amounts[index], amountOut, minOut: minimumOut(amountOut, input.slippageBps), spotMicros, navMicros, feedUpdatedAt: feed.updatedAt,
      gapBps: differenceBps(spotMicros, navMicros), impactBps: priceImpactBps(amounts[index], amountOut, spotMicros), feePips,
    };
  });
  const now = input.now ?? Date.now();
  const session = marketSession(now);
  const routerChecked = routerFactory === POOL_FACTORY;
  const blockers = oneClickGates({ now, session, blockTime: pools.blockTime, legs, listingBlockers: input.listingBlockers ?? null, registryBlockers, routerChecked });
  return { blockNumber: pools.blockNumber, blockTime: pools.blockTime, session, totalMicros: input.totalMicros, slippageBps: input.slippageBps, legs, routerChecked, blockers };
}

/** Totals over the legs: what the order pays and the worst leg's price impact. */
export function quoteTotals(quote: Pick<BasketQuote, "legs">) {
  return {
    paidMicros: quote.legs.reduce((sum, leg) => sum + leg.amountIn, 0n),
    /** The legs valued at their NAV feeds: what the tokens are worth at the NAV. */
    navValueMicros: quote.legs.reduce((sum, leg) => sum + leg.amountOut * leg.navMicros / 100_000_000n, 0n),
    worstImpactBps: Math.max(...quote.legs.map(leg => leg.impactBps)),
  };
}

/** One JSON-RPC call to the public Base mainnet RPC (the rail's fundRpc, for chain 8453). */
export async function baseRpc(method: string, params: unknown[], fetcher: typeof fetch = (url, init) => fetch(url, init)): Promise<unknown> {
  const response = await fetcher(BASE_RPC_URL, { method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(15_000), body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  if (!response.ok) throw new Error("Base is temporarily unavailable.");
  const body = await response.json() as { result?: unknown; error?: { message?: unknown; data?: unknown } };
  if (body.error) throw Object.assign(new Error(typeof body.error.message === "string" ? body.error.message : "Base rejected the request."), { data: body.error.data });
  return body.result;
}
const BASE_RPC_URL = "https://mainnet.base.org";

/** Waits for a Base mainnet receipt: its block and whether it succeeded. */
export async function waitForBaseReceipt(hash: string, options: { timeoutMs?: number; intervalMs?: number; fetcher?: typeof fetch } = {}): Promise<{ hash: string; block: number; status: "success" | "reverted" }> {
  if (!/^0x[0-9a-f]{64}$/i.test(hash)) throw new Error("The wallet returned an invalid transaction hash.");
  const deadline = Date.now() + (options.timeoutMs ?? 120_000);
  for (;;) {
    const receipt = await baseRpc("eth_getTransactionReceipt", [hash], options.fetcher).catch(() => null) as { blockNumber?: string; status?: string } | null;
    if (receipt?.blockNumber) return { hash: hash.toLowerCase(), block: Number(BigInt(receipt.blockNumber)), status: receipt.status === "0x1" ? "success" : "reverted" };
    if (Date.now() > deadline) throw new Error("Base has not confirmed the transaction yet. Check it on Basescan.");
    await new Promise(resolve => setTimeout(resolve, options.intervalMs ?? 1_500));
  }
}
