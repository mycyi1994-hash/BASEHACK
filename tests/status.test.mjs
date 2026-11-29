import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { env } from "cloudflare:workers";
import { TEST_DEPLOYMENT } from "./fixtures/deployment.mjs";
import { UNDEPLOYED_DEPLOYMENT, setTestDeployment } from "../lib/deployment.ts";
import { CRON_JOBS, HEARTBEAT_PREFIX, parseHeartbeat, publicText, readHeartbeats, withHeartbeat } from "../lib/engine/heartbeat.ts";
import { EngineRepository } from "../lib/engine/repository.ts";
import { navRecordOutcome } from "../lib/engine/runner.ts";
import { clearReadCache } from "../lib/read-cache.ts";
import { CYCLE_LATE_MS, GATES, appVersion, buildStatus, cycleOutcome, readStatus, relayerHealth } from "../lib/status.ts";
import { runStocksCycle, STATE_LATEST } from "../lib/stocks/cycle.ts";
import { STATE_NAV_SNAPSHOT } from "../lib/stocks/nav-api.ts";
import { GET, OPTIONS } from "../app/api/v1/status/route.ts";
import { OPENAPI } from "../app/api/v1/openapi.json/route.ts";
import { span, utc } from "../lib/status-format.ts";
import { schemaErrors } from "./openapi-check.mjs";
import { builtVars } from "./built-vars.mjs";
import { baseMarket } from "./fixtures/base-market.mjs";

const schema = readFileSync(new URL("../drizzle/0000_giant_speedball.sql", import.meta.url), "utf8");
function database() {
  const sql = new DatabaseSync(":memory:");
  sql.exec(schema);
  const db = { readOnly: false, prepare(query) {
    if (this.readOnly && !/^\s*SELECT/i.test(query)) throw Error("Unexpected write on a read-only request");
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

// Monday 30 Nov 2026, 10:00 New York: the US session is open.
const NOW = Date.parse("2026-11-30T15:00:00.000Z");
const SATURDAY = Date.parse("2026-11-28T15:00:00.000Z");
const iso = (ms) => new Date(ms).toISOString();
const noBeats = Object.fromEntries(CRON_JOBS.map(({ job }) => [job, null]));
const emptyStore = () => ({ latest: null, confirmed: null, navSnapshot: null, heartbeats: { ...noBeats }, settlements: { pending: 0, recent: [] } });
const pass = { state: "pass", detail: null };
const unchecked = { state: "not_checked", detail: null };
const passing = { session: pass, feeds: pass, coinbaseApi: pass, oracleRegistry: pass, pools: pass, record: pass };
const attempt = (overrides = {}) => ({ evaluatedAt: iso(NOW - 60_000), retryAt: null, status: "priced", blockers: [], warnings: [], composition: null, canonical: null, holdingsHash: null, publication: null, gates: passing, listing: { tokenList: "cache", tokenListReadAt: iso(NOW - 600_000), bytes: 1862 }, ...overrides });
const sepoliaRpc = (chainId = "0x14a34") => async (_url, init) => {
  const { method } = JSON.parse(init.body);
  return Response.json({ jsonrpc: "2.0", id: 1, result: method === "eth_chainId" ? chainId : "0x2a" });
};

test.beforeEach(() => { clearReadCache(); setTestDeployment(TEST_DEPLOYMENT); });
test.after(() => setTestDeployment(TEST_DEPLOYMENT));

test("a heartbeat is one row per job: when it ran, whether it threw, and one line with no URL", async () => {
  const { db, sql } = database();
  let clock = NOW;
  await withHeartbeat({ DB: db }, "nav-record", async () => { clock += 1_500; return "1 NAV record confirmed on Base Sepolia"; }, () => clock);
  const row = JSON.parse(sql.prepare("SELECT value FROM engine_state WHERE key = ?").get(`${HEARTBEAT_PREFIX}nav-record`).value);
  assert.deepEqual(row, { job: "nav-record", startedAt: iso(NOW), finishedAt: iso(NOW + 1_500), ok: true, outcome: "1 NAV record confirmed on Base Sepolia" });

  // A job that throws is recorded as failed, with the URL (and any key in it) removed, and still throws.
  const failure = new Error("fetch https://rpc.example/v2/SECRETKEY failed\n  at line 2");
  await assert.rejects(withHeartbeat({ DB: db }, "pools-snapshot", async () => { throw failure; }, () => clock), failure);
  const failed = (await readHeartbeats({ DB: db }))["pools-snapshot"];
  assert.equal(failed.ok, false);
  assert.equal(failed.outcome, "fetch [url] failed at line 2");
  // The next run overwrites the row: one per job, never a log.
  await withHeartbeat({ DB: db }, "pools-snapshot", async () => "snapshot stored", () => clock);
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM engine_state WHERE key LIKE 'heartbeat:%'").get().n, 2);
  assert.equal((await readHeartbeats({ DB: db }))["pools-snapshot"].ok, true);
  assert.equal((await readHeartbeats({ DB: db }))["market-activity"], null);

  // A heartbeat that cannot be stored never fails the job it reports on.
  const broken = { prepare() { throw new Error("D1_ERROR: database unavailable"); } };
  let ran = false;
  await withHeartbeat({ DB: broken }, "nav-snapshot", async () => { ran = true; return "snapshot stored"; });
  assert.ok(ran);

  assert.equal(parseHeartbeat("{", "nav-record"), null);
  assert.equal(parseHeartbeat(JSON.stringify({ ...row, job: "nav-snapshot" }), "nav-record"), null, "a row of another job");
  assert.equal(parseHeartbeat(JSON.stringify({ ...row, finishedAt: "yesterday" }), "nav-record"), null);
  assert.equal(parseHeartbeat(null, "nav-record"), null);
  assert.equal(publicText("wss://node.example/ws?key=abc down"), "[url] down");
  assert.equal(publicText(undefined), "unknown error");
  assert.equal(publicText("x".repeat(500)).length, 240);
});

test("every scheduled trigger has its heartbeats, and the Worker writes one for each job", () => {
  const built = JSON.parse(readFileSync(new URL("../dist/server/wrangler.json", import.meta.url), "utf8"));
  assert.deepEqual([...new Set(CRON_JOBS.map((job) => job.cron))].sort(), [...built.triggers.crons].sort());
  const worker = readFileSync(new URL("../worker/index.ts", import.meta.url), "utf8");
  for (const { job } of CRON_JOBS) assert.match(worker, new RegExp(`withHeartbeat\\(env, "${job}"`), job);
  assert.equal(navRecordOutcome(null), "skipped: another run holds the job lease");
  assert.equal(navRecordOutcome({ navsPublished: 1, settlementsQueued: 1, warnings: [] }), "1 NAV record confirmed on Base Sepolia");
  assert.equal(navRecordOutcome({ navsPublished: 0, settlementsQueued: 0, warnings: ["MAG7 not published: The US stock market session is closed"] }), "no record: MAG7 not published: The US stock market session is closed");
  assert.equal(navRecordOutcome({ navsPublished: 0, settlementsQueued: 0, warnings: [] }), "no record");
  assert.equal(navRecordOutcome({ navsPublished: 0, settlementsQueued: 1, warnings: ["MAG7 wallet shares could not be read", "MAG7 NAV publication: Settlement relayer is not configured"] }), "no record: MAG7 NAV publication: Settlement relayer is not configured");
  assert.equal(navRecordOutcome({ navsPublished: 0, settlementsQueued: 0, warnings: ["NAV series not updated: boom"] }), "no record: NAV series not updated: boom");
});

test("the build's version is the commit it was built from", () => {
  const vars = builtVars();
  assert.match(vars.APP_COMMIT, /^[0-9a-f]{40}$/, "the build was made from a git checkout");
  assert.match(vars.APP_COMMIT_DIRTY, /^(true|false)$/);
  assert.ok(Number.isFinite(Date.parse(vars.APP_BUILT_AT)));
  assert.deepEqual(appVersion({ APP_COMMIT: "a".repeat(40), APP_COMMIT_DIRTY: "true", APP_BUILT_AT: iso(NOW) }), { commit: "a".repeat(40), dirty: true, builtAt: iso(NOW) });
  assert.deepEqual(appVersion({ APP_COMMIT: "", APP_BUILT_AT: "soon" }), { commit: null, dirty: false, builtAt: null });
  assert.deepEqual(appVersion({ APP_COMMIT: "<script>" }), { commit: null, dirty: false, builtAt: null });
});

test("with nothing deployed and no database, every part says so and none shows a figure", () => {
  setTestDeployment(UNDEPLOYED_DEPLOYMENT);
  const report = buildStatus({ now: NOW, env: {}, stored: null, rpc: null, relayer: null });
  assert.equal(report.nav.state, "unavailable");
  assert.match(report.nav.reason, /Not deployed on Base Sepolia yet/);
  assert.equal(report.nav.perShareMicros, null);
  assert.equal(report.cycle.state, "unavailable");
  assert.match(report.cycle.reason, /database could not be read/);
  assert.equal(report.database.state, "unavailable");
  assert.ok(report.crons.every((cron) => cron.state === "unavailable" && cron.lastRunAt === null));
  assert.deepEqual([report.deployment.baseSepolia.filled, report.deployment.baseSepolia.total], [0, 12]);
  assert.equal(report.deployment.baseSepolia.state, "unavailable");
  assert.match(report.deployment.baseSepolia.reason, /Not deployed on Base Sepolia yet/);
  assert.ok(report.deployment.baseSepolia.pins.every((pin) => pin.address === null));
  assert.deepEqual([report.deployment.baseMainnet.filled, report.deployment.baseMainnet.total], [0, 3]);
  assert.match(report.deployment.baseMainnet.reason, /Not deployed on Base yet/);
  assert.equal(report.settlement.relayer.configured, false);
  assert.match(report.settlement.relayer.reason, /No settlement relayer is configured/);
  assert.equal(report.settlement.rpc.state, "unavailable");
  assert.equal(report.version.state, "unavailable");
  // The session is computed now, whatever else is missing.
  assert.equal(report.session.open, true);
  assert.equal(report.gates[0].state, "pass");
  assert.ok(report.gates.slice(1).every((gate) => gate.state === "not_checked" && gate.current === false));
  assert.deepEqual(report.features, { oneClickBuy: false, gasSponsorship: false, builderCode: false });
});

test("the last NAV record: live inside its hour, stale after it, from the registry snapshot or the confirmed log", () => {
  const stored = emptyStore();
  const none = buildStatus({ now: NOW, env: {}, stored, rpc: null, relayer: null });
  assert.equal(none.nav.state, "unavailable");
  assert.match(none.nav.reason, /No NAV record has been confirmed yet/);

  const record = (effectiveAt) => ({ readAt: NOW - 20_000, body: { record: { navPerShareMicros: "101234567", sharesOutstandingMicros: "0", holdingsHash: "0x1", effectiveAt, publishedAt: effectiveAt }, transactionHash: `0x${"d".repeat(64)}`, calculatedAt: null, wallets: null } });
  const live = buildStatus({ now: NOW, env: {}, stored: { ...stored, navSnapshot: record(iso(NOW - 4 * 60_000)) }, rpc: null, relayer: null });
  assert.deepEqual([live.nav.state, live.nav.source, live.nav.ageSeconds, live.nav.perShareMicros, live.nav.usableForOrders, live.nav.readAt], ["live", "registry-snapshot", 240, "101234567", true, iso(NOW - 20_000)]);
  assert.equal(live.nav.reason, null);

  const old = buildStatus({ now: NOW, env: {}, stored: { ...stored, navSnapshot: record(iso(NOW - 61 * 60_000)) }, rpc: null, relayer: null });
  assert.deepEqual([old.nav.state, old.nav.usableForOrders], ["stale", false]);
  assert.match(old.nav.reason, /more than an hour old, so the fund and the lending market refuse it/);
  const weekend = buildStatus({ now: SATURDAY, env: {}, stored: { ...stored, navSnapshot: { ...record(iso(SATURDAY - 20 * 3_600_000)), readAt: SATURDAY } }, rpc: null, relayer: null });
  assert.equal(weekend.nav.state, "stale");
  assert.match(weekend.nav.reason, /no record is taken while the US market is closed/);

  // Without a snapshot, this server's own log of confirmed records stands in, and says it is that.
  const logged = buildStatus({ now: NOW, env: {}, stored: { ...stored, confirmed: { asOf: iso(NOW - 120_000), navPerShareMicros: "99000000", holdingsHash: "0x2", canonical: "{}", status: "confirmed", txHash: "0xabc", error: null } }, rpc: null, relayer: null });
  assert.deepEqual([logged.nav.state, logged.nav.source, logged.nav.transactionHash], ["live", "confirmed-log", "0xabc"]);
});

test("the last attempt names what stopped it, gate by gate", () => {
  const block = (detail) => ({ state: "block", detail });
  const cases = [
    [{ publication: { asOf: iso(NOW), status: "confirmed", txHash: "0x1", error: null, navPerShareMicros: "1", holdingsHash: "0x", canonical: "{}" } }, "recorded"],
    [{ publication: { asOf: iso(NOW), status: "simulated", txHash: null, error: "Settlement relayer is not configured", navPerShareMicros: "1", holdingsHash: "0x", canonical: "{}" } }, "settlement_simulated"],
    [{ publication: { asOf: iso(NOW), status: "queued", txHash: null, error: null, navPerShareMicros: "1", holdingsHash: "0x", canonical: "{}" } }, "settlement_pending"],
    [{ publication: { asOf: iso(NOW), status: "failed", txHash: null, error: "Settlement relayer 400", navPerShareMicros: "1", holdingsHash: "0x", canonical: "{}" } }, "settlement_failed"],
    [{ status: "market_closed", gates: { ...passing, session: block("closed") } }, "market_closed"],
    [{ gates: { ...passing, feeds: block("Coinbase NAV feeds on Base unreadable: Base RPC 503"), oracleRegistry: unchecked } }, "base_rpc"],
    [{ gates: { ...passing, feeds: block("AAPLc NAV feed last updated 25.0 hours ago, past its heartbeat") } }, "feed"],
    [{ gates: { ...passing, coinbaseApi: block("Coinbase Tokenized Stocks API unavailable (HTTP 503); nothing is recorded until it answers") } }, "coinbase_api"],
    [{ gates: { ...passing, oracleRegistry: block("TSLAc is paused in Coinbase's oracle registry on Base") } }, "oracle_registry"],
    [{ gates: { ...passing, pools: block("The NAV at the Base pools is +3.00% from the NAV at the Coinbase NAV feeds, beyond 1%") } }, "pool_deviation"],
    [{ gates: { ...passing, record: block("No price is newer than the last NAV record") } }, "nothing_new"],
    // States stored before gates were recorded are read from their text.
    [{ gates: undefined, blockers: ["Coinbase Tokenized Stocks API: GOOGLc has paused features: transfer"] }, "coinbase_api"],
    [{ gates: undefined, blockers: ["NVDAc is paused in Coinbase's oracle registry on Base (block 1)"] }, "oracle_registry"],
    [{ gates: undefined, blockers: ["The NAV at the Base pools (block 1) is +2% from the NAV"] }, "pool_deviation"],
    [{ gates: undefined, blockers: ["No price is newer than the last NAV record"] }, "nothing_new"],
    [{ gates: undefined, blockers: ["No live price for AAPLc"] }, "base_rpc"],
    [{ gates: undefined, blockers: ["AAPLc price is 14 minutes old"] }, "feed"],
    [{ gates: undefined }, "blocked"],
  ];
  for (const [overrides, expected] of cases) assert.equal(cycleOutcome(attempt(overrides)), expected, JSON.stringify(overrides).slice(0, 80));

  const stored = { ...emptyStore(), latest: attempt({ blockers: ["TSLAc is paused"], gates: { ...passing, oracleRegistry: block("TSLAc is paused in Coinbase's oracle registry on Base (block 9)"), pools: unchecked, record: unchecked } }) };
  const report = buildStatus({ now: NOW, env: {}, stored, rpc: null, relayer: null });
  assert.deepEqual([report.cycle.state, report.cycle.outcome, report.cycle.ageSeconds], ["live", "oracle_registry", 60]);
  assert.match(report.cycle.outcomeText, /oracle registry on Base reports a pause/);
  assert.deepEqual(report.cycle.coinbaseApi, { tokenList: "cache", tokenListReadAt: iso(NOW - 600_000), bytes: 1862 });
  const byId = Object.fromEntries(report.gates.map((gate) => [gate.id, gate]));
  assert.deepEqual(Object.keys(byId), GATES.map((gate) => gate.id));
  assert.deepEqual([byId.oracleRegistry.state, byId.oracleRegistry.current, byId.oracleRegistry.asOf], ["block", true, iso(NOW - 60_000)]);
  assert.equal(byId.feeds.state, "pass");
  assert.equal(byId.pools.state, "not_checked");
  // The session gate is the calendar now, not the attempt's.
  assert.deepEqual([byId.session.state, byId.session.asOf, byId.session.current], ["pass", iso(NOW), true]);

  // An attempt older than eleven minutes is stale, and its gates are marked as not current.
  const late = buildStatus({ now: NOW + CYCLE_LATE_MS, env: {}, stored, rpc: null, relayer: null });
  assert.equal(late.cycle.state, "stale");
  assert.match(late.cycle.reason, /has not stored an attempt for over eleven minutes/);
  assert.equal(late.gates.find((gate) => gate.id === "feeds").current, false);
  // On a Saturday the session gate blocks now, and says when it reopens.
  const closed = buildStatus({ now: SATURDAY, env: {}, stored: emptyStore(), rpc: null, relayer: null });
  assert.equal(closed.gates[0].state, "block");
  assert.match(closed.gates[0].detail, /closed: it is the weekend\. It reopens 30 Nov 2026, 09:00 UTC\./);
  assert.equal(closed.session.text, closed.gates[0].detail);
  assert.equal(buildStatus({ now: NOW, env: {}, stored: emptyStore(), rpc: null, relayer: null }).gates[0].detail, "Open until 1 Dec 2026, 01:00 UTC.");
  assert.equal(closed.session.nextOpenAt, "2026-11-30T09:00:00.000Z");
});

test("scheduled jobs are live while they run on schedule, stale when late, and say when the last run failed", () => {
  const beat = (job, agoMs, ok = true, outcome = "snapshot stored") => ({ job, startedAt: iso(NOW - agoMs - 1_000), finishedAt: iso(NOW - agoMs), ok, outcome });
  const stored = { ...emptyStore(), heartbeats: { ...noBeats, "nav-record": beat("nav-record", 4 * 60_000, true, "no record: MAG7 price provider cooldown"), "pools-snapshot": beat("pools-snapshot", 4 * 60_000), "nav-snapshot": beat("nav-snapshot", 30_000, false, "Settlement RPC 503") } };
  const crons = Object.fromEntries(buildStatus({ now: NOW, env: {}, stored, rpc: null, relayer: null }).crons.map((cron) => [cron.job, cron]));
  assert.deepEqual([crons["nav-record"].state, crons["nav-record"].ok, crons["nav-record"].ageSeconds], ["live", true, 240]);
  // A once-a-minute job silent for four minutes is late.
  assert.equal(crons["pools-snapshot"].state, "stale");
  assert.match(crons["pools-snapshot"].reason, /has not run on schedule/);
  assert.deepEqual([crons["nav-snapshot"].state, crons["nav-snapshot"].ok, crons["nav-snapshot"].reason], ["live", false, "The last run failed."]);
  assert.deepEqual([crons["market-activity"].state, crons["market-activity"].lastRunAt], ["unavailable", null]);
  assert.match(crons["market-activity"].reason, /No run of this job has been recorded/);
});

test("settlement: the RPC, the relayer and the log each report their own state, and no address or secret is served", async () => {
  const secrets = {
    SETTLEMENT_RPC_URL: "https://base-sepolia.example/v2/RPCKEY123", SETTLEMENT_RELAYER_URL: "https://relayer.example.workers.dev", SETTLEMENT_RELAYER_TOKEN: "RELAYERTOKEN456",
    OPERATOR_TOKEN: "OPERATORTOKEN789", CDP_PAYMASTER_URL: "https://api.developer.coinbase.com/rpc/v1/base-sepolia/CDPKEY", OPENAI_API_KEY: "sk-OPENAIKEY", FAUCET_PRIVATE_KEY: `0x${"7".repeat(64)}`,
    BASE_MAINNET_RPC_URL: "https://base-mainnet.provider.example/v2/MAINNETKEY", BASE_SEPOLIA_RPC_URL: "https://base-sepolia.provider.example/v2/SEPOLIAKEY",
    BASE_BUILDER_CODE: "bc_test1234", ONE_CLICK_BUY_ENABLED: "true", APP_COMMIT: "b".repeat(40), APP_COMMIT_DIRTY: "false", APP_BUILT_AT: iso(NOW - 3_600_000),
  };
  const feedSource = { hosts: ["private:provider.example"], fallback: false, crossCheck: null };
  const stored = { ...emptyStore(), latest: attempt({ feedSource, blockers: ["Settlement RPC https://base-sepolia.example/v2/RPCKEY123 refused"], warnings: ["relayer at https://relayer.example.workers.dev/v1 timed out"] }), settlements: { pending: 1, recent: [{ entity_type: "nav", entity_id: "mag7:x", action: "publish_nav", status: "queued", tx_hash: null, error: "Settlement relayer 502: upstream https://base-sepolia.example/v2/RPCKEY123", updated_at: "2026-11-30 14:55:01" }] } };
  const report = buildStatus({ now: NOW, env: secrets, stored, rpc: { connected: true, blockNumber: "42", error: null, host: "private:provider.example", checkedAt: NOW - 5_000 }, relayer: { reachable: true, ready: true, signerConfigured: true, checkedAt: NOW - 5_000 } });
  assert.deepEqual([report.settlement.rpc.state, report.settlement.rpc.custom, report.settlement.rpc.blockNumber, report.settlement.rpc.host], ["live", true, "42", "private:provider.example"]);
  // Which endpoints served the last attempt's feeds (lib/stocks/feed-source.ts), and that a private one is configured: labels, never URLs.
  assert.deepEqual(report.pricing, { chain: { name: "Base", chainId: 8453 }, rpc: "a configured private RPC first, then public RPCs", custom: true, feedSource });
  assert.deepEqual(buildStatus({ now: NOW, env: {}, stored: emptyStore(), rpc: null, relayer: null }).pricing, { chain: { name: "Base", chainId: 8453 }, rpc: "public Base RPCs", custom: false, feedSource: null });
  assert.deepEqual([report.settlement.relayer.state, report.settlement.relayer.configured, report.settlement.relayer.ready, report.settlement.relayer.signerConfigured], ["live", true, true, true]);
  assert.deepEqual(report.settlement.log.last, { status: "queued", action: "publish_nav", at: "2026-11-30T14:55:01Z", error: "Settlement relayer 502: upstream [url]" });
  assert.equal(report.settlement.log.pending, 1);
  assert.deepEqual(report.features, { oneClickBuy: true, gasSponsorship: true, builderCode: true });
  assert.deepEqual([report.version.commit, report.version.state], ["b".repeat(40), "live"]);
  assert.deepEqual(report.cycle.blockers, ["Settlement RPC [url] refused"]);
  // Nothing configured as a secret, and no URL at all, is anywhere in what is served.
  const served = JSON.stringify(report);
  for (const value of ["MAINNETKEY", "SEPOLIAKEY", "RPCKEY123", "RELAYERTOKEN456", "OPERATORTOKEN789", "CDPKEY", "sk-OPENAIKEY", "7".repeat(64), "relayer.example", "base-sepolia.example", "bc_test1234"]) assert.ok(!served.includes(value), value);
  assert.doesNotMatch(served, /https?:\/\//);

  // A relayer that does not answer, one that is not ready, and an RPC on the wrong chain.
  const down = buildStatus({ now: NOW, env: secrets, stored, rpc: { connected: false, blockNumber: null, error: "Settlement RPC is unreachable or returned an error", checkedAt: NOW }, relayer: { reachable: false, ready: false, signerConfigured: null, checkedAt: NOW } });
  assert.deepEqual([down.settlement.rpc.state, down.settlement.rpc.reason], ["unavailable", "Settlement RPC is unreachable or returned an error"]);
  assert.match(down.settlement.relayer.reason, /did not answer its health check/);
  const unready = buildStatus({ now: NOW, env: secrets, stored, rpc: null, relayer: { reachable: true, ready: false, signerConfigured: false, checkedAt: NOW } });
  assert.match(unready.settlement.relayer.reason, /reports it is not ready/);
  assert.equal(unready.settlement.rpc.reason, "Base Sepolia was not checked.");

  // The relayer's own health route: what it says, or that it did not answer; never an exception.
  const urls = [];
  assert.deepEqual(await relayerHealth(secrets, async (url) => { urls.push(String(url)); return Response.json({ ready: true, signerConfigured: true, chainId: 84532 }); }), { reachable: true, ready: true, signerConfigured: true });
  assert.deepEqual(urls, ["https://relayer.example.workers.dev/v1/health"]);
  assert.deepEqual(await relayerHealth(secrets, async () => Response.json({ ready: false, error: "RPC unreachable" }, { status: 503 })), { reachable: true, ready: false, signerConfigured: null });
  assert.deepEqual(await relayerHealth(secrets, async () => { throw new TypeError("fetch failed"); }), { reachable: false, ready: false, signerConfigured: null });
});

test("deployment pins: each one filled or not, by name", () => {
  const report = buildStatus({ now: NOW, env: {}, stored: emptyStore(), rpc: null, relayer: null });
  const pins = Object.fromEntries(report.deployment.baseSepolia.pins.map((pin) => [pin.name, pin.address]));
  assert.equal(pins.registry, TEST_DEPLOYMENT.registry);
  assert.equal(pins.v4Pool, TEST_DEPLOYMENT.v4Pool.hook);
  assert.equal(pins.callDesk, null, "the test deployment has no call desk");
  assert.deepEqual([report.deployment.baseSepolia.filled, report.deployment.baseSepolia.total, report.deployment.baseSepolia.state], [10, 12, "unavailable"]);
  assert.match(report.deployment.baseSepolia.reason, /2 of 12 contracts are not deployed yet/);
});

test("GET /api/v1/status: the document's schema, open to any origin, always 200 and never a write", async (t) => {
  const { db } = database();
  const repo = new EngineRepository(db);
  // One real record attempt and its heartbeat, as the scheduled job leaves them.
  const market = baseMarket({ updatedAt: iso(NOW - 1_800_000), blockTime: () => iso(NOW) });
  const settlement = { rpcUrl: "https://sepolia.invalid", async settle() { return { id: "stl", payloadHash: "0x", blockNumber: null, status: "simulated", txHash: null, error: "Settlement relayer is not configured" }; } };
  await withHeartbeat({ DB: db }, "nav-record", async () => navRecordOutcome(await runStocksCycle({}, repo, settlement, iso(NOW), { fetcher: market.fetcher })), () => NOW);
  assert.ok(await repo.getState(STATE_LATEST));
  await repo.setState(STATE_NAV_SNAPSHOT, JSON.stringify({ readAt: NOW, body: { record: { navPerShareMicros: "100000000", sharesOutstandingMicros: "0", holdingsHash: "0x1", effectiveAt: iso(NOW - 60_000), publishedAt: iso(NOW - 50_000) }, transactionHash: null, calculatedAt: null, wallets: null } }));

  t.mock.timers.enable({ apis: ["Date"], now: NOW + 30_000 });
  t.mock.method(globalThis, "fetch", sepoliaRpc());
  for (const key of Object.keys(env)) delete env[key];
  Object.assign(env, { DB: db, APP_COMMIT: "c".repeat(40), APP_COMMIT_DIRTY: "false", APP_BUILT_AT: iso(NOW - 1_000) });
  db.readOnly = true;
  const response = await GET();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  assert.equal(response.headers.get("cache-control"), "public, max-age=10");
  const body = await response.json();
  assert.deepEqual(schemaErrors(body, OPENAPI.paths["/api/v1/status"].get.responses[200].content["application/json"].schema), []);
  assert.equal(body.generatedAt, iso(NOW + 30_000));
  assert.deepEqual([body.cycle.state, body.cycle.outcome, body.cycle.evaluatedAt], ["live", "settlement_simulated", iso(NOW)]);
  assert.ok(body.cycle.coinbaseApi.bytes > 1_000_000, "the first attempt read the whole token list");
  assert.deepEqual(body.gates.map((gate) => [gate.id, gate.state]), [["session", "pass"], ["feeds", "pass"], ["coinbaseApi", "pass"], ["oracleRegistry", "pass"], ["pools", "pass"], ["record", "pass"]]);
  assert.deepEqual([body.nav.state, body.nav.ageSeconds, body.nav.perShareMicros], ["live", 90, "100000000"]);
  const beat = body.crons.find((cron) => cron.job === "nav-record");
  assert.deepEqual([beat.state, beat.ok, beat.ageSeconds], ["live", true, 30]);
  assert.match(beat.outcome, /^no record: MAG7 NAV publication: Settlement relayer is not configured/);
  // No failover transport is installed in this test, so no endpoint is named (the Worker installs one, and then it is).
  assert.deepEqual([body.settlement.rpc.state, body.settlement.rpc.blockNumber, body.settlement.rpc.custom, body.settlement.rpc.host], ["live", "42", false, null]);
  assert.equal(body.settlement.relayer.configured, false);
  assert.equal(body.version.commit, "c".repeat(40));
  assert.equal(body.database.state, "live");
  assert.equal(OPTIONS().status, 204);

  // With no database, and an RPC on another chain, it still answers 200 and says what is down.
  clearReadCache();
  delete env.DB;
  t.mock.method(globalThis, "fetch", sepoliaRpc("0x1"));
  const degraded = await (await GET()).json();
  assert.deepEqual(schemaErrors(degraded, OPENAPI.paths["/api/v1/status"].get.responses[200].content["application/json"].schema), []);
  assert.equal(degraded.database.state, "unavailable");
  assert.equal(degraded.cycle.state, "unavailable");
  assert.deepEqual([degraded.settlement.rpc.state, degraded.settlement.rpc.reason], ["unavailable", "RPC reports chain 1, expected 84532"]);
  // A database that throws is the same as none, never a 500.
  clearReadCache();
  const failing = await readStatus({ DB: { prepare() { throw new Error("D1_ERROR: database unavailable"); } } }, () => NOW);
  assert.equal(failing.database.state, "unavailable");
});

test("the page's times and spans read the same on the server and in any browser", () => {
  assert.equal(utc("2026-11-29T16:44:19.000Z"), "29 Nov 2026, 16:44 UTC");
  assert.equal(utc("2026-01-05T04:05:00.000Z"), "5 Jan 2026, 04:05 UTC");
  assert.equal(utc(null), "—");
  assert.equal(utc("soon"), "—");
  assert.deepEqual([0, 1, 89, 90, 5_400, 7_200, 7_260, 172_800, 187_200].map(span), ["0 seconds", "1 second", "89 seconds", "2 minutes", "1 hour 30 minutes", "2 hours", "2 hours 1 minute", "2 days", "2 days 4 hours"]);
  assert.equal(span(null), "—");
});
