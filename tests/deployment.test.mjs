import { TEST_DEPLOYMENT } from "./fixtures/deployment.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { env } from "cloudflare:workers";
import {
  BASE_SEPOLIA_DEPLOYMENT, NOT_DEPLOYED, NotDeployedError, deployedAddress, explorerUrlOf, isDeployed, isFundDeployed, notDeployedBody, requireDeployed, setTestDeployment, UNDEPLOYED_DEPLOYMENT,
} from "../lib/deployment.ts";
import { GENERATED_BASE_SEPOLIA } from "../lib/deployment-generated.ts";
import { DEFAULT_SETTLEMENT_CHAIN, SETTLEMENT_CHAINS, resolveSettlementChain } from "../lib/chains.ts";
import { FUND_DEPLOYMENT } from "../lib/stocks/fund.ts";
import { PROOF_DEPLOYMENT } from "../lib/stocks/proof.ts";
import { v4PoolDeployment } from "../lib/stocks/v4-liquidity.ts";
import { rangeArbitrages, rangePoolDeployment } from "../lib/stocks/range-liquidity.ts";
import { runActivityIndex, runLpMarkout } from "../lib/stocks/activity-index.ts";
import { runPoolsSnapshot } from "../lib/stocks/pools-api.ts";
import { runNavSnapshot } from "../lib/stocks/nav-api.ts";
import { GET as navApi } from "../app/api/v1/mag7/route.ts";
import { GET as poolsApi } from "../app/api/v1/mag7/pools/route.ts";
import { GET as activityApi } from "../app/api/v1/mag7/activity/route.ts";
import { GET as usageApi } from "../app/api/v1/mag7/usage/route.ts";
import { GET as fundApi } from "../app/api/fund/route.ts";
import { POST as mcp } from "../app/mcp/route.ts";

const schema = readFileSync(new URL("../drizzle/0000_giant_speedball.sql", import.meta.url), "utf8");
function database() {
  const sql = new DatabaseSync(":memory:");
  sql.exec(schema);
  const db = { prepare(query) {
    const prepared = sql.prepare(query);
    let args = [];
    return {
      bind(...values) { args = values; return this; },
      async first() { return prepared.get(...args) ?? null; },
      async all() { return { results: prepared.all(...args) }; },
      async run() { return { success: true, meta: { changes: prepared.run(...args).changes } }; },
    };
  } };
  return { db, sql };
}

/** Runs `check` with nothing deployed on Base Sepolia. */
async function undeployed(check) {
  setTestDeployment(UNDEPLOYED_DEPLOYMENT);
  try {
    await check();
  } finally {
    setTestDeployment(TEST_DEPLOYMENT);
  }
}

test("the settlement rail is Base Sepolia, and its pins come only from the generated deployment record", async () => {
  assert.deepEqual(Object.keys(SETTLEMENT_CHAINS), ["base-sepolia"]);
  assert.equal(DEFAULT_SETTLEMENT_CHAIN, resolveSettlementChain(undefined));
  assert.deepEqual(
    [DEFAULT_SETTLEMENT_CHAIN.chainId, DEFAULT_SETTLEMENT_CHAIN.name, DEFAULT_SETTLEMENT_CHAIN.label, DEFAULT_SETTLEMENT_CHAIN.rpcUrl, DEFAULT_SETTLEMENT_CHAIN.explorerUrl, DEFAULT_SETTLEMENT_CHAIN.nativeCurrency.symbol, DEFAULT_SETTLEMENT_CHAIN.nativeCurrency.decimals],
    [84532, "Base Sepolia", "BASE SEPOLIA", "https://sepolia.base.org", "https://sepolia.basescan.org", "ETH", 18],
  );
  assert.throws(() => resolveSettlementChain("unknown-chain"), /Unknown SETTLEMENT_CHAIN/);
  // No address is invented: every pin is null until `npm run deploy:sepolia` records the stack and
  // regenerates lib/deployment-generated.ts, and then every pin is exactly the generated one.
  if (GENERATED_BASE_SEPOLIA === null) {
    assert.deepEqual(BASE_SEPOLIA_DEPLOYMENT, UNDEPLOYED_DEPLOYMENT);
    const { blocks, v4Pool, rangePool, poolLaunchedAt, ...addresses } = BASE_SEPOLIA_DEPLOYMENT;
    assert.ok(Object.values(addresses).every(value => value === null));
    assert.deepEqual([blocks, v4Pool, rangePool, poolLaunchedAt], [{ fund: null, pool: null, v4Hook: null, callDesk: null, putDesk: null }, null, null, null]);
  } else {
    assert.equal(BASE_SEPOLIA_DEPLOYMENT, GENERATED_BASE_SEPOLIA);
    const { blocks, v4Pool, rangePool, poolLaunchedAt, ...addresses } = BASE_SEPOLIA_DEPLOYMENT;
    for (const [name, address] of Object.entries(addresses)) assert.ok(address === null || /^0x[0-9a-f]{40}$/.test(address), `${name} is a lowercase address`);
    assert.ok(Object.values(blocks).every(block => Number.isInteger(block)) && v4Pool && rangePool && poolLaunchedAt);
  }
  assert.equal(NOT_DEPLOYED, "Not deployed on Base Sepolia yet");
});

test("an undeployed contract reads as NOT_DEPLOYED wherever the app asks for it", async () => {
  await undeployed(async () => {
    assert.equal(isFundDeployed(), false);
    assert.equal(isDeployed("lending"), false);
    assert.equal(deployedAddress("fund"), null);
    assert.equal(explorerUrlOf("fund", "token"), null);
    assert.throws(() => requireDeployed("registry"), (error) => error instanceof NotDeployedError && error.code === "not_deployed" && error.message === NOT_DEPLOYED);
    assert.throws(() => FUND_DEPLOYMENT.fund, NotDeployedError);
    assert.throws(() => PROOF_DEPLOYMENT.registry, NotDeployedError);
    assert.equal(v4PoolDeployment(), null);
    assert.equal(rangePoolDeployment(), null);
    assert.deepEqual(rangeArbitrages(), []);
    assert.deepEqual(notDeployedBody(), { error: NOT_DEPLOYED, code: "not_deployed", network: "Base Sepolia", chainId: 84532 });
  });
  // Deployed, the same calls name the contracts and their Basescan pages.
  assert.equal(FUND_DEPLOYMENT.fund, TEST_DEPLOYMENT.fund);
  assert.equal(explorerUrlOf("fund", "token"), `https://sepolia.basescan.org/token/${TEST_DEPLOYMENT.fund}`);
});

test("the public APIs answer 503 not_deployed, and read and write nothing, before the contracts are deployed", async (t) => {
  await undeployed(async () => {
    const { db, sql } = database();
    env.DB = db;
    env.NAV_REGISTRY_ADDRESS = TEST_DEPLOYMENT.registry;
    t.mock.method(globalThis, "fetch", async () => { throw new Error("nothing is read before the contracts are deployed"); });
    try {
      for (const [name, response] of [
        ["/api/v1/mag7", await navApi(new Request("https://grabit.test/api/v1/mag7"))],
        ["/api/v1/mag7/pools", await poolsApi()],
        ["/api/v1/mag7/activity", await activityApi()],
        ["/api/v1/mag7/usage", await usageApi()],
        ["/api/fund", await fundApi()],
      ]) {
        assert.equal(response.status, 503, name);
        assert.equal(response.headers.get("cache-control"), "no-store", name);
        assert.deepEqual(await response.json(), notDeployedBody(), name);
      }
      assert.deepEqual(sql.prepare("SELECT key FROM engine_state").all(), []);
    } finally {
      delete env.DB;
      delete env.NAV_REGISTRY_ADDRESS;
    }
  });
});

test("the scheduled jobs log that the contracts are not deployed and do nothing else", async (t) => {
  await undeployed(async () => {
    const { db, sql } = database();
    t.mock.method(globalThis, "fetch", async () => { throw new Error("nothing is read before the contracts are deployed"); });
    const logs = t.mock.method(console, "log", () => {});
    assert.deepEqual(await runActivityIndex({ DB: db }), { skipped: NOT_DEPLOYED });
    assert.deepEqual(await runLpMarkout({ DB: db }), { skipped: NOT_DEPLOYED });
    assert.equal(await runPoolsSnapshot({ DB: db }), null);
    assert.equal(await runNavSnapshot({ DB: db, NAV_REGISTRY_ADDRESS: TEST_DEPLOYMENT.registry }), null);
    assert.deepEqual(logs.mock.calls.map(call => call.arguments[0]), [
      "Basegate market activity skipped: Not deployed on Base Sepolia yet",
      "Basegate pool results skipped: Not deployed on Base Sepolia yet",
      "Basegate pools snapshot skipped: Not deployed on Base Sepolia yet",
      "Basegate NAV snapshot skipped: Not deployed on Base Sepolia yet",
    ]);
    assert.deepEqual(sql.prepare("SELECT key FROM engine_state").all(), []);
  });
});

test("the MCP tools say the contracts are not deployed rather than that the chain is down", async (t) => {
  await undeployed(async () => {
    const { db } = database();
    env.DB = db;
    t.mock.method(globalThis, "fetch", async () => { throw new Error("nothing is read before the contracts are deployed"); });
    const errors = t.mock.method(console, "error", () => {});
    try {
      const call = async (name, args = {}) => (await (await mcp(new Request("https://grabit.test/mcp", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
      }))).json()).result;
      for (const [name, args] of [
        ["get_mag7_nav", {}], ["verify_mag7_nav", {}], ["quote_mag7_order", { side: "buy", amount: 100 }],
        ["prepare_mag7_order", { side: "buy", amount: 100, wallet: `0x${"a".repeat(40)}` }], ["get_mag7_pools", {}], ["get_mag7_market_activity", {}], ["get_mag7_calls", {}], ["get_mag7_puts", {}],
      ]) {
        const result = await call(name, args);
        assert.equal(result.isError, true, name);
        assert.equal(result.content[0].text, NOT_DEPLOYED, name);
      }
      assert.equal(errors.mock.callCount(), 0, "not being deployed is not logged as a failure");
    } finally {
      delete env.DB;
    }
  });
});

test("usage counts the index factory alone once it is pinned, each other part saying why it is unavailable", async (t) => {
  const { setTestMainnetDeployment } = await import("../lib/deployment.ts");
  await undeployed(async () => {
    setTestMainnetDeployment({ indexFactory: `0x${"f".repeat(40)}` });
    t.mock.method(globalThis, "fetch", async () => { throw new Error("Base is down"); });
    try {
      const response = await usageApi();
      assert.equal(response.status, 200);
      const body = await response.json();
      assert.deepEqual(body.baseSepolia, { state: "unavailable", reason: NOT_DEPLOYED });
      assert.deepEqual(body.callDesk, { state: "unavailable", reason: `GrabitCallDesk: ${NOT_DEPLOYED}` });
      assert.deepEqual(body.putDesk, { state: "unavailable", reason: `GrabitPutDesk: ${NOT_DEPLOYED}` });
      assert.deepEqual(body.indexes, { state: "unavailable", reason: "Base mainnet could not be read just now." });
      assert.equal(body.distinctWallets, 0);
      assert.equal(body.outside, undefined, "no Base Sepolia figures without the fund");
    } finally {
      setTestMainnetDeployment(null);
    }
  });
});
