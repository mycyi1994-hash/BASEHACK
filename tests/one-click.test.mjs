import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { decodeFunctionData } from "viem";
import { AERO_ROUTER_ABI, AERO_SWAP_ROUTER, ERC20_ABI, decodeQuote, feePercentText } from "../lib/oneclick/aero.ts";
import {
  ONE_CLICK_DEFAULTS, ONE_CLICK_DISABLED, basketLegs, buyCalls, capProblem, legFromJson, legJson, minimumOut, oneClickConfig, oneClickGates, orderDeadline,
  paidPerToken, priceImpactBps, splitOrder,
} from "../lib/oneclick/route.ts";
import { oneClickQuote, parseTarget } from "../lib/oneclick/server.ts";
import { sendBasketOrder } from "../lib/oneclick/send.ts";
import { approvalMicros, centsProblem, feeRangePips, oneClickStep } from "../lib/oneclick/panel.ts";
import { POOL_FACTORY, STOCK_POOLS, USDC } from "../lib/stocks/pool-prices.ts";
import { marketSession } from "../lib/stocks/market-session.ts";
import { encodeBuilderCodes } from "../lib/builder-code.ts";
import { GEOBLOCK_MESSAGE, isTransactingRequest } from "../lib/geoblock.ts";
import { legsRegistryGate } from "../lib/oneclick/quote.ts";
import { GET_ORACLE_PARAMS, ORACLE_REGISTRY } from "../lib/stocks/oracle-registry.ts";
import { POST as quoteRoute } from "../app/api/one-click/quote/route.ts";

const QUOTES = JSON.parse(readFileSync(new URL("../fixtures/base-tokenized-stocks/aero-quotes.json", import.meta.url), "utf8"));
const ROUTER_READ = JSON.parse(readFileSync(new URL("../fixtures/base-tokenized-stocks/aero-router-read.json", import.meta.url), "utf8"));
const BUYER = "0x00000000000000000000000000000000000b0b0b";
const MAX = (1n << 256n) - 1n;
// Tuesday 1 December 2026, 15:00 UTC: 10:00 in New York, the session is open.
const OPEN = Date.parse("2026-12-01T15:00:00Z");
const CLOSED = Date.parse("2026-11-28T15:00:00Z"); // a Saturday

/** Legs as the quote would return them, from the recorded quoter answers for $25 / 7 a leg. */
function fixtureLegs(slippageBps = 50) {
  return QUOTES.quotes.map(row => {
    const entry = STOCK_POOLS.find(pool => pool.symbol === row.symbol);
    const amountIn = BigInt(row.quoteLeg.amountIn);
    const amountOut = BigInt(row.quoteLeg.amountOut);
    const spotMicros = BigInt(row.spotMicros);
    return { symbol: row.symbol, token: entry.token, pool: entry.pool, weightBps: 1428, amountIn, amountOut, minOut: minimumOut(amountOut, slippageBps), spotMicros, navMicros: spotMicros, feedUpdatedAt: new Date(OPEN - 60_000).toISOString(), gapBps: 0, impactBps: priceImpactBps(amountIn, amountOut, spotMicros), feePips: row.fee };
  });
}

test("the recorded router and quoter: the router serves the pinned pools' factory, and every quote equals what the router paid in the simulation", () => {
  assert.equal(`0x${ROUTER_READ.router.factory.slice(-40)}`, POOL_FACTORY);
  assert.equal(ROUTER_READ.router.address, AERO_SWAP_ROUTER);
  for (const pool of ROUTER_READ.pools) assert.equal(`0x${pool.factory.slice(-40)}`, POOL_FACTORY, pool.symbol);
  assert.equal(QUOTES.quotes.length, 7);
  for (const row of QUOTES.quotes) {
    assert.equal(decodeQuote(row.quoteLeg.raw).amountOut.toString(), row.quoteLeg.amountOut);
    assert.deepEqual(row.simulation.statuses, ["0x1", "0x1", "0x1"], row.symbol);
    assert.equal(row.simulation.routerAmountOut, row.quoteLeg.amountOut, `${row.symbol}: router paid the quote`);
    assert.equal(row.simulation.recipientBalance, row.quoteLeg.amountOut, `${row.symbol}: the c-token reached the recipient`);
  }
});

test("off unless the var is the exact string \"true\", which the build pins since the owner's decision of 29 Nov 2026; caps 25 and 50, slippage 0.5% and never above 1%", () => {
  assert.deepEqual(oneClickConfig({}), { enabled: false, ...ONE_CLICK_DEFAULTS });
  for (const value of ["", "false", "1", "TRUE", "yes", " true"]) assert.equal(oneClickConfig({ ONE_CLICK_BUY_ENABLED: value }).enabled, false, value);
  assert.equal(oneClickConfig({ ONE_CLICK_BUY_ENABLED: "true" }).enabled, true);
  assert.equal(oneClickConfig({ ONE_CLICK_MAX_SLIPPAGE_BPS: "500" }).maxSlippageBps, 100);
  assert.equal(oneClickConfig({ ONE_CLICK_MAX_USD: "-3", ONE_CLICK_DAILY_USD: "abc" }).maxOrderUsd, 25);
  assert.equal(ONE_CLICK_DISABLED, "One-click buying is not enabled");
  // The build pins the Worker var (vite.config.ts): "true" since the owner approved it on 29 Nov 2026.
  const viteConfig = readFileSync(new URL("../vite.config.ts", import.meta.url), "utf8");
  assert.match(viteConfig, /ONE_CLICK_BUY_ENABLED: "true"/);
  // The caps keep their defaults in the build: $25 an order, $50 a wallet a day, 0.5% slippage.
  assert.match(viteConfig, /ONE_CLICK_MAX_USD: process\.env\.ONE_CLICK_MAX_USD \?\? "25"/);
  assert.match(viteConfig, /ONE_CLICK_DAILY_USD: process\.env\.ONE_CLICK_DAILY_USD \?\? "50"/);
  assert.match(viteConfig, /ONE_CLICK_MAX_SLIPPAGE_BPS: process\.env\.ONE_CLICK_MAX_SLIPPAGE_BPS \?\? "50"/);
});

test("the panel: a control that sends exists in one state only; every other state is its reason, and the disabled branch is the preview", () => {
  const ready = { enabled: true, blocked: false, connected: true, amountProblem: null, read: "live", blockers: [] };
  assert.equal(oneClickStep(ready), "review");
  // The var at "false" (or anything but "true"): the preview and the "not enabled" notice, whatever else holds.
  assert.equal(oneClickStep({ ...ready, enabled: false }), "off");
  assert.equal(oneClickStep({ ...ready, enabled: oneClickConfig({ ONE_CLICK_BUY_ENABLED: "false" }).enabled }), "off");
  assert.equal(oneClickStep({ ...ready, enabled: oneClickConfig({ ONE_CLICK_BUY_ENABLED: "true" }).enabled }), "review");
  // The US geoblock comes before everything else that is enabled.
  assert.equal(oneClickStep({ ...ready, blocked: true }), "region");
  assert.equal(oneClickStep({ ...ready, blocked: true, connected: false, blockers: ["closed"] }), "region");
  // A gate (the session closed, a stale feed, a paused token, a pool off its feed) lists its reasons, with or without a wallet.
  const closed = oneClickGates({ now: CLOSED, session: marketSession(CLOSED), blockTime: new Date(CLOSED - 5_000).toISOString(), legs: [], listingBlockers: null, routerChecked: true });
  assert.match(closed.join(" "), /US stock market session is closed/);
  assert.equal(oneClickStep({ ...ready, blockers: closed }), "gated");
  assert.equal(oneClickStep({ ...ready, connected: false, blockers: closed }), "gated");
  // No wallet: the connect prompt, also while the quote is still being read (the server-rendered page).
  assert.equal(oneClickStep({ ...ready, connected: false }), "connect");
  assert.equal(oneClickStep({ ...ready, connected: false, read: "loading" }), "connect");
  assert.equal(oneClickStep({ ...ready, amountProblem: capProblem(26_000_000n, 0n, ONE_CLICK_DEFAULTS) }), "amount");
  assert.equal(oneClickStep({ ...ready, read: "unavailable" }), "unavailable");
  assert.equal(oneClickStep({ ...ready, read: "loading" }), "reading");
  // Every combination but one has nothing to press.
  let sending = 0;
  for (const enabled of [true, false]) for (const blocked of [true, false]) for (const connected of [true, false]) for (const amountProblem of [null, "The minimum order is $1."]) for (const read of ["loading", "live", "unavailable"]) for (const blockers of [[], ["a gate"]]) {
    if (oneClickStep({ enabled, blocked, connected, amountProblem, read, blockers }) === "review") { sending += 1; assert.deepEqual({ enabled, blocked, connected, amountProblem, read, blockers }, ready); }
  }
  assert.equal(sending, 1);

  // The review's figures: the approval is the legs' total to the base unit, and an amount is in whole cents.
  const legs = fixtureLegs();
  assert.equal(approvalMicros(legs), legs.reduce((sum, leg) => sum + leg.amountIn, 0n));
  assert.equal(approvalMicros(splitOrder(10_000_000n, basketLegs({ kind: "mag7" }).legs).map(amountIn => ({ amountIn }))), 10_000_000n);
  assert.equal(centsProblem(10_000_000n), null);
  assert.equal(centsProblem(10_010_000n), null);
  assert.match(centsProblem(10_005_000n), /at most two decimals/);
  const fees = feeRangePips(legs);
  assert.ok(fees.low <= fees.high && legs.every(leg => leg.feePips >= fees.low && leg.feePips <= fees.high));
});

test("legs: MAG7's seven equal weights; an index only when every stock has a pinned pool, its weights rescaled", () => {
  const mag7 = basketLegs({ kind: "mag7" }).legs;
  assert.equal(mag7.length, 7);
  assert.equal(mag7.reduce((sum, leg) => sum + leg.weightBps, 0), 10_000);
  assert.deepEqual(mag7.map(leg => leg.pool), STOCK_POOLS.map(entry => entry.pool));
  const index = basketLegs({ kind: "index", address: "0x1", holdings: [{ symbol: "NVDAc", weightBps: 5_001 }, { symbol: "MSFTc", weightBps: 2_000 }, { symbol: "GOOGLc", weightBps: 1_500 }, { symbol: "METAc", weightBps: 1_499 }] }).legs;
  assert.equal(index.reduce((sum, leg) => sum + leg.weightBps, 0), 10_000);
  assert.equal(index[0].weightBps, 5_001);
  // Weights that do not sum to 10,000 (rounded value weights) are rescaled, the remainder on the largest.
  const rounded = basketLegs({ kind: "index", address: "0x1", holdings: [{ symbol: "AAPLc", weightBps: 3_333 }, { symbol: "TSLAc", weightBps: 3_333 }, { symbol: "AMZNc", weightBps: 3_333 }] }).legs;
  assert.deepEqual(rounded.map(leg => leg.weightBps), [3_334, 3_333, 3_333]);
  assert.match(basketLegs({ kind: "index", address: "0x1", holdings: [{ symbol: "MSTRc", weightBps: 5_000 }, { symbol: "CRCLc", weightBps: 5_000 }] }).problem, /MSTRc, CRCLc have no pinned Base pool/);
  assert.match(basketLegs({ kind: "index", address: "0x1", holdings: [] }).problem, /no constituents/);
});

test("the order splits to the exact total; each minimum is the fresh quote less the slippage, rounded down", () => {
  const legs = basketLegs({ kind: "mag7" }).legs;
  for (const total of [1_000_000n, 10_000_000n, 25_000_000n, 24_999_999n]) {
    const parts = splitOrder(total, legs);
    assert.equal(parts.reduce((sum, part) => sum + part, 0n), total);
    assert.ok(parts.every(part => part > 0n));
  }
  for (const leg of fixtureLegs()) {
    assert.equal(leg.minOut, leg.amountOut * 9_950n / 10_000n);
    assert.ok(leg.minOut < leg.amountOut && leg.minOut > 0n);
  }
  assert.equal(minimumOut(1_000_000n, 0), 1_000_000n);
  assert.equal(minimumOut(1_000_000n, 100), 990_000n);
  assert.throws(() => minimumOut(1_000_000n, 101), /between 0% and 1%/);
  // Price paid and impact from the recorded AAPLc leg: USDC per whole token, against the pool's mid price.
  const aapl = fixtureLegs()[0];
  assert.equal(paidPerToken(aapl.amountIn, aapl.amountOut), aapl.amountIn * 100_000_000n / aapl.amountOut);
  assert.ok(aapl.impactBps > 0 && aapl.impactBps < 100, `impact ${aapl.impactBps}`);
  assert.equal(priceImpactBps(1n, 0n, 1n), Infinity);
  assert.equal(feePercentText(158), "0.0158%");
  assert.equal(feePercentText(3000), "0.3%");
});

test("the calls: one exact USDC approval to the router, then exactInputSingle per stock to the buyer, decoded with the router's ABI", () => {
  const legs = fixtureLegs();
  const deadline = orderDeadline("2026-12-01T15:00:00.000Z");
  assert.equal(deadline, BigInt(Date.parse("2026-12-01T15:10:00Z") / 1000));
  const calls = buyCalls(BUYER, legs, deadline);
  assert.equal(calls.length, 8);
  assert.equal(calls[0].to, USDC.address);
  const approve = decodeFunctionData({ abi: ERC20_ABI, data: calls[0].data });
  assert.equal(approve.functionName, "approve");
  assert.equal(approve.args[0].toLowerCase(), AERO_SWAP_ROUTER);
  assert.equal(approve.args[1], legs.reduce((sum, leg) => sum + leg.amountIn, 0n));
  assert.notEqual(approve.args[1], MAX);
  for (const [index, leg] of legs.entries()) {
    const call = calls[index + 1];
    assert.equal(call.to, AERO_SWAP_ROUTER);
    const decoded = decodeFunctionData({ abi: AERO_ROUTER_ABI, data: call.data });
    assert.equal(decoded.functionName, "exactInputSingle");
    const params = decoded.args[0];
    assert.equal(params.tokenIn.toLowerCase(), USDC.address);
    assert.equal(params.tokenOut.toLowerCase(), leg.token);
    assert.equal(params.tickSpacing, 10);
    assert.equal(params.recipient.toLowerCase(), BUYER);
    assert.equal(params.deadline, deadline);
    assert.equal(params.amountIn, leg.amountIn);
    assert.equal(params.amountOutMinimum, leg.minOut);
    assert.equal(params.sqrtPriceLimitX96, 0n);
  }
  // The recorded simulation used the same encoding: the router accepted it.
  assert.equal(QUOTES.quotes[0].simulation.statuses[1], "0x1");
  assert.throws(() => buyCalls("0x12", legs, deadline), /Invalid wallet/);
  assert.throws(() => buyCalls(BUYER, [{ ...legs[0], minOut: 0n }], deadline), /minimum/);
  assert.deepEqual(legFromJson(JSON.parse(JSON.stringify(legJson(legs[0])))), legs[0]);
});

test("caps: $1 to $25 an order and $50 a wallet a day", () => {
  const config = { maxOrderUsd: 25, dailyUsd: 50 };
  assert.equal(capProblem(25_000_000n, 0n, config), null);
  assert.match(capProblem(500_000n, 0n, config), /minimum order is \$1/);
  assert.match(capProblem(25_010_000n, 0n, config), /most one order can be is \$25/);
  assert.match(capProblem(20_000_000n, 40_000_000n, config), /\$10.00 more here today/);
  assert.match(capProblem(1_000_000n, 50_000_000n, config), /reached today's limit of \$50/);
});

test("gates: the session, stale reads and feeds, a pool more than 1% from its feed, the Coinbase API and the router", () => {
  const legs = fixtureLegs();
  const base = { now: OPEN, session: marketSession(OPEN), blockTime: new Date(OPEN - 5_000).toISOString(), legs, listingBlockers: [], routerChecked: true };
  assert.deepEqual(oneClickGates(base), []);
  assert.match(oneClickGates({ ...base, now: CLOSED, session: marketSession(CLOSED), blockTime: new Date(CLOSED).toISOString(), legs: legs.map(leg => ({ ...leg, feedUpdatedAt: new Date(CLOSED).toISOString() })) })[0], /session is closed/);
  assert.match(oneClickGates({ ...base, blockTime: new Date(OPEN - 3 * 60_000).toISOString() }).join(" "), /more than two minutes old/);
  assert.match(oneClickGates({ ...base, legs: [{ ...legs[0], feedUpdatedAt: new Date(OPEN - 25 * 3_600_000).toISOString() }] }).join(" "), /AAPLc NAV feed has not updated for over 24 hours/);
  assert.match(oneClickGates({ ...base, legs: [{ ...legs[0], gapBps: -101 }] }).join(" "), /AAPLc pool is 1.01% from its NAV feed/);
  assert.deepEqual(oneClickGates({ ...base, legs: [{ ...legs[0], gapBps: 100 }] }), []);
  assert.match(oneClickGates({ ...base, listingBlockers: ["Coinbase Tokenized Stocks API: AAPLc is paused"] }).join(" "), /paused/);
  assert.match(oneClickGates({ ...base, routerChecked: false }).join(" "), /router could not be checked/);
  assert.match(oneClickGates({ ...base, legs: [{ ...legs[0], amountOut: 0n, minOut: 0n }] }).join(" "), /would give nothing/);
});

function memoryDb() {
  const rows = new Map();
  return {
    rows,
    prepare(query) {
      return { bind: (...values) => ({
        run: async () => { if (/^INSERT/.test(query)) { const by = values.length === 3 ? BigInt(values[1]) : 1n; rows.set(values[0], (BigInt(rows.get(values[0]) ?? "0") + by).toString()); } return {}; },
        first: async () => (rows.has(values[0]) ? { value: rows.get(values[0]) } : null),
      }) };
    },
  };
}

const fixtureQuote = async ({ totalMicros, slippageBps, listingBlockers }) => {
  const legs = fixtureLegs(slippageBps);
  return { blockNumber: QUOTES.blockNumber, blockTime: new Date(OPEN - 5_000).toISOString(), session: marketSession(OPEN), totalMicros, slippageBps, legs, routerChecked: true, blockers: oneClickGates({ now: OPEN, session: marketSession(OPEN), blockTime: new Date(OPEN - 5_000).toISOString(), legs, listingBlockers, routerChecked: true }) };
};

test("the server quote: preview always, signing refused while disabled, caps and the attestation enforced, calls only when enabled", async () => {
  const disabled = oneClickConfig({});
  const enabled = oneClickConfig({ ONE_CLICK_BUY_ENABLED: "true" });
  const deps = (config, db = memoryDb(), listing = async () => ({ blockers: [] })) => ({ db, config, visitor: "198.51.100.9", now: new Date(OPEN), quote: fixtureQuote, listing });
  const sign = { target: { kind: "mag7" }, usd: 25, address: BUYER, attested: true, intent: "sign" };

  const preview = await oneClickQuote({ ...sign, intent: "preview", attested: false, address: undefined }, deps(disabled));
  assert.equal(preview.status, 200);
  const previewBody = await preview.json();
  assert.equal(previewBody.enabled, false);
  assert.equal(previewBody.quote.legs.length, 7);
  assert.equal(previewBody.calls, undefined);

  const refused = await oneClickQuote(sign, deps(disabled));
  assert.equal(refused.status, 403);
  const refusedBody = await refused.json();
  assert.equal(refusedBody.code, "one_click_disabled");
  assert.equal(refusedBody.calls, undefined);

  assert.equal((await (await oneClickQuote({ ...sign, attested: false }, deps(enabled))).json()).code, "attestation_required");
  assert.equal((await (await oneClickQuote({ ...sign, usd: 26 }, deps(enabled))).json()).code, "cap");
  assert.equal((await (await oneClickQuote({ ...sign, target: { kind: "index", address: BUYER, holdings: [{ symbol: "ANTc", weightBps: 10_000 }] } }, deps(enabled))).json()).code, "not_buyable");
  assert.equal((await oneClickQuote({ ...sign, target: { kind: "nope" } }, deps(enabled))).status, 400);
  // A paused token in the Coinbase API stops signing.
  const gated = await (await oneClickQuote(sign, deps(enabled, memoryDb(), async () => ({ blockers: ["Coinbase Tokenized Stocks API: TSLAc is paused"] })))).json();
  assert.equal(gated.code, "gated");

  const db = memoryDb();
  const ok = await (await oneClickQuote(sign, deps(enabled, db))).json();
  assert.equal(ok.calls.length, 8);
  assert.deepEqual(ok.calls, buyCalls(BUYER, ok.quote.legs.map(legFromJson), BigInt(ok.deadline)));
  assert.equal((await (await oneClickQuote(sign, deps(enabled, db))).json()).calls.length, 8, "$50 today");
  const third = await (await oneClickQuote({ ...sign, usd: 1 }, deps(enabled, db))).json();
  assert.equal(third.code, "cap");
  assert.match(third.error, /reached today's limit of \$50/);
  // The day's count lives on the server, per wallet and UTC day, and a refused order leaves it as it was.
  const walletKey = `oneclick:wallet:2026-12-01:${BUYER}`;
  assert.equal(db.rows.get(walletKey), "50000000");
  // Another wallet has its own day; the same wallet starts again on the next UTC day.
  const other = "0x00000000000000000000000000000000000c0c0c";
  assert.equal((await (await oneClickQuote({ ...sign, address: other }, deps(enabled, db))).json()).calls.length, 8);
  assert.equal((await (await oneClickQuote(sign, { ...deps(enabled, db), now: new Date(OPEN + 24 * 3_600_000) })).json()).calls.length, 8);
  // Two orders prepared at the same moment cannot both pass the cap: the second is taken back off the count.
  const racing = memoryDb();
  racing.rows.set(walletKey, "25000000");
  const both = await Promise.all([oneClickQuote(sign, deps(enabled, racing)), oneClickQuote(sign, deps(enabled, racing))]);
  const bodies = await Promise.all(both.map(response => response.json()));
  assert.deepEqual(bodies.map(body => body.code ?? "prepared").sort(), ["cap", "prepared"]);
  assert.equal(bodies.find(body => body.code === "cap").calls, undefined);
  assert.equal(racing.rows.get(walletKey), "50000000", "the refused order is not left on the count");
  // A browser that says nothing of what it spent is still capped: the count is the server's.
  assert.equal((await (await oneClickQuote(sign, deps(enabled, racing))).json()).code, "cap");
});

test("the server quote rate limits each visitor and the route is geoblocked and same-site", async () => {
  const db = memoryDb();
  const deps = { db, config: oneClickConfig({}), visitor: "198.51.100.9", now: new Date(OPEN), quote: fixtureQuote, listing: async () => ({ blockers: [] }), perVisitorPerMinute: 2 };
  const body = { target: { kind: "mag7" }, usd: 10, intent: "preview" };
  assert.equal((await oneClickQuote(body, deps)).status, 200);
  assert.equal((await oneClickQuote(body, deps)).status, 200);
  assert.equal((await oneClickQuote(body, deps)).status, 429);
  assert.equal(isTransactingRequest("POST", "/api/one-click/quote"), true);
  const ORIGIN = "https://grabit.example";
  const request = (headers) => new Request(`${ORIGIN}/api/one-click/quote`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  assert.equal((await quoteRoute(request({ "x-grabit-country": "US" }))).status, 451);
  assert.equal((await quoteRoute(request({ "x-grabit-country": "DE", origin: "https://evil.example" }))).status, 403);
  assert.deepEqual(parseTarget({ kind: "mag7" }), { kind: "mag7" });
  assert.equal(parseTarget({ kind: "index", address: BUYER, holdings: Array(11).fill({ symbol: "AAPLc", weightBps: 1 }) }), null);
});

test("sending: refused while disabled before the wallet is asked; one batch with the Builder Code where the wallet batches; the calls must match the quote", async () => {
  const legs = fixtureLegs();
  const deadline = orderDeadline(new Date(OPEN).toISOString());
  const calls = buyCalls(BUYER, legs, deadline);
  const requests = [];
  const hash = `0x${"ef".repeat(32)}`;
  const provider = { request: async ({ method, params }) => { requests.push({ method, params }); if (method === "wallet_sendCalls") return { id: "0xb" }; if (method === "wallet_getCallsStatus") return { status: 200, receipts: [{ transactionHash: hash, status: "0x1" }] }; throw new Error(method); } };
  const simulated = [];
  const rpc = async (method, params) => { simulated.push(params[0].blockStateCalls[0].calls.length); return [{ calls: params[0].blockStateCalls[0].calls.map(() => ({ status: "0x1", returnData: "0x" })) }]; };
  const suffix = encodeBuilderCodes(["bc_test1234"]);
  const totalMicros = approvalMicros(legs);
  const base = { provider, from: BUYER, mayTransact: () => "ready", totalMicros, legs, deadline, serverCalls: calls, capabilities: { atomic: "supported", paymasterService: false, dataSuffix: true }, dataSuffix: suffix, sdkAttribution: false, rpc, sendOne: async () => assert.fail("no single send"), waitReceipt: async () => ({ status: "success", block: 1 }) };

  await assert.rejects(sendBasketOrder({ ...base, enabled: false }), /One-click buying is not enabled/);
  assert.equal(requests.length, 0, "the wallet was never asked");
  assert.equal(simulated.length, 0, "nothing was even simulated");

  // The batch does not pass through sendFromWalletOnBase, so it applies the same geoblock and attestation refusal itself.
  await assert.rejects(sendBasketOrder({ ...base, enabled: true, mayTransact: () => "blocked" }), { message: GEOBLOCK_MESSAGE });
  await assert.rejects(sendBasketOrder({ ...base, enabled: true, mayTransact: () => "attest" }), /Confirm that you are not a U\.S\. person/);
  await assert.rejects(sendBasketOrder({ ...base, enabled: true, mayTransact: () => "checking" }), /Confirm that you are not a U\.S\. person/);
  assert.equal(requests.length, 0, "a blocked or unattested visitor's wallet was never asked");
  assert.equal(simulated.length, 0);

  await assert.rejects(sendBasketOrder({ ...base, enabled: true, serverCalls: calls.slice(1) }), /does not match/);
  assert.equal(requests.length, 0);
  // The approval must be for exactly the total the visitor reviewed, to the base unit.
  await assert.rejects(sendBasketOrder({ ...base, enabled: true, totalMicros: totalMicros + 1n }), /not for the amount you reviewed/);
  await assert.rejects(sendBasketOrder({ ...base, enabled: true, totalMicros: totalMicros - 1n }), /not for the amount you reviewed/);
  assert.equal(requests.length, 0);
  assert.equal(simulated.length, 0);
  const [approve] = calls;
  assert.equal(approve.to, USDC.address);
  const approval = decodeFunctionData({ abi: ERC20_ABI, data: approve.data }).args;
  assert.equal(approval[0].toLowerCase(), AERO_SWAP_ROUTER);
  assert.equal(approval[1], totalMicros, "the approval is the reviewed total, not unlimited");

  const sent = await sendBasketOrder({ ...base, enabled: true });
  assert.deepEqual(sent, { transactionHashes: [hash], batched: true });
  assert.deepEqual(simulated, [8]);
  const params = requests[0].params[0];
  assert.equal(params.chainId, "0x2105");
  assert.equal(params.atomicRequired, true);
  assert.equal(params.calls.length, 8);
  assert.deepEqual(params.capabilities, { dataSuffix: { value: suffix, optional: true } });

  // Without batching: approve, then each swap, each simulated again before it is asked.
  const single = [];
  simulated.length = 0;
  const sequential = await sendBasketOrder({ ...base, enabled: true, capabilities: { atomic: null, paymasterService: false, dataSuffix: null }, sendOne: async call => { single.push(call); return `0x${single.length.toString(16).padStart(64, "0")}`; } });
  assert.equal(sequential.batched, false);
  assert.deepEqual(single, calls);
  assert.deepEqual(simulated, [8, 7, 6, 5, 4, 3, 2, 1]);
});

test("the on-chain pause gate: a leg paused in Coinbase's OracleRegistry, or a registry that cannot be read, blocks the order", async () => {
  const legs = fixtureLegs();
  const word = flag => `0x${(10n ** 18n).toString(16).padStart(64, "0")}${flag.toString(16).padStart(64, "0")}`;
  const registry = (paused, failing = false) => async (url, init) => {
    const body = JSON.parse(init.body);
    const calls = Array.isArray(body) ? body : [body];
    for (const call of calls) {
      assert.equal(call.method, "eth_call");
      assert.equal(call.params[0].to, ORACLE_REGISTRY);
      assert.ok(call.params[0].data.startsWith(GET_ORACLE_PARAMS));
      assert.equal(call.params[1], `0x${QUOTES.blockNumber.toString(16)}`, "read at the quote's block");
    }
    if (failing) return new Response("unavailable", { status: 503 });
    const answers = calls.map(call => {
      const token = `0x${call.params[0].data.slice(-40)}`;
      const leg = legs.find(entry => entry.token.toLowerCase() === token);
      return { jsonrpc: "2.0", id: call.id, result: word(paused.includes(leg.symbol) ? 1n : 0n) };
    });
    return new Response(JSON.stringify(Array.isArray(body) ? answers : answers[0]), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  assert.deepEqual(await legsRegistryGate(QUOTES.blockNumber, legs, registry([])), []);
  const paused = legs[0].symbol;
  const blockers = await legsRegistryGate(QUOTES.blockNumber, legs, registry([paused]));
  assert.equal(blockers.length, 1);
  assert.match(blockers[0], new RegExp(`${paused} is paused in Coinbase's oracle registry`));
  assert.match((await legsRegistryGate(QUOTES.blockNumber, legs, registry([], true))).join(" "), /could not be read/);
  // The gates list it with the others, so neither the preview nor the server prepares the order.
  const base = { now: OPEN, session: marketSession(OPEN), blockTime: new Date(OPEN - 5_000).toISOString(), legs, listingBlockers: [], routerChecked: true };
  assert.deepEqual(oneClickGates(base), []);
  assert.deepEqual(oneClickGates({ ...base, registryBlockers: blockers }), blockers);
  // readBasketQuote reads it at the pools' block and passes it to the gates.
  const source = readFileSync(new URL("../lib/oneclick/quote.ts", import.meta.url), "utf8");
  assert.match(source, /legsRegistryGate\(pools\.blockNumber, input\.legs, fetcher\)/);
  assert.match(source, /registryBlockers, routerChecked/);
});
