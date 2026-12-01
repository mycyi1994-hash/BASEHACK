import "./fixtures/deployment.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import {
  FUND_DEPLOYMENT, FUND_EVENTS, FUND_SELECTORS, POOL_EVENTS, POOL_SELECTORS, STATE_WALLET_SHARES, describePremium, dollarsFor, fundCalls, fundErrorMessage, fundFill, fundRpc, parseStoredWalletTotals, poolAmountOut, poolCalls, poolFill, pricePerShare, readChainTime, readFundAccount, readFundTotals, readPoolMarket, routeOrder, sharesFor, simulateFundCall, waitForFundReceipt, withSlippage,
} from "../lib/stocks/fund.ts";
import { runStocksCycle, STATE_CONFIRMED } from "../lib/stocks/cycle.ts";
import { baseMarket } from "./fixtures/base-market.mjs";
import { env } from "cloudflare:workers";
import { ACTIVITY_KEEP, fundFlows, serializeActivityIndex } from "../lib/stocks/activity.ts";
import { STATE_MARKET_ACTIVITY } from "../lib/stocks/activity-index.ts";
import { GET as fundGET } from "../app/api/fund/route.ts";

const word = (value) => BigInt(value).toString(16).padStart(64, "0");
const hex = (value) => `0x${BigInt(value).toString(16)}`;
const ALICE = "0x00000000000000000000000000000000000a11ce";

/** A JSON-RPC endpoint for Base Sepolia answering from `state`; `lagging` blocks answer "header not found" once. */
function chain(state) {
  const calls = [];
  const lagging = new Set(state.lagging ?? []);
  const fetcher = async (url, init) => {
    assert.equal(url, FUND_DEPLOYMENT.rpcUrl);
    const body = JSON.parse(init.body);
    calls.push(body);
    const answer = (result) => Response.json({ jsonrpc: "2.0", id: body.id, result });
    const fail = (message, data) => Response.json({ jsonrpc: "2.0", id: body.id, error: { code: 3, message, data } });
    const [first, block] = body.params ?? [];
    if (typeof block === "string" && lagging.has(block)) { lagging.delete(block); return fail("header not found"); }
    switch (body.method) {
      case "eth_chainId": return answer(hex(state.chainId ?? 84532));
      case "eth_blockNumber": return answer(hex(state.block));
      case "eth_getBalance": return answer(hex(state.gas ?? 10n ** 15n));
      case "eth_getTransactionReceipt": return answer(state.receipts?.shift() ?? null);
      case "eth_getBlockByNumber": return answer({ number: hex(state.block), timestamp: hex(state.time ?? 0) });
      case "eth_call": {
        const selector = first.data.slice(0, 10);
        if (state.revert?.[selector]) return fail("execution reverted", state.revert[selector]);
        if (first.to === FUND_DEPLOYMENT.pool && selector === POOL_SELECTORS.getReserves) return answer(`0x${word(state.poolShares ?? 0)}${word(state.poolDollars ?? 0)}`);
        // allowance(owner, spender): the spender is the second word.
        const toPool = selector === FUND_SELECTORS.allowance && first.data.slice(-40) === FUND_DEPLOYMENT.pool.slice(2);
        if (first.to === FUND_DEPLOYMENT.dollar) return answer(`0x${word({ [FUND_SELECTORS.balanceOf]: state.dollars, [FUND_SELECTORS.allowance]: toPool ? state.poolAllowance : state.allowance, [FUND_SELECTORS.nextClaimAt]: state.nextClaimAt }[selector] ?? 0)}`);
        if (selector === FUND_SELECTORS.currentNav) return answer(`0x${word(state.nav)}${word(state.navAt)}`);
        return answer(`0x${word({ [FUND_SELECTORS.balanceOf]: state.shares, [FUND_SELECTORS.totalSupply]: state.supply, [FUND_SELECTORS.investorCount]: state.investors, [FUND_SELECTORS.allowance]: state.shareAllowance }[selector] ?? 0)}`);
      }
      default: throw new Error(`unexpected ${body.method}`);
    }
  };
  return { rpc: fundRpc({ fetcher }), fetcher, calls };
}

test("orders are encoded for the pinned contracts and priced with the contract's own rounding", () => {
  assert.deepEqual(fundCalls.claim(), { to: FUND_DEPLOYMENT.dollar, data: FUND_SELECTORS.claim });
  assert.equal(fundCalls.approve(1_000_000_000n).data, `${FUND_SELECTORS.approve}${FUND_DEPLOYMENT.fund.slice(2).padStart(64, "0")}${word(1_000_000_000n)}`);
  assert.deepEqual(fundCalls.invest(10_000_000n, 3_333_333n), { to: FUND_DEPLOYMENT.fund, data: `${FUND_SELECTORS.invest}${word(10_000_000n)}${word(3_333_333n)}` });
  assert.equal(fundCalls.redeem(5n, 0n).data, `${FUND_SELECTORS.redeem}${word(5n)}${word(0n)}`);
  assert.throws(() => fundCalls.invest(-1n, 0n), /out of range/);
  // The same example as the contract tests: $10 at a $3 NAV, and back.
  assert.equal(sharesFor(10_000_000n, 3_000_000n), 3_333_333n);
  assert.equal(dollarsFor(3_333_333n, 3_000_000n), 9_999_999n);
  assert.equal(sharesFor(1_000_000_000n, 99_449_929n), 10_055_311n);
  assert.equal(withSlippage(10_000n), 9_900n);
  assert.equal(sharesFor(1n, 0n), 0n);
});

test("a wallet is read at one block, never below the newest block the page has seen", async () => {
  const { rpc, calls } = chain({
    block: 100, dollars: 9_000_000_000n, allowance: 0n, poolAllowance: 7n, shareAllowance: 9n, nextClaimAt: 1_790_000_000n, shares: 10_055_311n,
    nav: 99_449_929n, navAt: 1_790_300_000n, poolShares: 50_000_000n, poolDollars: 4_986_500_000n, lagging: [hex(120)],
  });
  const account = await readFundAccount(ALICE, { rpc, minBlock: 120 });
  assert.equal(account.block, 120, "the receipt's block, although the node reported 100");
  assert.equal(account.dollarsMicros, 9_000_000_000n);
  assert.equal(account.sharesMicros, 10_055_311n);
  assert.equal(account.allowanceMicros, 0n);
  assert.equal(account.poolDollarAllowanceMicros, 7n);
  assert.equal(account.poolShareAllowanceMicros, 9n);
  assert.deepEqual(account.pool, { sharesMicros: 50_000_000n, dollarsMicros: 4_986_500_000n });
  assert.equal(account.nextClaimAt, 1_790_000_000);
  assert.deepEqual(account.nav, { navMicros: 99_449_929n, effectiveAt: new Date(1_790_300_000 * 1000).toISOString() });
  const reads = calls.filter((call) => call.method === "eth_call" || call.method === "eth_getBalance");
  assert.ok(reads.every((call) => call.params[1] === hex(120)), "every read is pinned to one block");
  assert.ok(reads.length > 6, "a lagging node's answer was retried");
});

test("a stale or missing NAV is a reason to show, not a failure", async () => {
  const { rpc } = chain({ block: 5, nav: 0n, navAt: 0n, revert: { [FUND_SELECTORS.currentNav]: "0x220d4d06" + word(1_790_000_000n) } });
  const account = await readFundAccount(ALICE, { rpc });
  assert.equal(account.nav.navMicros, null);
  assert.match(account.nav.reason, /over an hour old/);
  await assert.rejects(readFundAccount(ALICE, { rpc: chain({ block: 5, chainId: 196 }).rpc }), /does not match Base Sepolia/);
});

test("fund totals come from the contract; a dry run surfaces the revert reason", async () => {
  const { rpc } = chain({ block: 7, supply: 2_005_480n, investors: 1n, revert: { [FUND_SELECTORS.invest]: "0x8199f5f3" } });
  assert.deepEqual(await readFundTotals({ rpc }), { block: 7, sharesMicros: 2_005_480n, investors: 1 });
  await assert.rejects(simulateFundCall(ALICE, fundCalls.invest(10_000_000n, 1n), { rpc }), (error) => fundErrorMessage(error).includes("price changed"));
});

test("the pool's market price is read at one block and set against the NAV", async () => {
  const { rpc } = chain({ block: 9, poolShares: 50_000_000n, poolDollars: 4_986_500_000n, nav: 100_000_000n, navAt: 1_790_000_000n });
  const market = await readPoolMarket({ rpc });
  assert.deepEqual(market, { block: 9, sharesMicros: 50_000_000n, dollarsMicros: 4_986_500_000n, priceMicros: 99_730_000n, navMicros: 100_000_000n, premiumPpm: -2_700n });
  assert.equal(describePremium(market.premiumPpm), "0.27% below NAV");
  assert.equal(describePremium(1_500n), "0.15% above NAV");
  assert.equal(describePremium(-49n), "at the NAV");
  // Under a basis point the gap reads as none, not as "0.00% above NAV".
  assert.equal(describePremium(99n), "at the NAV");
  assert.equal(describePremium(-100n), "0.01% below NAV");
  // Without a usable NAV the price still shows, with no gap.
  const stale = await readPoolMarket({ rpc: chain({ block: 9, poolShares: 50_000_000n, poolDollars: 4_986_500_000n, revert: { [FUND_SELECTORS.currentNav]: "0x220d4d06" + word(1_790_000_000n) } }).rpc });
  assert.equal(stale.priceMicros, 99_730_000n);
  assert.equal(stale.premiumPpm, null);
});

test("the pool is quoted with its own arithmetic, and an order goes where it gets more", () => {
  const pool = { sharesMicros: 50_000_000n, dollarsMicros: 4_986_500_000n }; // $99.73 a share, 0.27% under a $100 NAV
  // (x × 9,970 × reserveOut) / (reserveIn × 10,000 + x × 9,970), rounded down.
  assert.equal(poolAmountOut(100_000_000n, pool.dollarsMicros, pool.sharesMicros), 980_103n);
  assert.equal(poolAmountOut(0n, 1n, 1n), 0n);
  assert.equal(poolAmountOut(5n, 0n, 1n), 0n);
  const nav = 100_000_000n;
  // Buying $100: the fund gives 1.000000 MAG7, the $5,000 pool 0.980103 after its fee and the order's 2% price impact.
  assert.deepEqual(routeOrder("buy", 100_000_000n, nav, pool), { fund: 1_000_000n, pool: 980_103n, best: "fund" });
  // 6% below the NAV, the pool is the better buy and the fund the better place to sell.
  const cheap = { sharesMicros: 50_000_000n, dollarsMicros: 4_700_000_000n };
  assert.deepEqual(routeOrder("buy", 100_000_000n, nav, cheap), { fund: 1_000_000n, pool: 1_038_606n, best: "pool" });
  assert.deepEqual(routeOrder("sell", 1_000_000n, nav, cheap), { fund: 100_000_000n, pool: 91_885_797n, best: "fund" });
  // The fund takes no buy under $10 and nothing without a NAV; the pool still trades.
  assert.deepEqual(routeOrder("buy", 5_000_000n, nav, pool), { fund: null, pool: 49_935n, best: "pool" });
  assert.equal(routeOrder("sell", 1_000_000n, null, pool).best, "pool");
  assert.deepEqual(routeOrder("sell", 1_000_000n, null, { sharesMicros: 0n, dollarsMicros: 0n }), { fund: null, pool: null, best: null });
  // An exact tie goes to the fund.
  assert.deepEqual(routeOrder("buy", 100_000_000n, nav, { sharesMicros: 2_000_000n, dollarsMicros: 99_700_000n }), { fund: 1_000_000n, pool: 1_000_000n, best: "fund" });
  assert.equal(pricePerShare(100_000_000n, 980_103n), 102_030_092n);
  assert.equal(pricePerShare(1n, 0n), 0n);
});

test("pool orders are encoded for the pinned pool, token and dollar", () => {
  assert.deepEqual(poolCalls.buy(100_000_000n, 987_613n, 1_790_000_600), { to: FUND_DEPLOYMENT.pool, data: `${POOL_SELECTORS.buy}${word(100_000_000n)}${word(987_613n)}${word(1_790_000_600n)}` });
  assert.deepEqual(poolCalls.sell(1_000_000n, 98_000_000n, 1_790_000_600), { to: FUND_DEPLOYMENT.pool, data: `${POOL_SELECTORS.sell}${word(1_000_000n)}${word(98_000_000n)}${word(1_790_000_600n)}` });
  assert.deepEqual(poolCalls.approveDollars(5n), { to: FUND_DEPLOYMENT.dollar, data: `${FUND_SELECTORS.approve}${FUND_DEPLOYMENT.pool.slice(2).padStart(64, "0")}${word(5n)}` });
  assert.deepEqual(poolCalls.approveShares(5n), { to: FUND_DEPLOYMENT.fund, data: `${FUND_SELECTORS.approve}${FUND_DEPLOYMENT.pool.slice(2).padStart(64, "0")}${word(5n)}` });
});

test("a pool trade is read back from the pool's event", () => {
  const trader = `0x${ALICE.slice(2).padStart(64, "0")}`;
  const bought = { hash: "0x", block: 1, status: "success", logs: [
    { address: FUND_DEPLOYMENT.dollar, topics: ["0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"], data: "0x" },
    { address: FUND_DEPLOYMENT.pool.toUpperCase().replace("0X", "0x"), topics: [POOL_EVENTS.bought, trader], data: `0x${word(100_000_000n)}${word(980_103n)}` },
  ] };
  assert.deepEqual(poolFill(bought), { side: "buy", trader: ALICE, dollarsMicros: 100_000_000n, sharesMicros: 980_103n });
  const sold = { ...bought, logs: [{ address: FUND_DEPLOYMENT.pool, topics: [POOL_EVENTS.sold, trader], data: `0x${word(1_000_000n)}${word(99_430_000n)}` }] };
  assert.deepEqual(poolFill(sold), { side: "sell", trader: ALICE, dollarsMicros: 99_430_000n, sharesMicros: 1_000_000n });
  // Another contract's event with the same topic is not a fill.
  assert.equal(poolFill({ ...bought, logs: [{ ...bought.logs[1], address: FUND_DEPLOYMENT.fund }] }), null);
  assert.equal(fundFill(bought), null);
});

test("a pool order's deadline counts from the chain's clock", async () => {
  assert.equal(await readChainTime({ rpc: chain({ block: 3, time: 1_790_000_123 }).rpc }), 1_790_000_123);
});

test("pool errors read as a customer would need them", () => {
  assert.match(fundErrorMessage({ data: "0x203d82d8" }), /expired/);
  assert.match(fundErrorMessage({ data: "0xbb55fd27" }), /no liquidity/);
  assert.match(fundErrorMessage({ data: "0x8199f5f3" }), /price changed/);
});

test("a mined order is read back from the fund's event", async () => {
  const { rpc } = chain({ block: 1, receipts: [null, {
    blockNumber: "0x2a", status: "0x1",
    logs: [
      { address: FUND_DEPLOYMENT.dollar, topics: ["0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"], data: "0x" },
      { address: FUND_DEPLOYMENT.fund.toUpperCase().replace("0X", "0x"), topics: [FUND_EVENTS.invested, `0x${ALICE.slice(2).padStart(64, "0")}`], data: `0x${word(100_000_000n)}${word(1_002_740n)}${word(99_726_660n)}${word(1_790_302_866n)}` },
    ],
  }] });
  const receipt = await waitForFundReceipt(`0x${"ab".repeat(32)}`, { rpc, intervalMs: 1 });
  assert.equal(receipt.block, 42);
  assert.deepEqual(fundFill(receipt), { side: "invest", investor: ALICE, dollarsMicros: 100_000_000n, sharesMicros: 1_002_740n, navMicros: 99_726_660n, navEffectiveAt: new Date(1_790_302_866 * 1000).toISOString() });
  const redeemed = { ...receipt, logs: [{ address: FUND_DEPLOYMENT.fund, topics: [FUND_EVENTS.redeemed, `0x${ALICE.slice(2).padStart(64, "0")}`], data: `0x${word(1_002_740n)}${word(99_999_822n)}${word(99_726_660n)}${word(1_790_302_866n)}` }] };
  assert.equal(fundFill(redeemed).dollarsMicros, 99_999_822n);
  assert.equal(fundFill({ ...receipt, logs: [] }), null);
  await assert.rejects(waitForFundReceipt("0x1234"), /invalid transaction hash/);
});

test("wallet and RPC errors read as a customer would need them", () => {
  assert.equal(fundErrorMessage({ code: 4001, message: "User rejected the request." }), "You cancelled the request in your wallet.");
  assert.match(fundErrorMessage({ code: -32000, message: "insufficient funds for gas * price + value" }), /test ETH/);
  // MetaMask nests the revert under data; some other wallets under data.originalError.
  assert.match(fundErrorMessage({ code: -32603, message: "Internal JSON-RPC error.", data: { code: 3, message: "execution reverted", data: "0x860b82a9" } }), /minimum order is \$10/);
  assert.match(fundErrorMessage({ code: -32603, message: "failed", data: { originalError: { data: "0x854f3dd0" + word(1n) } } }), /last 24 hours/);
  assert.equal(fundErrorMessage({ message: "execution reverted" }), "The contract rejected this order.");
  assert.match(fundErrorMessage(new Error("x".repeat(400))), /could not be completed/);
});

test("a stored read of the wallets' totals is validated", () => {
  assert.equal(parseStoredWalletTotals('{"sharesMicros":"5","investors":1,"block":3,"readAt":"2026-09-25T00:00:00.000Z"}').sharesMicros, "5");
  assert.equal(parseStoredWalletTotals('{"sharesMicros":"-5","investors":1,"block":3,"readAt":"x"}'), null);
  assert.equal(parseStoredWalletTotals("not json"), null);
});

test("each NAV record carries the shares in wallets, and the last wallet read when the chain is down", async (t) => {
  const rows = new Map();
  const repo = { async getState(key) { return rows.has(key) ? { value: rows.get(key) } : null; }, async setState(key, value) { rows.set(key, value); }, async saveSettlement() {}, async deleteStatesWithPrefix() {} };
  // Monday 30 Nov 2026, in the US session; each cycle reads a block stamped at its own time.
  const at = "2026-11-30T15:00:00.000Z";
  let quoteTime = at;
  const prices = baseMarket({ blockTime: () => quoteTime, updatedAt: "2026-11-30T14:30:00.000Z" }).fetcher;
  let rpcUp = true;
  const { fetcher } = chain({ block: 50, supply: 2_005_480n, investors: 1n });
  t.mock.method(globalThis, "fetch", async (url, init) => url === FUND_DEPLOYMENT.rpcUrl ? (rpcUp ? fetcher(url, init) : Promise.reject(new TypeError("fetch failed"))) : prices(url, init));
  const sent = [];
  const settlement = { async settle(request) { sent.push(request); return { status: "confirmed", txHash: `0x${String(sent.length).padStart(64, "0")}`, error: null }; } };

  await runStocksCycle({}, repo, settlement, at);
  assert.equal(sent.at(-1).sharesOutstandingMicros, "2005480", "the shares the fund contract has issued");
  assert.equal(JSON.parse(rows.get(STATE_WALLET_SHARES)).sharesMicros, "2005480");

  rpcUp = false;
  quoteTime = new Date(Date.parse(at) + 300_000).toISOString();
  const result = await runStocksCycle({}, repo, settlement, quoteTime);
  assert.equal(sent.at(-1).sharesOutstandingMicros, "2005480", "the last value read stands in");
  assert.ok(result.warnings.some((warning) => /wallet shares could not be read on Base Sepolia \(.+\); this record uses the value read at 2026-11-30T15:00:00.000Z/.test(warning)));
});

test("a record taken before any share count could be read carries no count, says so, and never a zero", async (t) => {
  const rows = new Map();
  const repo = { async getState(key) { return rows.has(key) ? { value: rows.get(key) } : null; }, async setState(key, value) { rows.set(key, value); }, async saveSettlement() {}, async deleteStatesWithPrefix() {} };
  const at = "2026-11-30T15:00:00.000Z";
  let quoteTime = at;
  const prices = baseMarket({ blockTime: () => quoteTime, updatedAt: "2026-11-30T14:30:00.000Z" }).fetcher;
  t.mock.method(globalThis, "fetch", async (url, init) => prices(url, init));
  const sent = [];
  const settlement = { async settle(request) { sent.push(request); return { status: "confirmed", txHash: `0x${String(sent.length).padStart(64, "0")}`, error: null }; } };

  // The first cycle after a deployment: the fund cannot be read, and nothing was read before.
  let reads = 0;
  const failing = async () => { reads += 1; throw new Error("fetch failed at https://rpc.example/v1/secret-key"); };
  const first = await runStocksCycle({}, repo, settlement, at, { fetcher: prices, walletShares: failing });
  assert.equal(first.navsPublished, 1, "the NAV is still recorded");
  assert.equal(reads, 2, "the read is tried twice before the record goes without a count");
  assert.equal("sharesOutstandingMicros" in sent.at(-1), false, "the request names no share count");
  const warning = first.warnings.find((line) => /wallet shares/.test(line));
  assert.match(warning, /could not be read on Base Sepolia \(fetch failed at \[url\]\) and none was read before: this record's share count is unavailable\. The registry stores 0 for it, which is not a count\./);
  assert.doesNotMatch(warning, /https?:|secret-key/);
  const stored = JSON.parse(rows.get(STATE_CONFIRMED));
  assert.equal(stored.sharesUnavailable, true);
  assert.equal("sharesOutstandingMicros" in stored, false, "no zero stands in for a count");

  // A read that fails once and then answers is a count, with no warning.
  quoteTime = new Date(Date.parse(at) + 300_000).toISOString();
  let flaky = 0;
  const second = await runStocksCycle({}, repo, settlement, quoteTime, { fetcher: prices, walletShares: async () => { flaky += 1; if (flaky === 1) throw new Error("timeout"); return { sharesMicros: 2_005_480n, investors: 3, block: 51 }; } });
  assert.equal(sent.at(-1).sharesOutstandingMicros, "2005480");
  assert.ok(!second.warnings.some((line) => /wallet shares/.test(line)));
  assert.equal(JSON.parse(rows.get(STATE_CONFIRMED)).sharesUnavailable, undefined);

  // A fund that really has issued nothing is a count of zero, not an unavailable one.
  quoteTime = new Date(Date.parse(at) + 600_000).toISOString();
  await runStocksCycle({}, repo, settlement, quoteTime, { fetcher: prices, walletShares: async () => ({ sharesMicros: 0n, investors: 0, block: 52 }) });
  const zero = JSON.parse(rows.get(STATE_CONFIRMED));
  assert.deepEqual([zero.sharesOutstandingMicros, zero.sharesUnavailable], ["0", undefined]);
});

test("the fund totals come from Base Sepolia only: shares in wallets, the wallets holding them, the last day's orders at the fund", async (t) => {
  const now = Date.now();
  const at = (hoursAgo) => new Date(now - hoursAgo * 3_600_000).toISOString();
  const row = (kind, block, hoursAgo, dollarsMicros) => ({ kind, hash: `0x${String(block).padStart(64, "0")}`, block, logIndex: 0, at: at(hoursAgo), account: ALICE, dollarsMicros, sharesMicros: 1_000_000n, navMicros: 100_000_000n, dollarsOutMicros: null, boughtInPool: null, borrower: null });
  // Newest first, as the index keeps them: two orders and a pool trade today, an order two days ago.
  const rows = [row("redeem", 9, 1, 250_000_000n), row("buy", 8, 2, 70_000_000n), row("invest", 7, 3, 1_000_000_000n), row("invest", 1, 50, 5_000_000_000n)];
  const index = { fromBlock: 1, toBlock: 9, keep: ACTIVITY_KEEP, rows };
  const flows = fundFlows(index, now);
  assert.deepEqual({ ...flows, since: undefined }, { investedMicros: 1_000_000_000n, redeemedMicros: 250_000_000n, orders: 2, complete: true, since: undefined });

  const state = new Map([[STATE_MARKET_ACTIVITY, serializeActivityIndex(index)]]);
  env.DB = { prepare(query) { assert.match(query, /^SELECT/, "reads only"); return { bind(key) { return { async first() { return state.has(key) ? { value: state.get(key), updated_at: "" } : null; } }; } }; } };
  try {
    const { fetcher } = chain({ block: 50, supply: 2_005_480n, investors: 3n });
    t.mock.method(globalThis, "fetch", fetcher);
    const body = await (await fundGET()).json();
    assert.deepEqual({ ...body, last24h: { ...body.last24h, since: undefined } }, {
      sharesOutstandingMicros: "2005480", investors: 3, block: 50,
      last24h: { investedMicros: "1000000000", redeemedMicros: "250000000", orders: 2, complete: true, since: undefined },
    });
  } finally { delete env.DB; }
});
