/**
 * Build-your-own indexes of Coinbase tokenized stocks (/indexes, contracts/GrabitIndexFactory.sol).
 *
 * A user picks 1 to 10 stocks from INDEX_UNIVERSE and their weights; the factory on Base mainnet
 * fixes the units of one index share from the feeds' current answers so the index starts at
 * 100.00000000 USD, and deploys a GrabitFeedNav that serves its NAV per share as a Chainlink feed.
 * The preview here fixes the units with the same arithmetic (`fixBasket` in lib/stocks/basket.ts,
 * which the factory reproduces on chain), from the same feeds read live over the public RPC.
 *
 * The factory is pinned in lib/deployment.ts (`BASE_MAINNET_DEPLOYMENT.indexFactory`, null until it
 * is deployed with the user's approval). While it is null, reads say so and the builder offers no
 * transaction. Indexes are listed from the factory's views (`indexCount`, `indexAt`, `indexInfo`),
 * not its events: the public Base RPC refuses `eth_getLogs` (fixtures/base-tokenized-stocks/
 * getlogs-refused.json).
 */
import { decodeFunctionResult, encodeFunctionData, parseAbi, type Hex } from "viem";
import { mainnetDeployment, NotDeployedError, NOT_DEPLOYED_MAINNET } from "../deployment";
import { WAD, fixBasket } from "./basket";
import { FEED_MAX_AGE_MS, answerToMicros, decodeRound, readFeedPrices, type ChainlinkPrices } from "./chainlink-prices";
import { INDEX_UNIVERSE, universeByFeed, universeBySymbol } from "./index-universe";
import { batch, blockTimeOf, chainCheck, hex, MAINNET, type Call } from "./mainnet";
import { rpcFetch } from "../rpc/transport";

export const INDEX_LAUNCH_NAV_MICROS = 100_000_000n;
export const INDEX_LAUNCH_NAV = 10_000_000_000n;
export const INDEX_MAX_CONSTITUENTS = 10;
export const INDEX_MAX_NAME_BYTES = 64;
export const INDEX_MAX_SYMBOL_BYTES = 16;
/** The factory's MAX_FEED_AGE: 24 h 15 min, the app's FEED_MAX_AGE_MS. */
export const INDEX_FEED_MAX_AGE_MS = FEED_MAX_AGE_MS;
/** How many of the newest indexes a list reads. */
export const INDEX_LIST_LIMIT = 50;

export const FACTORY_ABI = parseAbi([
  "function createIndex(string name, string symbol, address[] feeds, uint16[] weightsBps) returns (address index)",
  "function indexCount() view returns (uint256)",
  "function indexAt(uint256 position) view returns (address)",
  "function isIndex(address index) view returns (bool)",
  "function indexInfo(address index) view returns ((address creator, uint64 createdAt, string name, string symbol, uint16[] weightsBps))",
  "event IndexCreated(address indexed index, address indexed creator, string name, string symbol, address[] feeds, uint16[] weightsBps, uint256[] unitsWad, int256 launchNav)",
]);

export const INDEX_FEED_ABI = parseAbi([
  "function description() view returns (string)",
  "function constituentCount() view returns (uint256)",
  "function constituent(uint256 index) view returns (address feed, uint256 unitsWad)",
  "function navStatus() view returns (int256 nav, uint256 oldestUpdatedAt, uint8 status, uint256 index, uint80 roundId)",
  "function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
]);

/** GrabitFeedNav.Status, in declaration order, in plain words. */
export const NAV_STATUS_TEXT = [
  "OK", "A feed could not be read", "A feed no longer has 8 decimals", "A feed has no positive price", "A feed has no update time",
  "A feed's update is in the future", "A feed is older than 24 h 15 min (US market closed)", "A feed's round is incomplete", "A feed's answer is too large", "The round IDs overflow",
  "A constituent is paused in Coinbase's oracle registry", "Coinbase's oracle registry could not be read",
] as const;

export type IndexSelection = { symbol: string; weightBps: number }[];

const byteLength = (text: string) => new TextEncoder().encode(text).length;

/** The first problem with a selection, or null when the factory would take it. */
export function selectionProblem(selection: IndexSelection): string | null {
  if (selection.length === 0) return "Pick at least one stock.";
  if (selection.length > INDEX_MAX_CONSTITUENTS) return `Pick at most ${INDEX_MAX_CONSTITUENTS} stocks.`;
  const seen = new Set<string>();
  for (const { symbol, weightBps } of selection) {
    if (!universeBySymbol(symbol)) return `${symbol} has no NAV feed on Base.`;
    if (seen.has(symbol)) return `${symbol} is in the index twice.`;
    seen.add(symbol);
    if (!Number.isInteger(weightBps) || weightBps <= 0) return `Give ${symbol} a weight above 0%.`;
  }
  const total = selection.reduce((sum, entry) => sum + entry.weightBps, 0);
  if (total !== 10_000) return `The weights add up to ${(total / 100).toFixed(2)}%; they must add up to 100%.`;
  return null;
}

/** The first problem with a name and symbol, or null. */
export function labelProblem(name: string, symbol: string): string | null {
  if (!name.trim()) return "Name the index.";
  if (byteLength(name) > INDEX_MAX_NAME_BYTES) return `Keep the name within ${INDEX_MAX_NAME_BYTES} bytes.`;
  if (byteLength(symbol) > INDEX_MAX_SYMBOL_BYTES) return `Keep the symbol within ${INDEX_MAX_SYMBOL_BYTES} bytes.`;
  return null;
}

/** Equal weights in basis points summing to 10,000, the remainder to the first picks (as equalWeightsBps). */
export function equalSplit(count: number): number[] {
  if (count <= 0) return [];
  const base = Math.floor(10_000 / count);
  return Array.from({ length: count }, (_, index) => base + (index < 10_000 - base * count ? 1 : 0));
}

export type PreviewHolding = { symbol: string; name: string; feed: string; weightBps: number; answer: bigint; priceMicros: bigint; updatedAt: string; unitsWad: bigint; value: bigint; stale: boolean };
export type IndexPreview = { holdings: PreviewHolding[]; nav: bigint; blockNumber: number; blockTime: string; stale: string[] };

/**
 * What GrabitIndexFactory would fix from these feed reads: the units per share (the app's fixBasket at
 * 100 USD with these weights) and the index's NAV at the same answers in 8 decimals, as GrabitFeedNav
 * computes it (Σ floor(units × answer / 1e18)). `stale` lists feeds the factory would refuse now.
 */
export function previewIndex(selection: IndexSelection, read: ChainlinkPrices): IndexPreview {
  const problem = selectionProblem(selection);
  if (problem) throw new Error(problem);
  const rows = selection.map(entry => {
    const stock = universeBySymbol(entry.symbol)!;
    const price = read.prices.find(candidate => candidate.feed === stock.feed);
    if (!price) throw new Error(`${entry.symbol} was not read.`);
    return { entry, stock, price };
  });
  const basket = fixBasket(
    rows.map(({ stock }) => ({ symbol: stock.symbol, address: stock.token })),
    new Map(rows.map(({ stock, price }) => [stock.symbol, BigInt(price.priceMicros)])),
    INDEX_LAUNCH_NAV_MICROS, read.blockTime, "index", rows.map(({ entry }) => entry.weightBps),
  );
  const at = Date.parse(read.blockTime);
  const holdings = rows.map(({ entry, stock, price }, index) => {
    const answer = BigInt(price.answer);
    const unitsWad = basket.holdings[index].unitsWad;
    return {
      symbol: stock.symbol, name: stock.name, feed: stock.feed, weightBps: entry.weightBps, answer, priceMicros: answerToMicros(answer),
      updatedAt: price.updatedAt, unitsWad, value: unitsWad * answer / WAD, stale: at - Date.parse(price.updatedAt) > INDEX_FEED_MAX_AGE_MS,
    };
  });
  return { holdings, nav: holdings.reduce((sum, holding) => sum + holding.value, 0n), blockNumber: read.blockNumber, blockTime: read.blockTime, stale: holdings.filter(holding => holding.stale).map(holding => holding.symbol) };
}

/** Every universe feed, read at one block over the public Base RPC. */
export const readUniversePrices = (fetcher: typeof fetch = rpcFetch) => readFeedPrices(INDEX_UNIVERSE, fetcher);

/** The transaction that creates the index, for the user's own wallet on Base mainnet. Throws while the factory is not deployed. */
export function createIndexCall(name: string, symbol: string, selection: IndexSelection): { to: string; data: Hex } {
  const factory = mainnetDeployment().indexFactory;
  if (!factory) throw new Error(NOT_DEPLOYED_MAINNET);
  const problem = selectionProblem(selection) ?? labelProblem(name, symbol);
  if (problem) throw new Error(problem);
  return {
    to: factory,
    data: encodeFunctionData({ abi: FACTORY_ABI, functionName: "createIndex", args: [name.trim(), symbol.trim(), selection.map(entry => universeBySymbol(entry.symbol)!.feed as Hex), selection.map(entry => entry.weightBps)] }),
  };
}

// -------------------------------------------------------------------------------------------------
// Reading created indexes

/** A NotDeployedError (so the MCP server and the APIs report it as such) that names Base mainnet. */
export class FactoryNotDeployedError extends NotDeployedError {
  constructor() {
    super([]);
    this.name = "FactoryNotDeployedError";
    this.message = `GrabitIndexFactory: ${NOT_DEPLOYED_MAINNET}`;
  }
}

const eth = (to: string, data: Hex, tag: string): Call => ({ method: "eth_call", params: [{ to, data }, tag] });

export type IndexSummary = { address: string; name: string; symbol: string; creator: string; createdAt: string; constituents: number; nav: string | null; status: string };
export type IndexList = { factory: string; total: number; indexes: IndexSummary[]; blockNumber: number; blockTime: string };

async function head(fetcher: typeof fetch) {
  const results = await batch([{ method: "eth_chainId", params: [] }, { method: "eth_getBlockByNumber", params: ["latest", false] }], fetcher);
  chainCheck(results);
  const block = results[1] as { number?: unknown } | null;
  const number = BigInt(hex(block?.number));
  return { number: Number(number), tag: `0x${number.toString(16)}`, time: blockTimeOf(results[1]) };
}

type Info = { creator: string; createdAt: bigint; name: string; symbol: string; weightsBps: readonly number[] };

/** The newest indexes (up to INDEX_LIST_LIMIT), newest first, with each one's NAV now. */
export async function readIndexList(fetcher: typeof fetch = rpcFetch): Promise<IndexList> {
  const factory = mainnetDeployment().indexFactory;
  if (!factory) throw new FactoryNotDeployedError();
  const at = await head(fetcher);
  const [countHex] = await batch([eth(factory, encodeFunctionData({ abi: FACTORY_ABI, functionName: "indexCount" }), at.tag)], fetcher);
  const total = Number(decodeFunctionResult({ abi: FACTORY_ABI, functionName: "indexCount", data: hex(countHex) as Hex }));
  const positions = Array.from({ length: Math.min(total, INDEX_LIST_LIMIT) }, (_, offset) => total - 1 - offset);
  const addresses = (await batch(positions.map(position => eth(factory, encodeFunctionData({ abi: FACTORY_ABI, functionName: "indexAt", args: [BigInt(position)] }), at.tag)), fetcher))
    .map(value => (decodeFunctionResult({ abi: FACTORY_ABI, functionName: "indexAt", data: hex(value) as Hex }) as string).toLowerCase());
  const calls = addresses.flatMap(address => [
    eth(factory, encodeFunctionData({ abi: FACTORY_ABI, functionName: "indexInfo", args: [address as Hex] }), at.tag),
    eth(address, encodeFunctionData({ abi: INDEX_FEED_ABI, functionName: "navStatus" }), at.tag),
  ]);
  const results = await batch(calls, fetcher);
  const indexes = addresses.map((address, index) => {
    const info = decodeFunctionResult({ abi: FACTORY_ABI, functionName: "indexInfo", data: hex(results[index * 2]) as Hex }) as Info;
    const [nav, , status] = decodeFunctionResult({ abi: INDEX_FEED_ABI, functionName: "navStatus", data: hex(results[index * 2 + 1]) as Hex }) as readonly [bigint, bigint, number, bigint, bigint];
    return { address, name: info.name, symbol: info.symbol, creator: info.creator.toLowerCase(), createdAt: new Date(Number(info.createdAt) * 1000).toISOString(), constituents: info.weightsBps.length, nav: status === 0 ? nav.toString() : null, status: NAV_STATUS_TEXT[status] ?? "Unknown status" };
  });
  return { factory, total, indexes, blockNumber: at.number, blockTime: at.time };
}

export type IndexConstituent = { symbol: string | null; name: string | null; feed: string; description: string | null; weightBps: number; unitsWad: string; roundId: string; answer: string; updatedAt: string; value: string };
export type IndexDetail = {
  address: string; factory: string; name: string; symbol: string; description: string; creator: string; createdAt: string;
  constituents: IndexConstituent[];
  /** navStatus() as the contract answers it. */
  onchain: { nav: string | null; oldestUpdatedAt: string | null; status: string; statusCode: number; roundId: string };
  /** The NAV recomputed from the per-feed reads at the same block: Σ floor(units × answer / 1e18). */
  recomputed: string;
  matches: boolean | null;
  blockNumber: number; blockTime: string;
};

/** One index's constituents, units and NAV, its feeds read at the same block, and the NAV recomputed from them. */
export async function readIndex(address: string, fetcher: typeof fetch = rpcFetch): Promise<IndexDetail | null> {
  const factory = mainnetDeployment().indexFactory;
  if (!factory) throw new FactoryNotDeployedError();
  if (!/^0x[0-9a-f]{40}$/i.test(address)) throw new Error("Enter a valid index address.");
  const index = address.toLowerCase();
  const at = await head(fetcher);
  const [isIndexHex] = await batch([eth(factory, encodeFunctionData({ abi: FACTORY_ABI, functionName: "isIndex", args: [index as Hex] }), at.tag)], fetcher);
  if (!decodeFunctionResult({ abi: FACTORY_ABI, functionName: "isIndex", data: hex(isIndexHex) as Hex })) return null;
  const [infoHex, countHex, descriptionHex, statusHex] = await batch([
    eth(factory, encodeFunctionData({ abi: FACTORY_ABI, functionName: "indexInfo", args: [index as Hex] }), at.tag),
    eth(index, encodeFunctionData({ abi: INDEX_FEED_ABI, functionName: "constituentCount" }), at.tag),
    eth(index, encodeFunctionData({ abi: INDEX_FEED_ABI, functionName: "description" }), at.tag),
    eth(index, encodeFunctionData({ abi: INDEX_FEED_ABI, functionName: "navStatus" }), at.tag),
  ], fetcher);
  const info = decodeFunctionResult({ abi: FACTORY_ABI, functionName: "indexInfo", data: hex(infoHex) as Hex }) as Info;
  const count = Number(decodeFunctionResult({ abi: INDEX_FEED_ABI, functionName: "constituentCount", data: hex(countHex) as Hex }));
  const description = decodeFunctionResult({ abi: INDEX_FEED_ABI, functionName: "description", data: hex(descriptionHex) as Hex }) as string;
  const [nav, oldest, statusCode, , roundId] = decodeFunctionResult({ abi: INDEX_FEED_ABI, functionName: "navStatus", data: hex(statusHex) as Hex }) as readonly [bigint, bigint, number, bigint, bigint];
  const entries = (await batch(Array.from({ length: count }, (_, position) => eth(index, encodeFunctionData({ abi: INDEX_FEED_ABI, functionName: "constituent", args: [BigInt(position)] }), at.tag)), fetcher))
    .map(value => decodeFunctionResult({ abi: INDEX_FEED_ABI, functionName: "constituent", data: hex(value) as Hex }) as readonly [string, bigint]);
  const rounds = await batch(entries.map(([feed]) => eth(feed, encodeFunctionData({ abi: INDEX_FEED_ABI, functionName: "latestRoundData" }), at.tag)), fetcher);
  let recomputed = 0n;
  const constituents = entries.map(([feed, unitsWad], position) => {
    const stock = universeByFeed(feed);
    const round = decodeRound(rounds[position], stock?.symbol ?? feed);
    const value = unitsWad * round.answer / WAD;
    recomputed += value;
    return {
      symbol: stock?.symbol ?? null, name: stock?.name ?? null, feed: feed.toLowerCase(), description: stock?.description ?? null, weightBps: info.weightsBps[position] ?? 0,
      unitsWad: unitsWad.toString(), roundId: round.roundId.toString(), answer: round.answer.toString(), updatedAt: new Date(round.updatedAt * 1000).toISOString(), value: value.toString(),
    };
  });
  const ok = statusCode === 0;
  return {
    address: index, factory, name: info.name, symbol: info.symbol, description, creator: info.creator.toLowerCase(), createdAt: new Date(Number(info.createdAt) * 1000).toISOString(),
    constituents,
    onchain: { nav: ok ? nav.toString() : null, oldestUpdatedAt: ok ? new Date(Number(oldest) * 1000).toISOString() : null, status: NAV_STATUS_TEXT[statusCode] ?? "Unknown status", statusCode, roundId: roundId.toString() },
    recomputed: recomputed.toString(),
    matches: ok ? nav === recomputed : null,
    blockNumber: at.number, blockTime: at.time,
  };
}

/** Basescan's page for an address on Base mainnet. */
export const baseAddressUrl = (address: string) => `${MAINNET.explorerUrl}/address/${address}`;
