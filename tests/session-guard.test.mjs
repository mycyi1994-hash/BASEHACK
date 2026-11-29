import assert from "node:assert/strict";
import test from "node:test";
import { decodeSessionStatus, guardText, readSessionGuard, SESSION_STATUS_SELECTOR } from "../lib/stocks/session-guard.ts";
import { BASE_MAINNET_DEPLOYMENT, UNDEPLOYED_MAINNET, setTestMainnetDeployment } from "../lib/deployment.ts";
import { GENERATED_BASE_MAINNET } from "../lib/deployment-generated.ts";

const word = (value) => BigInt(value).toString(16).padStart(64, "0");
const GUARD = "0x" + "9".repeat(40);

test("with no session guard pinned on Base, nothing is read or shown", async () => {
  // Pinned only from the generated deployment record (null until `npm run deploy:mainnet-readonly`).
  assert.equal(BASE_MAINNET_DEPLOYMENT.sessionGuard, GENERATED_BASE_MAINNET?.sessionGuard ?? null);
  setTestMainnetDeployment(UNDEPLOYED_MAINNET);
  try {
    assert.equal(await readSessionGuard(() => { throw new Error("no request may be sent"); }), null);
  } finally { setTestMainnetDeployment(null); }
});

test("sessionStatus() is decoded into a state and New York times, and nothing else is accepted", () => {
  const closed = decodeSessionStatus(`0x${word(4)}${word(1796115600)}${word(0)}`);
  assert.deepEqual(closed, { state: "after_close", nextOpenAt: "2026-12-01T09:00:00.000Z", closesAt: null });
  assert.equal(guardText({ ...closed, address: GUARD, readAt: "" }), "The session guard on Base says the session is closed (after 20:00 New York), reopening 2026-12-01T09:00:00.000Z.");
  assert.deepEqual(decodeSessionStatus(`0x${word(5)}${word(0)}${word(0)}`), { state: "calendar_expired", nextOpenAt: null, closesAt: null });
  const early = decodeSessionStatus(`0x${word(6)}${word(1796029200)}${word(0)}`);
  assert.deepEqual(early, { state: "early_close", nextOpenAt: "2026-11-30T09:00:00.000Z", closesAt: null });
  assert.equal(guardText({ ...early, address: GUARD, readAt: "" }), "The session guard on Base says the session is closed (NYSE early close, from 17:00 New York), reopening 2026-11-30T09:00:00.000Z.");
  assert.throws(() => decodeSessionStatus(`0x${word(7)}${word(0)}${word(0)}`), /unknown state/);
  assert.throws(() => decodeSessionStatus("0x"), /unexpected answer/);
});

test("a pinned guard is read from Base mainnet with one batch, and a wrong chain is refused", async () => {
  try {
    setTestMainnetDeployment({ sessionGuard: GUARD });
    const answer = (chainId) => async (_url, init) => {
      const calls = JSON.parse(init.body);
      assert.deepEqual(calls[1].params[0], { to: GUARD, data: SESSION_STATUS_SELECTOR });
      return Response.json(calls.map(({ id, method }) => ({ jsonrpc: "2.0", id, result: method === "eth_chainId" ? chainId : `0x${word(0)}${word(1796029200)}${word(1796086800)}` })));
    };
    const status = await readSessionGuard(answer("0x2105"));
    assert.equal(status.state, "open");
    assert.equal(status.closesAt, "2026-12-01T01:00:00.000Z");
    assert.equal(status.address, GUARD);
    await assert.rejects(readSessionGuard(answer("0x1")), /not Base mainnet/);
    // The second guard (feed hours) is its own pin: nothing is read for it until it is deployed.
    assert.equal(await readSessionGuard(() => { throw new Error("no request may be sent"); }, "feed_hours"), null);
    const FEED_HOURS = "0x" + "8".repeat(40);
    setTestMainnetDeployment({ sessionGuard: GUARD, sessionGuardFeedHours: FEED_HOURS });
    const feedHours = await readSessionGuard(async (_url, init) => {
      const calls = JSON.parse(init.body);
      assert.deepEqual(calls[1].params[0], { to: FEED_HOURS, data: SESSION_STATUS_SELECTOR });
      // Open since Sunday 29 Nov 20:00 New York, until Friday 4 Dec 20:00.
      return Response.json(calls.map(({ id, method }) => ({ jsonrpc: "2.0", id, result: method === "eth_chainId" ? "0x2105" : `0x${word(0)}${word(1796000400)}${word(1796432400)}` })));
    }, "feed_hours");
    assert.deepEqual([feedHours.state, feedHours.nextOpenAt, feedHours.closesAt, feedHours.address], ["open", "2026-11-30T01:00:00.000Z", "2026-12-05T01:00:00.000Z", FEED_HOURS]);
  } finally { setTestMainnetDeployment(null); }
});
