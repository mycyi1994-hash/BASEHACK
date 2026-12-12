import assert from "node:assert/strict";
import test from "node:test";
import { TEST_DEPLOYMENT } from "./fixtures/deployment.mjs";
import { readSessionBody } from "../lib/stocks/session-api.ts";
import { SESSION_STATUS_SELECTOR } from "../lib/stocks/session-guard.ts";
import { UNDEPLOYED_MAINNET, setTestMainnetDeployment } from "../lib/deployment.ts";
import { OPTIONS } from "../app/api/v1/session/route.ts";
import { GET as openapiGET } from "../app/api/v1/openapi.json/route.ts";
import { mag7Tools } from "../app/mcp/tools.ts";
import { schemaErrors } from "./openapi-check.mjs";

const word = (value) => BigInt(value).toString(16).padStart(64, "0");
const EXTENDED = "0x" + "9".repeat(40);
const FEED_HOURS = "0x" + "8".repeat(40);
// Tuesday 1 Dec 2026 15:00 UTC = 10:00 New York: open in both modes.
const NOW = new Date("2026-12-01T15:00:00Z");
const EXTENDED_ANSWER = `0x${word(0)}${word(1796115600)}${word(1796173200)}`; // opened 04:00, closes 20:00 New York
const noFetch = () => { throw new Error("no request may be sent"); };
const sepolia = (answer) => async (method, params) => {
  assert.equal(method, "eth_call");
  assert.deepEqual(params[0], { to: TEST_DEPLOYMENT.sessionGuard, data: SESSION_STATUS_SELECTOR });
  return answer;
};

test("with no Base mainnet guard, the calendar is computed, the Base guards say not deployed and nothing is read from Base", async () => {
  setTestMainnetDeployment(UNDEPLOYED_MAINNET);
  try {
    const body = await readSessionBody(noFetch, sepolia(EXTENDED_ANSWER), NOW);
    assert.equal(body.at, NOW.toISOString());
    assert.equal(body.calendar.extended.open, true);
    assert.equal(body.calendar.extended.closesAt, "2026-12-02T01:00:00.000Z");
    assert.equal(body.calendar.feed_hours.open, true);
    assert.deepEqual(body.guards.map(guard => [guard.id, guard.status]), [["base-extended", "not_deployed"], ["base-feed-hours", "not_deployed"], ["base-sepolia-extended", "live"]]);
    assert.equal(body.guards[0].reason, "Not deployed on Base yet.");
    assert.equal(body.guards[0].agreesWithCalendar, null);
    const openapi = await (await openapiGET()).json();
    assert.deepEqual(schemaErrors(JSON.parse(JSON.stringify(body)), openapi.paths["/api/v1/session"].get.responses[200].content["application/json"].schema), []);
  } finally { setTestMainnetDeployment(null); }
});

test("pinned guards are read live and compared with the calendar; one that fails is unavailable with a reason and no state", async () => {
  setTestMainnetDeployment({ sessionGuard: EXTENDED, sessionGuardFeedHours: FEED_HOURS });
  try {
    const fetcher = async (_url, init) => {
      const calls = JSON.parse(init.body);
      const to = calls[1].params[0].to;
      if (to === FEED_HOURS) return new Response("down", { status: 502 });
      return Response.json(calls.map(({ id, method }) => ({ jsonrpc: "2.0", id, result: method === "eth_chainId" ? "0x2105" : EXTENDED_ANSWER })));
    };
    const body = await readSessionBody(fetcher, sepolia(`0x${word(1)}${word(1796115600)}${word(0)}`), NOW);
    const [extended, feedHours, testnet] = body.guards;
    assert.deepEqual([extended.status, extended.state, extended.address, extended.closesAt], ["live", "open", EXTENDED, "2026-12-02T01:00:00.000Z"]);
    assert.equal(typeof extended.agreesWithCalendar, "boolean");
    assert.deepEqual([feedHours.status, feedHours.state, feedHours.reason], ["unavailable", null, "The contract could not be read from Base just now."]);
    // A guard answering "weekend" on a Tuesday disagrees with the calendar, and the body says so.
    assert.deepEqual([testnet.status, testnet.state, testnet.agreesWithCalendar], ["live", "weekend", false]);
  } finally { setTestMainnetDeployment(null); }
});

test("the session API allows any origin, and the MCP tool get_session_status is listed read-only", async () => {
  const options = OPTIONS();
  assert.equal(options.status, 204);
  assert.equal(options.headers.get("access-control-allow-origin"), "*");
  const tool = mag7Tools("https://grabit.test").find(entry => entry.name === "get_session_status");
  assert.ok(tool, "get_session_status is a tool");
  assert.deepEqual(tool.inputSchema, { type: "object", properties: {}, additionalProperties: false });
  assert.match(tool.description, /not deployed says so/);
});
