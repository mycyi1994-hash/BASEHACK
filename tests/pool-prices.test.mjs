import "./fixtures/deployment.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { comparePrices, formatDifference, poolPriceMicros, POOL_FACTORY, POOL_TICK_SPACING, readPoolPrices, USDC, XSTOCK_POOLS } from "../lib/xstocks/pool-prices.ts";
import { runXStocksCycle, STATE_LATEST } from "../lib/xstocks/cycle.ts";
import { XSTOCKS_CONSTITUENTS } from "../lib/xstocks/basket.ts";
import { baseMarket, POOLS_READ, SQRT_PRICES, word } from "./fixtures/base-market.mjs";

// Dollars per whole c-token from each pool's recorded slot0 (28 Nov 2026), computed independently as
// floor(10^8 × 2^192 / sqrtPriceX96²) for USDC (6 decimals) as token0 and the c-token (8) as token1.
const POOL_MICROS = { AAPLc: "358813373", MSFTc: "494700165", NVDAc: "148271113", AMZNc: "254346007", METAc: "626075016", TSLAc: "398526130", GOOGLc: "275000735" };
const dex = (token) => JSON.parse(readFileSync(new URL(`../fixtures/base-tokenized-stocks/dex-${token}.json`, import.meta.url), "utf8"));
const DEX_FILES = {
  AAPLc: "0xb200000000000000000000C2e324d24d7eEcd1fb", MSFTc: "0xB200000000000000000000Ab99cFa739E253872B", NVDAc: "0xb20000000000000000000078ee7ce2fE4908108C", AMZNc: "0xb200000000000000000000d9192b6B456483C2E8",
  METAc: "0xb2000000000000000000008bC8786B856E61707C", TSLAc: "0xb2000000000000000000001e800a7f5189430cD0", GOOGLc: "0xb2000000000000000000002D0BA3164cc74f58B7",
};

test("each pinned pool is the deepest c-token/USDC pool DexScreener listed, and was confirmed on chain", () => {
  assert.deepEqual(XSTOCK_POOLS.map((pool) => pool.symbol), XSTOCKS_CONSTITUENTS.map((item) => item.symbol));
  for (const pool of XSTOCK_POOLS) {
    const pairs = dex(DEX_FILES[pool.symbol]).filter((pair) => pair.quoteToken.address.toLowerCase() === USDC.address && pair.baseToken.address.toLowerCase() === pool.token);
    const deepest = pairs.reduce((a, b) => ((b.liquidity?.usd ?? 0) > (a.liquidity?.usd ?? 0) ? b : a));
    assert.equal(deepest.pairAddress.toLowerCase(), pool.pool, `${pool.symbol} deepest USDC pool`);
    assert.equal(deepest.dexId, "aero");
    const onchain = POOLS_READ.pools.find((row) => row.symbol === pool.symbol);
    assert.equal(`0x${onchain.token0.slice(-40)}`, USDC.address);
    assert.equal(`0x${onchain.token1.slice(-40)}`, pool.token);
    assert.equal(`0x${onchain.factory.slice(-40)}`, POOL_FACTORY);
    assert.equal(`0x${onchain.factoryGetPool.slice(-40)}`, pool.pool);
    assert.equal(Number(BigInt(onchain.tickSpacing)), POOL_TICK_SPACING);
    assert.equal(Number(BigInt(onchain.tokenDecimals)), 8);
  }
  assert.equal(Number(BigInt(POOLS_READ.usdcDecimals)), 6);
});

test("a pool's sqrt price gives dollars per whole c-token, for 8-decimal tokens and 6-decimal USDC", () => {
  for (const pool of XSTOCK_POOLS) {
    const micros = poolPriceMicros(SQRT_PRICES[pool.symbol], true);
    assert.equal(micros.toString(), POOL_MICROS[pool.symbol], pool.symbol);
    // Within half a percent of the price DexScreener showed for the same pool.
    const shown = Number(dex(DEX_FILES[pool.symbol]).find((pair) => pair.pairAddress.toLowerCase() === pool.pool).priceUsd);
    assert.ok(Math.abs(Number(micros) / 1e6 / shown - 1) < 0.005, `${pool.symbol} ${Number(micros) / 1e6} vs ${shown}`);
  }
  // The same pool with the tokens the other way round quotes the reciprocal.
  const inverse = (1n << 192n) / SQRT_PRICES.AAPLc;
  assert.ok(Math.abs(Number(poolPriceMicros(inverse, false)) - Number(POOL_MICROS.AAPLc)) <= 1);
  // An 18-decimal token against USDC: the same dollars from the same ratio of whole tokens.
  assert.equal(poolPriceMicros(SQRT_PRICES.AAPLc * 10n ** 5n, true, 18), BigInt(POOL_MICROS.AAPLc));
  assert.throws(() => poolPriceMicros(0n, true), /no price/);
});

test("the browser reads every pool at one block after confirming its tokens, factory and decimals", async () => {
  const sqrtAt = (symbol) => ({ method, params }) => method === "eth_call" && params[0].to === XSTOCK_POOLS.find((pool) => pool.symbol === symbol).pool && params[0].data === "0x3850c7bd" ? `0x${word(SQRT_PRICES[symbol])}${word(0).repeat(5)}` : undefined;
  const all = ({ method, params }) => {
    for (const pool of XSTOCK_POOLS) { const value = sqrtAt(pool.symbol)({ method, params }); if (value) return value; }
    return undefined;
  };
  const read = await readPoolPrices(baseMarket({ blockTime: "2026-11-28T06:28:45.000Z", rpc: all }).fetcher);
  assert.equal(read.blockNumber, 0x3c5a692);
  assert.deepEqual(read.prices.map((price) => [price.symbol, price.priceMicros]), XSTOCK_POOLS.map((pool) => [pool.symbol, POOL_MICROS[pool.symbol]]));
  const elsewhere = "0x" + "9".repeat(40);
  const on = (to, data, value) => ({ method, params }) => method === "eth_call" && params[0].to === to && params[0].data.startsWith(data) && (to !== POOL_FACTORY || params[0].data.includes(XSTOCK_POOLS[0].token.slice(2))) ? value : undefined;
  await assert.rejects(readPoolPrices(baseMarket({ rpc: on(POOL_FACTORY, "0x28af8d0b", `0x${word(elsewhere)}`) }).fetcher), /different AAPLc pool/);
  await assert.rejects(readPoolPrices(baseMarket({ rpc: on(XSTOCK_POOLS[5].pool, "0xd21220a7", `0x${word(elsewhere)}`) }).fetcher), /TSLAc pool holds other tokens/);
  await assert.rejects(readPoolPrices(baseMarket({ rpc: on(XSTOCK_POOLS[2].token, "0x313ce567", `0x${word(18)}`) }).fetcher), /NVDAc no longer has 8 decimals/);
  await assert.rejects(readPoolPrices(baseMarket({ rpc: on(USDC.address, "0x313ce567", `0x${word(18)}`) }).fetcher), /USDC no longer has 6 decimals/);
  await assert.rejects(readPoolPrices(baseMarket({ rpc: ({ method }) => method === "eth_chainId" ? "0x1" : undefined }).fetcher), /not Base mainnet/);
});

function composition(priceOf) {
  const holdings = XSTOCK_POOLS.map((pool) => ({ symbol: pool.symbol, address: pool.token, weightBps: 1429, unitsWad: "50000000000000000", priceMicros: priceOf(pool.symbol), valueMicros: "0", priceTime: "", priceSource: "" }));
  const nav = holdings.reduce((sum, row) => sum + (BigInt(row.unitsWad) * BigInt(row.priceMicros)) / 10n ** 18n, 0n);
  return { holdings, navPerShareMicros: nav.toString() };
}
const pools = { prices: XSTOCK_POOLS.map((pool) => ({ symbol: pool.symbol, token: pool.token, pool: pool.pool, stable: pool.stable.symbol, priceMicros: POOL_MICROS[pool.symbol] })) };

test("recorded prices agree with the pools when the NAV at pool prices is within 1%", () => {
  const same = comparePrices(composition((symbol) => POOL_MICROS[symbol]), pools);
  assert.equal(same.agrees, true);
  assert.equal(same.navDifferenceBps, 0);
  assert.equal(same.poolNavMicros, same.recordedNavMicros);
  // One thin pool moved 6% by a trade moves this NAV by under 1%, so the record still agrees...
  const moved = comparePrices(composition((symbol) => symbol === "AAPLc" ? (BigInt(POOL_MICROS.AAPLc) * 106n / 100n).toString() : POOL_MICROS[symbol]), pools);
  assert.equal(formatDifference(moved.rows[0].differenceBps), "−5.66%");
  assert.equal(moved.agrees, true);
  // ...while a wrong price of 10% on the largest holding moves it by more.
  const wrong = comparePrices(composition((symbol) => symbol === "METAc" ? (BigInt(POOL_MICROS.METAc) * 110n / 100n).toString() : POOL_MICROS[symbol]), pools);
  assert.equal(wrong.agrees, false);
  assert.ok(wrong.navDifferenceBps < -100);
  const other = composition((symbol) => POOL_MICROS[symbol]);
  other.holdings[0].address = "0x" + "1".repeat(40);
  assert.equal(comparePrices(other, pools), null);
  assert.equal(formatDifference(12), "+0.12%");
  assert.equal(formatDifference(-0.4), "0.00%");
});

function memoryRepo() {
  const rows = new Map();
  return { rows, async getState(key) { return rows.has(key) ? { value: rows.get(key) } : null; }, async setState(key, value) { rows.set(key, value); }, async saveSettlement() {}, async deleteStatesWithPrefix() {} };
}
// Monday 30 Nov 2026, 10:20 New York: the session is open.
const now = "2026-11-30T15:20:00.000Z";

test("the publisher records a NAV only when the feeds agree with the pools, and goes ahead if they cannot be read", async (t) => {
  const run = async (answers, poolPrices) => {
    const repo = memoryRepo();
    const requests = [];
    const settlement = { async settle(request) { requests.push(request); return { id: "stl", payloadHash: "0x", blockNumber: null, status: "confirmed", txHash: "0x1", error: null }; } };
    t.mock.method(globalThis, "fetch", baseMarket({ blockTime: now, answers, updatedAt: "2026-11-30T14:40:00.000Z" }).fetcher);
    const result = await runXStocksCycle({}, repo, settlement, now, { poolPrices });
    t.mock.restoreAll();
    return { result, requests, latest: JSON.parse(repo.rows.get(STATE_LATEST)) };
  };
  const read = async () => ({ blockNumber: 63300000, blockTime: now, ...pools });
  const at = (symbol, micros) => ({ [symbol]: BigInt(micros) * 100n });
  const agreed = await run(Object.assign({}, ...XSTOCK_POOLS.map((pool) => at(pool.symbol, POOL_MICROS[pool.symbol]))), read);
  assert.deepEqual(agreed.latest.blockers, []);
  assert.equal(agreed.requests.filter((request) => request.action === "publish_nav").length, 1);

  const wrong = await run({ ...Object.assign({}, ...XSTOCK_POOLS.map((pool) => at(pool.symbol, POOL_MICROS[pool.symbol]))), ...at("NVDAc", BigInt(POOL_MICROS.NVDAc) * 10n) }, read);
  assert.equal(wrong.requests.filter((request) => request.action === "publish_nav").length, 0);
  assert.match(wrong.latest.blockers.join(" "), /The NAV at the Base pools \(block 63300000\) is −\d+\.\d+% from the NAV at the Coinbase NAV feeds, beyond 1% \(widest: NVDAc pool −90\.00%\)/);

  const unreadable = await run({}, async () => { throw new Error("pool RPC 503"); });
  assert.deepEqual(unreadable.latest.blockers, []);
  assert.equal(unreadable.requests.filter((request) => request.action === "publish_nav").length, 1);
  assert.match(unreadable.result.warnings.join(" "), /not compared with the Base pools: pool RPC 503/);
});

test("the default pool read in the cycle goes to the Base pools themselves", async (t) => {
  const repo = memoryRepo();
  const requests = [];
  const settlement = { async settle(request) { requests.push(request); return { id: "stl", payloadHash: "0x", blockNumber: null, status: "confirmed", txHash: "0x1", error: null }; } };
  // The fake pools quote each c-token at its feed's answer, so the comparison agrees.
  t.mock.method(globalThis, "fetch", baseMarket({ blockTime: now, updatedAt: "2026-11-30T14:40:00.000Z" }).fetcher);
  const result = await runXStocksCycle({}, repo, settlement, now);
  assert.deepEqual(JSON.parse(repo.rows.get(STATE_LATEST)).blockers, []);
  assert.doesNotMatch(result.warnings.join(" "), /not compared/);
  assert.equal(requests.filter((request) => request.action === "publish_nav").length, 1);
});
