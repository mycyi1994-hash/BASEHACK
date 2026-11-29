// "Who can do what" (lib/stocks/permissions.ts, /permissions, GET /api/v1/permissions): the catalogue
// of every contract's keys, the honest not-deployed state, the roles read from Base Sepolia once
// deployed, and the evidence behind every "cannot".
import { TEST_DEPLOYMENT } from "./fixtures/deployment.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { NOT_DEPLOYED, NOT_DEPLOYED_MAINNET, UNDEPLOYED_DEPLOYMENT, UNDEPLOYED_MAINNET, setTestDeployment, setTestMainnetDeployment } from "../lib/deployment.ts";
import { PERMISSION_SELECTORS, permissionCatalogue, permissionStates, permissionsBody, readPermissions } from "../lib/stocks/permissions.ts";
import { clearReadCache } from "../lib/read-cache.ts";
import { OPENAPI } from "../app/api/v1/openapi.json/route.ts";
import { GET, OPTIONS } from "../app/api/v1/permissions/route.ts";
import { schemaErrors } from "./openapi-check.mjs";

const root = new URL("../", import.meta.url);
const schema = OPENAPI.paths["/api/v1/permissions"].get.responses[200].content["application/json"].schema;
const KEYLESS = ["GrabitFeedNav", "GrabitSessionGuard", "GrabitIndexFactory", "GrabitCallDesk", "GrabitPutDesk", "GrabitIndicativeNav", "GrabitMorphoOracle", "GrabitGuardedAggregator"];

test("the catalogue lists every contract in contracts/, and says which have no key", () => {
  const catalogue = permissionCatalogue();
  const contracts = new Set(catalogue.map((entry) => entry.contract));
  // Every contract of the repository that is deployed on its own is on the page.
  const sources = readFileSync(new URL("contracts/README.md", root), "utf8").match(/`(?:adapters\/)?Grabit\w+\.sol`/g).map((name) => name.slice(1, -5).replace("adapters/", ""));
  for (const name of new Set(sources)) {
    // Not deployable on their own: the vault (never deployed) and the two libraries.
    if (name === "GrabitBasketVault" || name === "GrabitBlackScholes" || name === "GrabitGuardedRead") continue;
    assert.ok(contracts.has(name), `${name} is missing from the permissions catalogue`);
  }
  for (const name of KEYLESS) {
    for (const entry of catalogue.filter((item) => item.contract === name)) {
      assert.deepEqual(entry.roles, [], `${name} has no role`);
      assert.equal(entry.pausable, false);
      assert.match(entry.keys, /^No key exists/);
    }
  }
  // The contracts with a key say which, and what the administrator can do in plain words.
  const byId = Object.fromEntries(catalogue.map((entry) => [entry.id, entry]));
  assert.deepEqual(byId.registry.roles.map(([label]) => label), ["Administrator", "Publisher"]);
  assert.deepEqual(byId.dollar.roles.map(([label]) => label), ["Administrator", "Minter"]);
  assert.match(byId.fund.can.join(" "), /The administrator can pause the fund/);
  assert.match(byId.fund.cannot.map((limit) => limit.statement).join(" "), /cannot move, burn or seize anyone's MAG7/);
  assert.match(byId.fund.can.join(" "), /every MAG7 transfer stop/, "a paused fund freezes transfers, and the page says so");
  assert.match(byId.dollar.can.join(" "), /could then issue any amount of dUSD/, "the minter's reach is stated");
  assert.match(byId.registry.can.join(" "), /Nothing on chain limits how far one record moves the NAV/);
  assert.match(byId.lending.cannot.map((limit) => limit.statement).join(" "), /never blocks repaying, withdrawing or liquidating/);
  assert.equal(new Set(catalogue.map((entry) => entry.id)).size, catalogue.length);
});

test("every limit names a file of the repository and something that is in it", () => {
  for (const entry of permissionCatalogue()) {
    assert.ok(entry.cannot.length > 0, `${entry.id} states what cannot be done`);
    for (const { statement, evidence } of entry.cannot) {
      const url = new URL(evidence.file, root);
      assert.ok(existsSync(url), `${entry.id}: ${evidence.file} does not exist`);
      const text = readFileSync(url, "utf8");
      // The no-key tests are generated from a list of contract names: the name and the title's tail are both there.
      const generated = /^(\w+) has no key$/.exec(evidence.contains);
      if (generated) {
        assert.ok(text.includes(`"${generated[1]}"`) && text.includes("} has no key"), `${entry.id}: no test of ${generated[1]} in ${evidence.file}`);
      } else {
        assert.ok(text.includes(evidence.contains), `${entry.id}: "${evidence.contains}" is not in ${evidence.file} (for: ${statement})`);
      }
    }
  }
});

test("while nothing is deployed, every contract says so, nothing is read, and the API still serves the statements", async (t) => {
  setTestDeployment(UNDEPLOYED_DEPLOYMENT);
  setTestMainnetDeployment(UNDEPLOYED_MAINNET);
  try {
    clearReadCache();
    t.mock.method(globalThis, "fetch", async () => { throw new Error("nothing is read before a contract is deployed"); });
    const states = permissionStates();
    for (const state of states) {
      assert.equal(state.status, "not_deployed", state.id);
      assert.equal(state.statusText, state.chain === "Base" ? NOT_DEPLOYED_MAINNET : NOT_DEPLOYED);
      assert.equal(state.address, null);
      assert.equal(state.explorerUrl, null);
      assert.equal(state.paused, null);
      assert.ok(state.holders.every((role) => role.holder === null));
    }
    assert.deepEqual(await readPermissions(async () => { throw new Error("no read"); }), states);
    const response = await GET();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("access-control-allow-origin"), "*");
    const body = await response.json();
    assert.deepEqual(schemaErrors(body, schema), []);
    assert.equal(body.deployed, false);
    assert.equal(body.readAt, null);
    assert.ok(body.contracts.every((contract) => contract.status === "not_deployed" && contract.address === null));
    assert.ok(body.contracts.filter((contract) => contract.chain === "Base Sepolia").every((contract) => contract.statusText === "Not deployed on Base Sepolia yet"));
    for (const name of KEYLESS) assert.ok(body.noKey.includes(name), name);
    assert.ok(body.contracts.every((contract) => contract.cannot.every((limit) => /^[\w./@-]+: .+/.test(limit.evidence))));
    assert.equal(globalThis.fetch.mock.callCount(), 0);
    assert.equal((await OPTIONS()).status, 204);
  } finally {
    setTestDeployment(TEST_DEPLOYMENT);
    setTestMainnetDeployment(null);
  }
});

test("once deployed, each role and pause flag is read from Base Sepolia, and a failed read is shown as unavailable", async () => {
  const admin = TEST_DEPLOYMENT.administrator.slice(2);
  const relayer = TEST_DEPLOYMENT.relayer.slice(2);
  const calls = [];
  const rpc = async (method, [{ to, data }]) => {
    assert.equal(method, "eth_call");
    calls.push(`${to}:${data}`);
    if (data === PERMISSION_SELECTORS.paused) return to === TEST_DEPLOYMENT.lending ? `0x${"0".repeat(63)}1` : `0x${"0".repeat(64)}`;
    if (data === PERMISSION_SELECTORS.publisher) return `0x${"0".repeat(24)}${relayer}`;
    if (data === PERMISSION_SELECTORS.minter) throw new Error("rpc down");
    return `0x${"0".repeat(24)}${admin}`;
  };
  const states = await readPermissions(rpc);
  const byId = Object.fromEntries(states.map((state) => [state.id, state]));
  assert.deepEqual(byId.registry.holders, [{ label: "Administrator", holder: `0x${admin}` }, { label: "Publisher", holder: `0x${relayer}` }]);
  assert.deepEqual([byId.registry.status, byId.registry.paused, byId.registry.statusText], ["live", false, "Not paused"]);
  assert.deepEqual([byId.lending.status, byId.lending.paused, byId.lending.statusText], ["live", true, "Paused now"]);
  // The minter could not be read: the demo dollar is unavailable rather than shown with a guess.
  assert.equal(byId.dollar.status, "unavailable");
  assert.deepEqual(byId.dollar.holders[1], { label: "Minter", holder: null });
  // A contract with no key has nothing to read; one that is not pinned is not read either.
  assert.deepEqual([byId.pool.status, byId.pool.holders, byId.pool.paused], ["live", [], null]);
  assert.match(byId.pool.statusText, /No key exists/);
  assert.ok(!calls.some((entry) => entry.startsWith(`${TEST_DEPLOYMENT.pool}:`)));
  assert.equal(byId.indexFactory.status, "not_deployed");
  assert.equal(byId.indexFactory.statusText, NOT_DEPLOYED_MAINNET);
  assert.match(byId.fund.explorerUrl, /sepolia\.basescan\.org\/address\/0x/);
  const body = permissionsBody(states);
  assert.equal(body.deployed, true);
  assert.deepEqual(schemaErrors({ ...body, readAt: new Date().toISOString(), stale: false }, schema), []);
});
