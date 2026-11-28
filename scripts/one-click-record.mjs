/**
 * Records what the one-click basket buy relies on, from the public Base RPC, read-only (eth_call and
 * eth_simulateV1; nothing is signed or sent):
 *
 * - fixtures/base-tokenized-stocks/aero-router-read.json: the Aero Slipstream router's factory() and
 *   WETH9(), and each pinned pool's factory(), tickSpacing(), fee() and slot0().
 * - fixtures/base-tokenized-stocks/aero-quotes.json: the metaquoter's quoteExactInputSingleV3 for $1
 *   and for $25 / 7 of USDC into each pinned pool, and, for the $25 / 7 leg, an eth_simulateV1 of
 *   approve(router, amount) + exactInputSingle(…) + balanceOf(recipient) from an address that holds
 *   USDC (another pinned pool), so the c-token received is the one the router really pays out.
 *
 * Run: node --experimental-loader ./tests/cloudflare-loader.mjs scripts/one-click-record.mjs
 */
import { writeFileSync } from "node:fs";
import { decodeFunctionResult, encodeFunctionData } from "viem";
import { AERO_QUOTER, AERO_ROUTER_ABI, AERO_SWAP_ROUTER, ERC20_ABI, POOL_FEE_ABI, approveUsdcData, decodeQuote, exactInputSingleData, quoteData } from "../lib/oneclick/aero.ts";
import { POOL_TICK_SPACING, STOCK_POOLS, USDC, poolPriceMicros } from "../lib/stocks/pool-prices.ts";

const RPC = "https://mainnet.base.org";
let id = 0;
async function rpc(method, params) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const response = await fetch(RPC, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) });
    const body = await response.json();
    if (body.error?.code === -32007) { await new Promise(resolve => setTimeout(resolve, 1200)); continue; }
    if (body.error) throw Object.assign(new Error(body.error.message), { data: body.error.data });
    return body.result;
  }
  throw new Error("rate limited");
}
const pause = () => new Promise(resolve => setTimeout(resolve, 250));

const block = await rpc("eth_getBlockByNumber", ["latest", false]);
const tag = block.number;
const at = { blockNumber: Number(BigInt(tag)), blockTime: new Date(Number(BigInt(block.timestamp)) * 1000).toISOString() };
const call = (to, data) => rpc("eth_call", [{ to, data }, tag]);
const router = {
  address: AERO_SWAP_ROUTER,
  factory: await call(AERO_SWAP_ROUTER, encodeFunctionData({ abi: AERO_ROUTER_ABI, functionName: "factory" })),
  WETH9: await call(AERO_SWAP_ROUTER, encodeFunctionData({ abi: AERO_ROUTER_ABI, functionName: "WETH9" })),
};
const pools = [];
const quotes = [];
const LEG = 25_000_000n / 7n;
for (const [index, entry] of STOCK_POOLS.entries()) {
  const [factory, tickSpacing, fee, slot0] = [await call(entry.pool, "0xc45a0155"), await call(entry.pool, "0xd0c93a7c"), await call(entry.pool, encodeFunctionData({ abi: POOL_FEE_ABI, functionName: "fee" })), await call(entry.pool, "0x3850c7bd")];
  pools.push({ symbol: entry.symbol, pool: entry.pool, factory, tickSpacing, fee, slot0 });
  await pause();
  const stableIsToken0 = BigInt(USDC.address) < BigInt(entry.token);
  const spotMicros = poolPriceMicros(BigInt(`0x${slot0.slice(2, 66)}`), stableIsToken0).toString();
  const one = await call(AERO_QUOTER, quoteData(entry.pool, 1_000_000n));
  const leg = await call(AERO_QUOTER, quoteData(entry.pool, LEG));
  await pause();
  // The buyer stand-in: another pinned pool, which holds USDC. Its USDC is untouched: this is a simulation.
  const from = STOCK_POOLS[(index + 1) % STOCK_POOLS.length].pool;
  const recipient = "0x000000000000000000000000000000000000c0de";
  const swap = exactInputSingleData({ token: entry.token, tickSpacing: POOL_TICK_SPACING, recipient, deadline: BigInt(Math.floor(Date.now() / 1000) + 600), amountIn: LEG, amountOutMinimum: decodeQuote(leg).amountOut });
  const simulated = await rpc("eth_simulateV1", [{ blockStateCalls: [{ calls: [
    { from, to: USDC.address, data: approveUsdcData(LEG) },
    { from, to: AERO_SWAP_ROUTER, data: swap },
    { from, to: entry.token, data: encodeFunctionData({ abi: ERC20_ABI, functionName: "balanceOf", args: [recipient] }) },
  ] }], validation: false }, tag]);
  const results = simulated[0].calls;
  const routerOut = results[1].status === "0x1" ? decodeFunctionResult({ abi: AERO_ROUTER_ABI, functionName: "exactInputSingle", data: results[1].returnData }).toString() : null;
  const received = results[2].status === "0x1" ? BigInt(results[2].returnData).toString() : null;
  quotes.push({
    symbol: entry.symbol, token: entry.token, pool: entry.pool, spotMicros, fee: Number(BigInt(fee)),
    quote1Usd: { amountIn: "1000000", raw: one, amountOut: decodeQuote(one).amountOut.toString() },
    quoteLeg: { amountIn: LEG.toString(), raw: leg, amountOut: decodeQuote(leg).amountOut.toString() },
    simulation: { from, recipient, statuses: results.map(result => result.status), gasUsed: results.map(result => result.gasUsed), routerAmountOut: routerOut, recipientBalance: received, errors: results.map(result => result.error ?? null) },
  });
  console.log(entry.symbol, "quote", decodeQuote(leg).amountOut, "router", routerOut, "received", received, results.map(r => r.status).join(","));
  await pause();
}
const dir = new URL("../fixtures/base-tokenized-stocks/", import.meta.url);
writeFileSync(new URL("aero-router-read.json", dir), `${JSON.stringify({ readAt: new Date().toISOString(), rpc: RPC, ...at, router, pools }, null, 1)}\n`);
writeFileSync(new URL("aero-quotes.json", dir), `${JSON.stringify({ readAt: new Date().toISOString(), rpc: RPC, ...at, quoter: AERO_QUOTER, router: AERO_SWAP_ROUTER, usdc: USDC.address, legAmountIn: LEG.toString(), quotes }, null, 1)}\n`);
