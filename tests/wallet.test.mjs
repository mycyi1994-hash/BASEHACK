import "./fixtures/deployment.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { evaluateBasket, constituentsWithAddresses, XSTOCKS_CONSTITUENTS } from "../lib/xstocks/basket.ts";
import { decodeSymbol, MAINNET, quantity, readBalances, readTokenFacts, tokenExplorerUrl, XSTOCK_TOKENS } from "../lib/xstocks/mainnet.ts";
import { buildStatement, formatUnits, parseUsd, planBasket, valueWallet } from "../lib/xstocks/wallet.ts";
import { abiString, LIST, POOLS_READ, ustxQuotes, word } from "./fixtures/base-market.mjs";

const now = "2026-11-30T15:30:00.000Z";
const WAD = 10n ** 18n;
const TOKEN = 10n ** 8n;

async function composition() {
  const quotes = ustxQuotes(now, (i) => 200_000_000n + BigInt(i) * 50_000_000n);
  return (await evaluateBasket({ constituents: constituentsWithAddresses(), quotes, previous: null, now, maxQuoteAgeMinutes: 60 })).composition;
}

function rpc(handler) {
  const calls = [];
  const fetcher = async (_url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body);
    return Response.json(body.map((call) => ({ jsonrpc: "2.0", id: call.id, result: handler(call) })));
  };
  return { fetcher, calls };
}

test("the pinned c-token list covers the basket's constituents in order, as Coinbase lists them", () => {
  assert.deepEqual(XSTOCK_TOKENS.map((token) => token.symbol), XSTOCKS_CONSTITUENTS.map((item) => item.symbol));
  for (const token of XSTOCK_TOKENS) {
    assert.match(token.address, /^0xb2[0-9a-f]{38}$/);
    const listed = LIST.tokens.find((row) => row.contract_address.toLowerCase() === token.address);
    assert.equal(listed?.symbol, token.symbol);
    assert.equal(listed.decimals, 8);
  }
  assert.equal(MAINNET.chainId, 8453);
  assert.equal(tokenExplorerUrl(XSTOCK_TOKENS[0].address), `https://basescan.org/token/${XSTOCK_TOKENS[0].address}`);
});

test("B20 tokens answer standard ERC-20 reads: the recorded balanceOf and decimals of AAPLc", () => {
  const batch = JSON.parse(readFileSync(new URL("../fixtures/base-tokenized-stocks/b20-balance-and-feed-batch.json", import.meta.url), "utf8"));
  assert.equal(quantity(batch.response.find((item) => item.id === 0).result), 8453n);
  assert.equal(quantity(batch.response.find((item) => item.id === 3).result), 8n);
  assert.ok(quantity(batch.response.find((item) => item.id === 2).result) > 0n, "the AAPLc pool holds AAPLc");
  for (const pool of POOLS_READ.pools) assert.equal(pool.tokenCode, "0xef", `${pool.symbol} is a precompile`);
});

test("wallet value uses the verified document's price per token address, with 8-decimal units and integer truncation", async () => {
  const doc = await composition();
  const balances = { owner: "0x" + "a".repeat(40), blockNumber: 10, blockTime: now, balances: XSTOCK_TOKENS.map((token, i) => ({ ...token, units: (BigInt(i) * TOKEN / 3n).toString() })) };
  const valuation = valueWallet(balances, doc);
  let total = 0n;
  for (const [i, row] of valuation.rows.entries()) {
    const price = BigInt(doc.holdings.find((holding) => holding.address === XSTOCK_TOKENS[i].address).priceMicros);
    const expected = (BigInt(i) * TOKEN / 3n) * price / TOKEN;
    assert.equal(row.valueMicros, expected.toString());
    total += expected;
  }
  // One whole NVDAc (index 2) at $300 is worth $300.
  assert.equal(valueWallet({ ...balances, balances: [{ ...XSTOCK_TOKENS[2], units: TOKEN.toString() }] }, doc).totalMicros, "300000000");
  assert.equal(valuation.totalMicros, total.toString());
  assert.equal(valuation.rows[0].weightBps, 0);
  assert.ok(valuation.rows.reduce((sum, row) => sum + row.weightBps, 0) <= 10_000);
  assert.ok(valuation.rows.every((row) => row.modelWeightBps > 1380 && row.modelWeightBps < 1440));
  const statement = buildStatement(balances, valuation, { effectiveAt: now, holdingsHash: "0x" + "1".repeat(64), transactionHash: null }, new Date(now));
  assert.equal(statement.balances.blockNumber, 10);
  assert.equal(statement.balances.chainId, 8453);
  assert.equal(statement.holdings[0].decimals, 8);
  assert.equal(statement.totalValueMicros, valuation.totalMicros);
  assert.equal(statement.holdings.length, XSTOCK_TOKENS.length);
  assert.match(statement.scope, /7 Coinbase tokenized stocks/);
  const empty = valueWallet({ ...balances, balances: balances.balances.map((row) => ({ ...row, units: "0" })) }, doc);
  assert.equal(empty.totalMicros, "0");
  assert.throws(() => valueWallet({ ...balances, balances: [{ symbol: "XYZc", address: "0x" + "9".repeat(40), units: "1" }] }, doc));
});

test("the basket plan splits an amount by current value weights without exceeding it", async () => {
  const doc = await composition();
  const plan = planBasket(1_000_000_000n, doc);
  assert.equal(plan.length, XSTOCK_TOKENS.length);
  const spent = plan.reduce((sum, row) => sum + BigInt(row.usdMicros), 0n);
  assert.ok(spent <= 1_000_000_000n && spent > 999_999_990n);
  for (const row of plan) assert.equal(row.units, (BigInt(row.usdMicros) * TOKEN / BigInt(row.priceMicros)).toString());
  assert.deepEqual(planBasket(0n, doc), []);
  assert.equal(parseUsd("1,000"), 1_000_000_000n);
  assert.equal(parseUsd("$250.5"), 250_500_000n);
  assert.equal(parseUsd("abc"), null);
  assert.equal(parseUsd("1.1234567"), null);
  assert.equal(formatUnits((WAD * 3n / 2n).toString()), "1.500000");
  assert.equal(formatUnits("150000000", 6, 8), "1.500000");
  assert.equal(formatUnits("1", 10, 8), "0.0000000100");
});

test("balances are read at one block after confirming Base mainnet", async () => {
  const owner = "0x" + "b".repeat(40);
  const { fetcher, calls } = rpc((call) => {
    if (call.method === "eth_chainId") return "0x2105";
    if (call.method === "eth_blockNumber") return "0x3e8";
    if (call.method === "eth_getBlockByNumber") return { timestamp: "0x66f2a000" };
    return "0x" + word(call.params[0].to === XSTOCK_TOKENS[2].address ? 5n * TOKEN : 0n);
  });
  const balances = await readBalances(owner, fetcher);
  assert.equal(balances.blockNumber, 1000);
  assert.equal(balances.balances[2].units, (5n * TOKEN).toString());
  assert.ok(calls[1].filter((call) => call.method === "eth_call").every((call) => call.params[1] === "0x3e8" && call.params[0].data.endsWith("b".repeat(40))));
  const wrongChain = rpc((call) => call.method === "eth_chainId" ? "0xc4" : "0x1");
  await assert.rejects(readBalances(owner, wrongChain.fetcher), /not Base mainnet \(8453\)/);
  await assert.rejects(readBalances("0x1234", fetcher), /valid public EVM address/);
});

test("token facts require code, the expected symbol and 8 decimals; a B20 precompile's 0xef counts as code", async () => {
  const { fetcher } = rpc((call) => {
    if (call.method === "eth_chainId") return "0x2105";
    if (call.method === "eth_getCode") return call.params[0] === XSTOCK_TOKENS[5].address ? "0x" : "0xef";
    const token = XSTOCK_TOKENS.find((item) => item.address === call.params[0].to);
    if (call.params[0].data === "0x95d89b41") return abiString(token === XSTOCK_TOKENS[1] ? "FAKE" : token.symbol);
    return "0x" + word(token === XSTOCK_TOKENS[3] ? 18 : 8);
  });
  const facts = await readTokenFacts(fetcher);
  assert.deepEqual(facts.map((fact) => fact.matches), [true, false, true, false, true, false, true]);
  const { fetcher: counting, calls } = rpc((call) => call.method === "eth_chainId" ? "0x2105" : call.method === "eth_getCode" ? "0xef" : call.params[0].data === "0x95d89b41" ? abiString(XSTOCK_TOKENS.find((item) => item.address === call.params[0].to).symbol) : "0x" + word(8));
  assert.ok((await readTokenFacts(counting)).every((fact) => fact.matches));
  assert.ok(calls.length >= 2 && calls.every((body) => body.length <= 10));
  assert.equal(facts[1].chainSymbol, "FAKE");
  assert.equal(decodeSymbol("0x" + Buffer.from("AAPLc").toString("hex").padEnd(64, "0")), "AAPLc");
  assert.equal(decodeSymbol("not hex"), null);
});
