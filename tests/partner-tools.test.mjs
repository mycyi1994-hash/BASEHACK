import { RANGE_POOL_DEPLOYMENT, TEST_DEPLOYMENT, V4_POOL_DEPLOYMENT } from "./fixtures/deployment.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { FaucetError, dripGas } from "../lib/faucet.ts";
import { FAUCET_TERMS, formatTestEth } from "../lib/faucet-terms.ts";
import { visitorOf } from "../lib/engine/api-helpers.ts";
import { EMPTY_USAGE, addUsage, summarizeUsage, updateUsage } from "../lib/stocks/usage.ts";
import { TEAM_TEST_WALLETS, teamWallets } from "../lib/stocks/team-wallets.ts";
import { PERMISSION_SELECTORS, controlSpecs, knownAddresses, readControls } from "../lib/stocks/permissions.ts";
import { FUND_DEPLOYMENT } from "../lib/stocks/fund.ts";
import { setTestDeployment, UNDEPLOYED_DEPLOYMENT } from "../lib/deployment.ts";
import { GET as openApi, OPENAPI } from "../app/api/v1/openapi.json/route.ts";

const schema = readFileSync(new URL("../drizzle/0000_giant_speedball.sql", import.meta.url), "utf8");

/** A D1 stand-in whose batch is one transaction. */
function database() {
  const sql = new DatabaseSync(":memory:");
  sql.exec(schema);
  return {
    sql,
    prepare(query) {
      const prepared = sql.prepare(query);
      let args = [];
      return {
        bind(...values) { args = values; return this; },
        async first() { return prepared.get(...args) ?? null; },
        async run() { return { success: true, meta: { changes: prepared.run(...args).changes } }; },
        runNow() { return { success: true, meta: { changes: prepared.run(...args).changes } }; },
      };
    },
    async batch(statements) {
      sql.exec("BEGIN");
      try { const results = statements.map((statement) => statement.runNow()); sql.exec("COMMIT"); return results; } catch (error) { sql.exec("ROLLBACK"); throw error; }
    },
  };
}

const wallet = (n) => `0x${n.toString(16).padStart(40, "0")}`;
const balanceRpc = (wei) => async (method) => { assert.equal(method, "eth_getBalance"); return `0x${wei.toString(16)}`; };
const now = new Date("2026-10-03T12:00:00Z");

test("the faucet sends a first-time wallet test ETH once, only while it holds almost none", async () => {
  const db = database();
  const sent = [];
  const send = async (to, wei) => { sent.push([to, wei]); return `0x${"ab".repeat(32)}`; };
  const drip = (address, options = {}) => dripGas({ db, address, visitor: "1.2.3.4", now, send, rpc: balanceRpc(0n), ...options });

  await assert.rejects(drip("not an address"), (error) => error instanceof FaucetError && error.status === 400);
  await assert.rejects(drip(wallet(1), { rpc: balanceRpc(FAUCET_TERMS.lowWei) }), (error) => error.code === "has_gas" && error.status === 409);
  assert.deepEqual(await drip(wallet(1).toUpperCase().replace("0X", "0x")), { hash: `0x${"ab".repeat(32)}`, wei: FAUCET_TERMS.dripWei.toString() });
  assert.deepEqual(sent, [[wallet(1), FAUCET_TERMS.dripWei]]);
  await assert.rejects(drip(wallet(1)), (error) => error.code === "wallet_done");
  assert.equal(db.sql.prepare("SELECT value FROM engine_state WHERE key = ?").get(`faucet:wallet:${wallet(1)}`).value, `0x${"ab".repeat(32)}`);
  assert.equal(sent.length, 1);
  assert.equal(formatTestEth(FAUCET_TERMS.dripWei), "0.0005 test ETH");
});

test("a failed send leaves the wallet free to ask again, and each visitor and the site have a daily allowance", async () => {
  const db = database();
  let fail = true;
  const send = async () => { if (fail) throw new Error("nonce too low"); return "0x01"; };
  const drip = (address, visitor = "5.6.7.8") => dripGas({ db, address, visitor, now, send, rpc: balanceRpc(0n) });
  await assert.rejects(drip(wallet(2)), (error) => error.code === "send_failed" && error.status === 503);
  fail = false;
  assert.equal((await drip(wallet(2))).hash, "0x01");
  // The failed attempt counts toward the visitor's allowance too.
  for (let n = 3; n <= FAUCET_TERMS.perVisitorPerDay; n++) await drip(wallet(n));
  await assert.rejects(drip(wallet(100)), (error) => error.code === "limit" && /several wallets/.test(error.message));
  // The refused wallet was not marked as served.
  assert.equal(db.sql.prepare("SELECT COUNT(*) AS n FROM engine_state WHERE key = ?").get(`faucet:wallet:${wallet(100)}`).n, 0);
  // Past their allowance, a visitor is refused as often as they ask, without spending the site's.
  const site = () => db.sql.prepare("SELECT value FROM engine_state WHERE key = ?").get(`faucet:site:${now.toISOString().slice(0, 10)}`).value;
  const before = site();
  for (let n = 101; n < 120; n++) await assert.rejects(drip(wallet(n)), (error) => error.code === "limit" && /several wallets/.test(error.message));
  assert.equal(site(), before);
  for (let n = 0; n < FAUCET_TERMS.perSitePerDay; n++) await drip(wallet(1_000 + n), `10.0.0.${n}`).catch(() => undefined);
  await assert.rejects(drip(wallet(5_000), "9.9.9.9"), (error) => error.code === "limit" && /run out/.test(error.message));
});

test("a daily allowance counts an IPv4 address, or the /64 network of an IPv6 one", () => {
  const visitor = (ip) => visitorOf(new Request("https://demo.test/", { headers: { "cf-connecting-ip": ip } }));
  assert.equal(visitor("203.0.113.7"), "203.0.113.7");
  assert.equal(visitor("2001:db8:abcd:12:1:2:3:4"), "2001:db8:abcd:12::/64");
  assert.equal(visitor("2001:DB8:ABCD:0012::ffff"), "2001:db8:abcd:12::/64", "any address in the /64, however written");
  assert.equal(visitor("2001:db8::1"), "2001:db8:0:0::/64");
  assert.equal(visitor("::ffff:198.51.100.2"), "198.51.100.2", "an IPv4 address written as IPv6");
  assert.equal(visitorOf(new Request("https://demo.test/", { headers: { "x-forwarded-for": "198.51.100.9, 10.0.0.1" } })), "198.51.100.9");
});

const row = (block, account, kind = "invest", dollars = 100_000_000n) => ({
  kind, hash: `0x${block.toString(16).padStart(64, "0")}`, block, logIndex: 0, at: new Date(Date.UTC(2026, 9, 3, 0, 0, block % 60)).toISOString(), account,
  dollarsMicros: dollars, sharesMicros: 1_000_000n, navMicros: 100_000_000n, dollarsOutMicros: null, boughtInPool: null,
});

/** The wallet of `npm run e2e:sepolia`, as the contracts' events carry it (lowercase). */
const E2E_WALLET = "0x15b94d3370194bfa3238f08f467063712079e8cc";

test("the end-to-end test wallet and the live deployment's operator wallets are the team's, never outside wallets", async () => {
  assert.deepEqual(TEAM_TEST_WALLETS, { [E2E_WALLET]: "End-to-end test wallet" });
  for (const address of Object.keys(TEAM_TEST_WALLETS)) assert.match(address, /^0x[0-9a-f]{40}$/, "lowercase, as the activity rows carry accounts");
  // The journey of the E2E run: an order, a redemption, a loan, liquidity and a put, none of it usage by others.
  const rows = [row(11, E2E_WALLET), row(12, E2E_WALLET, "redeem"), row(13, E2E_WALLET, "borrow", 5_000_000n), row(14, E2E_WALLET, "putBuy", 1_000_000n), row(15, E2E_WALLET, "callDeposit", null), row(16, wallet(7))];
  const usage = addUsage(EMPTY_USAGE, rows, 16);
  assert.deepEqual(Object.keys(usage.wallets), [wallet(7)]);
  assert.equal(usage.team.actions, 5);
  assert.equal(usage.putDesk, undefined, "the test wallet's put is not a desk user");
  assert.equal(usage.callDesk, undefined);
  const summary = summarizeUsage(usage, Date.parse("2026-10-05T00:00:00Z"));
  assert.deepEqual(summary.outside, { wallets: 1, activeLast7Days: 1, actions: 1, volumeMicros: "100000000" });
  const { distinctWallets } = await import("../lib/stocks/usage.ts");
  assert.equal(distinctWallets(usage, { total: 1, counted: 1, creators: [E2E_WALLET] }), 1);
  // The live Base Sepolia deployment's operator wallets come from the pins.
  const { GENERATED_BASE_SEPOLIA } = await import("../lib/deployment-generated.ts");
  if (GENERATED_BASE_SEPOLIA) {
    setTestDeployment(GENERATED_BASE_SEPOLIA);
    try {
      const team = teamWallets();
      for (const address of ["0x557029046dFd54Db6627A66618330efe6564371B", "0x96f8b0Cb034D0e2FDBF7D5C9C2589F077EF07e8B", "0xD99f9dEf9b60324AfE8306F05EfAB2265D82F129", "0x6b213B91950B0ca1e0785634E266a1a3f1E03233", E2E_WALLET]) {
        assert.ok(address.toLowerCase() in team, `${address} is a team wallet`);
      }
    } finally {
      setTestDeployment(TEST_DEPLOYMENT);
    }
  }
});

test("usage counts each new row once, keeps the team's wallets apart and summarizes other wallets", () => {
  const admin = TEST_DEPLOYMENT.administrator;
  const team = teamWallets();
  assert.deepEqual(team, {
    [admin]: "Basegate administrator", [TEST_DEPLOYMENT.relayer]: "Settlement relayer", [TEST_DEPLOYMENT.keeper]: "Arbitrage keeper", [TEST_DEPLOYMENT.faucet]: "Test ETH faucet",
    [E2E_WALLET]: "End-to-end test wallet",
  });
  const start = { fromBlock: 1, toBlock: 10, wallets: {}, kinds: {}, team: { actions: 0, volumeMicros: "0" } };
  const rows = [row(13, wallet(7), "borrow", 50_000_000n), row(12, admin), row(11, wallet(7)), row(10, wallet(8))];
  const usage = addUsage(start, rows, 13);
  assert.equal(usage.toBlock, 13);
  assert.deepEqual(Object.keys(usage.wallets), [wallet(7)]);
  assert.equal(usage.wallets[wallet(7)].actions, 2);
  // A loan moves no trade volume.
  assert.equal(usage.wallets[wallet(7)].volumeMicros, "100000000");
  assert.deepEqual(usage.team, { actions: 1, volumeMicros: "100000000" });
  assert.deepEqual(usage.kinds, { invest: { all: 2, outside: 1 }, borrow: { all: 1, outside: 1 } });
  assert.equal(addUsage(usage, rows, 13), usage);
  const summary = summarizeUsage(usage, Date.parse("2026-10-05T00:00:00Z"));
  assert.deepEqual(summary.outside, { wallets: 1, activeLast7Days: 1, actions: 2, volumeMicros: "100000000" });
  assert.equal(summary.team.wallets, 5);
  // The first run counts from nothing: there is no history from before the fund's deployment.
  assert.deepEqual(updateUsage(null, { fromBlock: 0, toBlock: 5, keep: 1_500, rows: [] }), { ...EMPTY_USAGE, toBlock: 5 });
});

test("before anything is deployed the team has only its test wallets and every other row counts as an outside wallet's", () => {
  setTestDeployment(UNDEPLOYED_DEPLOYMENT);
  try {
    assert.deepEqual(teamWallets(), TEAM_TEST_WALLETS);
    assert.deepEqual(knownAddresses(), {});
    assert.deepEqual(controlSpecs(), [], "no contract to read controls from");
    const usage = addUsage(EMPTY_USAGE, [row(3, wallet(7))], 3);
    assert.deepEqual(usage.team, { actions: 0, volumeMicros: "0" });
    assert.deepEqual(Object.keys(usage.wallets), [wallet(7)]);
  } finally {
    setTestDeployment(TEST_DEPLOYMENT);
  }
});

test("the contract controls read each role and pause flag from Base Sepolia, and a failed read is null", async () => {
  const specs = controlSpecs();
  assert.ok(specs.some((spec) => spec.address === FUND_DEPLOYMENT.fund && spec.pausable));
  assert.ok(specs.some((spec) => spec.address === FUND_DEPLOYMENT.pool && spec.roles.length === 0));
  for (const address of [RANGE_POOL_DEPLOYMENT.hook, RANGE_POOL_DEPLOYMENT.arbitrage, V4_POOL_DEPLOYMENT.router]) {
    assert.ok(specs.some((spec) => spec.address === address && spec.roles.length === 0 && !spec.pausable), address);
  }
  const admin = TEST_DEPLOYMENT.administrator.slice(2);
  const rpc = async (method, [{ to, data }]) => {
    assert.equal(method, "eth_call");
    if (data === PERMISSION_SELECTORS.paused) return to === FUND_DEPLOYMENT.lending ? `0x${"0".repeat(63)}1` : `0x${"0".repeat(64)}`;
    if (data === PERMISSION_SELECTORS.publisher) throw new Error("rpc down");
    return `0x${"0".repeat(24)}${admin}`;
  };
  const controls = await readControls(rpc);
  const lending = controls.find((control) => control.address === FUND_DEPLOYMENT.lending);
  assert.equal(lending.paused, true);
  assert.equal(lending.roles[0].holder, `0x${admin}`);
  const registry = controls.find((control) => control.name === "NAV registry");
  assert.equal(registry.paused, false);
  assert.deepEqual(registry.roles.find((role) => role.label === "Publisher"), { label: "Publisher", holder: null });
  assert.equal(controls.find((control) => control.address === FUND_DEPLOYMENT.pool).paused, null);
});

test("the OpenAPI document lists every public read, and none of the retired ones", async () => {
  const response = openApi();
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  const body = await response.json();
  assert.equal(body.openapi, OPENAPI.openapi);
  for (const path of ["/api/v1/mag7", "/api/v1/mag7/pools", "/api/v1/mag7/activity", "/api/v1/mag7/usage", "/api/v1/permissions", "/mcp"]) assert.ok(body.paths[path], path);
  for (const path of ["/api/v1/mag7/dex-quotes", "/api/v1/funds"]) assert.equal(body.paths[path], undefined, path);
  assert.deepEqual(body.servers, [{ url: "/", description: "This deployment" }], "no site address is pinned");
});

test("usage counts the covered call desk's wallets and premiums, and distinct wallets across both chains", async () => {
  const { distinctWallets } = await import("../lib/stocks/usage.ts");
  const admin = TEST_DEPLOYMENT.administrator;
  const rows = [row(14, wallet(9), "callClaim", 0n), row(13, wallet(9), "callBuy", 2_500_000n), row(12, admin, "callBuy", 1_000_000n), row(11, wallet(7), "callDeposit", null), row(10, wallet(7))];
  const usage = addUsage(EMPTY_USAGE, rows, 14);
  assert.deepEqual(usage.callDesk, { wallets: { [wallet(7)]: 1, [wallet(9)]: 2 }, premiumsMicros: "2500000" });
  const summary = summarizeUsage(usage, Date.parse("2026-10-05T00:00:00Z"));
  assert.deepEqual(summary.callDesk, { actions: 4, outsideActions: 3, wallets: 2, callsBought: 1, premiumsMicros: "2500000" });
  // A premium is not trade volume: only wallet(7)'s order at the fund is.
  assert.equal(summary.outside.volumeMicros, "100000000");
  // An index creator who also traded counts once; a team wallet that created an index not at all.
  assert.equal(distinctWallets(usage, { total: 3, counted: 3, creators: [wallet(7), wallet(8), admin] }), 3);
  assert.equal(distinctWallets(null, null), 0);
  // Usage stored before the desk was indexed has no callDesk, and still summarizes.
  assert.deepEqual(summarizeUsage({ ...EMPTY_USAGE }, 0).callDesk, { actions: 0, outsideActions: 0, wallets: 0, callsBought: 0, premiumsMicros: "0" });
});

test("a whole-dollar figure carries no decimal point (the usage tile's volume), and cents keep theirs", async () => {
  const { formatUsdMicros, formatUsdRounded } = await import("../lib/nav-display.ts");
  // Seen on the live deployment on 30 Nov 2026: "Demo-dollar volume $0." with nothing after the point.
  assert.equal(formatUsdMicros("0", 0), "$0");
  assert.equal(formatUsdMicros("4400000000", 0), "$4,400");
  assert.equal(formatUsdMicros("4400999999", 0), "$4,400", "cut, never rounded up");
  assert.equal(formatUsdMicros("99681235"), "$99.68");
  assert.equal(formatUsdMicros("99681235", 6), "$99.681235");
  assert.equal(formatUsdRounded("999995000"), "$1,000.00");
});
