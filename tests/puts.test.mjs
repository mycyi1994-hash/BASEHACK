import { TEST_DEPLOYMENT } from "./fixtures/deployment.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { OPENAPI } from "../app/api/v1/openapi.json/route.ts";
import { schemaErrors } from "./openapi-check.mjs";
import { GET, OPTIONS } from "../app/api/v1/mag7/puts/route.ts";
import { clearReadCache } from "../lib/read-cache.ts";
import { NOT_DEPLOYED, NotDeployedError, notDeployedBody, setTestDeployment, UNDEPLOYED_DEPLOYMENT } from "../lib/deployment.ts";
import { callPrice, putPrice } from "../lib/calls/black-scholes.ts";
import { withPremiumSlippage } from "../lib/calls/desk.ts";
import {
  PUT_DESK_SELECTORS, PUT_DESK_TERMS, PUT_PREMIUM_TOLERANCE_MICROS, capacityFor, checkPutPremium, collateralFor, decodePutEpoch, putDeskCalls, putDeskErrorMessage,
  putPayoffCurve, putPayoutFor, putPremiumCost, readPutDesk, putPremiumPerShareMicros, putPremiumYield, putReserveFor, putStrikeFor,
} from "../lib/puts/desk.ts";
import { isPutDeskDeployed } from "../lib/puts/api.ts";

const USD = 1_000_000n;
const DAY = 86_400;
const DESK = "0x00000000000000000000000000000000000f0c88";
const word = (value) => BigInt(value).toString(16).padStart(64, "0");
const words = (...values) => `0x${values.map(word).join("")}`;

test("the put desk's strike, capacity, premium, cost and payout follow the contract's rounding", () => {
  assert.equal(putStrikeFor(100n * USD, 200), 98n * USD);
  assert.equal(putStrikeFor(99_648_747n, 200), 97_655_772n, "rounded down to the micro");
  // $4,000 secures puts on 40.816326 MAG7 at $98, and those can pay at most $3,999.999948.
  assert.equal(capacityFor(4_000n * USD, 98n * USD), 40_816_326n);
  assert.ok(40_816_326n * 98n * USD <= 4_000n * USD * USD);
  assert.equal(capacityFor(97n, 98n * USD), 0n);
  assert.equal(collateralFor(40_816_326n, 98n * USD), 3_999_999_948n, "rounded up");
  // The textbook put: S = K = 100, a year, 20% volatility, 5% rate (put–call parity from 10.4506).
  assert.ok(Math.abs(putPrice(100, 100, 1, 0.2, 0.05) - 5.5735) < 1e-3);
  assert.ok(Math.abs(callPrice(100, 98, 0.1, 0.3, 0.04) - putPrice(100, 98, 0.1, 0.3, 0.04) - (100 - 98 * Math.exp(-0.004))) < 1e-9, "put–call parity");
  assert.equal(putPrice(90, 100, 0, 0.3, 0.04), 10);
  const week = putPremiumPerShareMicros(100n * USD, 98n * USD, 7 * DAY, PUT_DESK_TERMS);
  assert.ok(week > 500_000n && week < 900_000n, `a week 2% out of the money at 30%: ${week}`);
  assert.equal(putPremiumPerShareMicros(100n * USD, 98n * USD, 0, PUT_DESK_TERMS), 0n);
  assert.equal(putPremiumPerShareMicros(90n * USD, 98n * USD, 0, PUT_DESK_TERMS), 8n * USD);
  assert.equal(putPremiumCost(3_333_333n, 712_345n), 2_374_484n, "rounded up");
  assert.equal(withPremiumSlippage(1_000_000n), 1_010_001n);
  assert.equal(putPayoutFor(10n * USD, 98n * USD, 90n * USD), 80n * USD);
  assert.equal(putPayoutFor(3_333_333n, 98n * USD, 97_500_001n), 1_666_663n, "rounded down");
  assert.equal(putPayoutFor(10n * USD, 98n * USD, 98n * USD), 0n);
  assert.equal(putPayoutFor(10n * USD, 98n * USD, 110n * USD), 0n);
  // The buyers' reserve never exceeds the collateral.
  assert.equal(putReserveFor(40_816_326n, 98n * USD, 1n, 4_000n * USD), putPayoutFor(40_816_326n, 98n * USD, 1n));
  assert.equal(putReserveFor(50n * USD, 98n * USD, 1n, 4_000n * USD), 4_000n * USD);
});

test("the browser's check of a put premium agrees within 2 micros and flags anything further", () => {
  const recomputed = putPremiumPerShareMicros(100n * USD, 98n * USD, 7 * DAY, PUT_DESK_TERMS);
  assert.equal(PUT_PREMIUM_TOLERANCE_MICROS, 2n);
  assert.equal(checkPutPremium(recomputed + 2n, 100n * USD, 98n * USD, 7 * DAY, PUT_DESK_TERMS).matches, true);
  const off = checkPutPremium(recomputed + 3n, 100n * USD, 98n * USD, 7 * DAY, PUT_DESK_TERMS);
  assert.deepEqual([off.matches, off.differenceMicros], [false, 3n]);
  assert.equal(checkPutPremium(recomputed, 100n * USD, 98n * USD, 7 * DAY, { ...PUT_DESK_TERMS, volatility: 0.31 }).matches, false);
});

test("the put payoff: a writer earns at most the premium, a buyer loses at most it, and one's loss is the other's gain", () => {
  const premium = putPremiumPerShareMicros(100n * USD, 98n * USD, 7 * DAY, PUT_DESK_TERMS);
  const curve = putPayoffCurve(100n * USD, 98n * USD, premium);
  assert.equal(curve.length, 41);
  assert.deepEqual([curve[0].navMicros, curve[40].navMicros, curve[20].navMicros], [80n * USD, 120n * USD, 100n * USD]);
  for (const point of curve) {
    assert.ok(point.writeMicros <= premium);
    assert.ok(point.putMicros >= -premium);
    assert.equal(point.writeMicros + point.putMicros, 0n, "what the writer pays is what the buyer gets");
  }
  assert.equal(curve[0].writeMicros, premium - 18n * USD);
  assert.equal(curve[40].writeMicros, premium);
  const yieldNow = putPremiumYield(premium, 98n * USD);
  assert.ok(Math.abs(yieldNow.week - Number(premium) / 98e6) < 1e-6);
});

test("a put epoch decodes from the 15 words the contract returns", () => {
  const epoch = decodePutEpoch(3, words(2, 1_765_000_000, 1_765_604_800, 1_764_999_900, 100n * USD, 98n * USD, 712_345, 4_000n * USD, 40_816_326, 30n * USD, 21_370_350, 93n * USD, 1_765_604_900, 1_765_605_000, 150n * USD));
  assert.deepEqual(epoch, {
    id: 3, status: "settled", startedAt: 1_765_000_000, expiry: 1_765_604_800, startNavEffectiveAt: 1_764_999_900, startNavMicros: 100n * USD, strikeMicros: 98n * USD,
    startPremiumMicros: 712_345n, collateralMicros: 4_000n * USD, capacityShares: 40_816_326n, soldShares: 30n * USD, premiumsMicros: 21_370_350n, settlementNavMicros: 93n * USD,
    settlementEffectiveAt: 1_765_604_900, settlementSubmittedAt: 1_765_605_000, payoutMicros: 150n * USD,
  });
  assert.throws(() => decodePutEpoch(1, words(7, ...Array(14).fill(0))), /invalid/);
  assert.throws(() => decodePutEpoch(1, words(...Array(14).fill(0))), /invalid/);
});

test("put desk errors read in plain words, and the fund's own come through", () => {
  const revert = (data) => Object.assign(new Error("execution reverted"), { data });
  assert.equal(putDeskErrorMessage(revert("0x0671dd5e")), "Sales of this epoch's puts have closed. They close a day before expiry.");
  assert.match(putDeskErrorMessage(revert(`0xac235bb4${word(5n * USD)}`)), /more puts than the collateral secures/);
  assert.match(putDeskErrorMessage(revert("0xe5d71902")), /does not secure a put/);
  assert.equal(putDeskErrorMessage(revert(`0x220d4d06${word(1)}`)), "The latest NAV record is over an hour old. Orders at the NAV reopen with the next record.");
  assert.equal(putDeskErrorMessage({ code: 4001, message: "User rejected" }), "You cancelled the request in your wallet.");
});

test("while the put desk is not deployed, the API answers 503 not_deployed, reads nothing, and no call can be built", async (t) => {
  setTestDeployment(UNDEPLOYED_DEPLOYMENT);
  try {
    clearReadCache();
    t.mock.method(globalThis, "fetch", async () => { throw new Error("nothing is read before the desk is deployed"); });
    assert.equal(isPutDeskDeployed(), false);
    const response = await GET();
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("access-control-allow-origin"), "*");
    assert.deepEqual(await response.json(), notDeployedBody());
    assert.equal((await OPTIONS()).status, 204);
    assert.throws(() => putDeskCalls.deposit(USD), (error) => error instanceof NotDeployedError && error.message === NOT_DEPLOYED);
    assert.throws(() => putDeskCalls.approveDollars(USD), (error) => error instanceof NotDeployedError);
    assert.equal(globalThis.fetch.mock.callCount(), 0);
  } finally {
    setTestDeployment(TEST_DEPLOYMENT);
  }
  assert.equal(isPutDeskDeployed(), false);
});

test("once deployed, the puts API serves the desk as the OpenAPI document describes it, with the premium recomputed beside the contract's", async (t) => {
  setTestDeployment({ ...TEST_DEPLOYMENT, putDesk: DESK });
  clearReadCache();
  const now = 1_765_300_000;
  const live = [1, now - 2 * DAY, now + 5 * DAY, now - 2 * DAY - 60, 100n * USD, 98n * USD, 712_345, 4_000n * USD, 40_816_326, 10n * USD, 7_123_450, 0, 0, 0, 0];
  const settled = [2, now - 9 * DAY, now - 2 * DAY, now - 9 * DAY - 60, 100n * USD, 98n * USD, 712_000, 1_000n * USD, 10_204_081, 10n * USD, 7_120_000, 93n * USD, now - 2 * DAY + 300, now - 2 * DAY + 400, 50n * USD];
  const premium = putPremiumPerShareMicros(99n * USD, 98n * USD, 5 * DAY, PUT_DESK_TERMS);
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    const body = JSON.parse(init.body);
    const answer = (result) => Response.json({ jsonrpc: "2.0", id: body.id, result });
    if (body.method === "eth_chainId") return answer("0x14a34");
    if (body.method === "eth_blockNumber") return answer("0x100");
    if (body.method === "eth_getBlockByNumber") return answer({ number: "0x100", timestamp: `0x${now.toString(16)}` });
    if (body.method !== "eth_call") throw new Error(body.method);
    const [{ to, data }] = body.params;
    assert.equal(to, DESK);
    const selector = data.slice(0, 10);
    const id = data.length >= 74 ? Number(BigInt(`0x${data.slice(10, 74)}`)) : null;
    switch (selector) {
      case PUT_DESK_SELECTORS.strikeBps: return answer(words(200));
      case PUT_DESK_SELECTORS.volatilityWad: return answer(words(300_000_000_000_000_000n));
      case PUT_DESK_SELECTORS.rateWad: return answer(words(40_000_000_000_000_000n));
      case PUT_DESK_SELECTORS.pendingEpoch: return answer(words(3));
      case PUT_DESK_SELECTORS.lastStartedEpoch: return answer(words(2));
      case PUT_DESK_SELECTORS.epoch: return answer(id === 3 ? words(0, 0, 0, 0, 0, 0, 0, 500n * USD, 0, 0, 0, 0, 0, 0, 0) : id === 2 ? words(...live) : words(...settled));
      case PUT_DESK_SELECTORS.quote: return answer(words(premium, premium, 99n * USD, now - 120));
      default: throw new Error(`unexpected call ${selector}`);
    }
  });
  try {
    const response = await GET();
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(schemaErrors(body, OPENAPI.paths["/api/v1/mag7/puts"].get.responses[200].content["application/json"].schema), []);
    assert.equal(body.desk.address, DESK);
    assert.deepEqual(body.terms, { ...body.terms, strikeBps: 200, volatility: 0.3, rate: 0.04, epochDays: 7 });
    assert.deepEqual(body.pendingEpoch, { id: 3, collateralMicros: "500000000" });
    assert.equal(body.currentEpoch.status, "live");
    assert.deepEqual([body.currentEpoch.capacitySharesMicros, body.currentEpoch.availableSharesMicros], ["40816326", "30816326"]);
    assert.deepEqual([body.quote.perShareMicros, body.quote.recomputedPerShareMicros, body.quote.recomputationMatches], [premium.toString(), premium.toString(), true]);
    assert.deepEqual(body.history.map(epoch => [epoch.id, epoch.status, epoch.settlement.payoutMicros]), [[1, "settled", "50000000"]]);
    assert.equal(body.stale, false);
  } finally {
    setTestDeployment(TEST_DEPLOYMENT);
    clearReadCache();
  }
});

test("the put explainer's terms are the ones the deploy stack gives the contract", async () => {
  const { readFile } = await import("node:fs/promises");
  const stack = await readFile(new URL("../onchain/scripts/_stack.ts", import.meta.url), "utf8");
  assert.match(stack, /PUT_DESK_TERMS = \{ strikeBps: 200n, volatilityWad: 300_000_000_000_000_000n, rateWad: 40_000_000_000_000_000n \}/);
  assert.deepEqual(PUT_DESK_TERMS, { strikeBps: 200, volatility: 0.3, rate: 0.04 });
});

test("the market activity index reads the put desk's deposits, puts bought and claims once it is pinned, apart from the call desk's", async () => {
  const { scanActivity } = await import("../lib/stocks/activity.ts");
  const { PUT_DESK_EVENTS } = await import("../lib/puts/desk.ts");
  const CALLS = "0x00000000000000000000000000000000000f0c77";
  setTestDeployment({ ...TEST_DEPLOYMENT, putDesk: DESK, callDesk: CALLS });
  try {
    const writer = `0x${"c".repeat(40)}`;
    const topic = (address) => `0x${"0".repeat(24)}${address.slice(2)}`;
    const log = (index, event, data, address = DESK) => ({
      address, topics: [event, `0x${word(1)}`, topic(writer)], data, blockNumber: "0x64", logIndex: `0x${index.toString(16)}`,
      transactionHash: `0x${String(index).repeat(64).slice(0, 64)}`, blockTimestamp: "0x6553f100",
    });
    let asked = null;
    const rpc = async (method, params) => {
      if (method !== "eth_getLogs") throw new Error(method);
      asked = params[0];
      return [
        log(1, PUT_DESK_EVENTS.deposited, words(500n * USD)),
        log(2, PUT_DESK_EVENTS.putsBought, words(2n * USD, 1_420_000n, 99n * USD, 1_700_000_000)),
        log(3, PUT_DESK_EVENTS.claimed, words(450n * USD, 3_500_000n, 0)),
        // The same Deposited topic from the call desk is a call deposit of MAG7.
        log(4, PUT_DESK_EVENTS.deposited, words(5n * USD), CALLS),
      ];
    };
    const rows = await scanActivity(rpc, 100, 100);
    assert.ok(asked.address.includes(DESK), "the put desk's address is read");
    assert.deepEqual(rows.map(row => [row.kind, row.account, row.sharesMicros, row.dollarsMicros]), [
      ["callDeposit", writer, 5n * USD, null], ["putClaim", writer, null, 453_500_000n], ["putBuy", writer, 2n * USD, 1_420_000n], ["putDeposit", writer, null, 500n * USD],
    ]);
    setTestDeployment(TEST_DEPLOYMENT);
    const unpinned = async (method, params) => { asked = params[0]; return []; };
    await scanActivity(unpinned, 100, 100);
    assert.ok(!asked.address.includes(DESK), "nothing is read from an unpinned desk");
  } finally {
    setTestDeployment(TEST_DEPLOYMENT);
  }
});

test("usage counts the put desk's actions and premiums apart from the call desk's, by wallets outside the team's", async () => {
  const { EMPTY_USAGE, addUsage, summarizeUsage } = await import("../lib/stocks/usage.ts");
  const admin = `0x${"a".repeat(40)}`;
  const wallet = (n) => `0x${String(n).repeat(40)}`;
  const row = (block, account, kind, dollars) => ({ kind, hash: `0x${String(block).repeat(64)}`, block, logIndex: 0, at: `2026-12-0${block % 9}T15:00:00.000Z`, account, dollarsMicros: dollars, sharesMicros: null, navMicros: null, dollarsOutMicros: null, boughtInPool: null, borrower: null });
  const rows = [row(5, wallet(7), "putClaim", 10n * USD), row(4, wallet(7), "putBuy", 1_500_000n), row(3, admin, "putBuy", 2_000_000n), row(2, wallet(8), "putDeposit", 500n * USD), row(1, wallet(9), "callBuy", 900_000n)];
  const usage = addUsage(EMPTY_USAGE, rows, 10, { [admin]: "administrator" });
  assert.deepEqual(usage.putDesk, { wallets: { [wallet(8)]: 1, [wallet(7)]: 2 }, premiumsMicros: "1500000" });
  const summary = summarizeUsage(usage, Date.parse("2026-12-10T00:00:00Z"), { [admin]: "administrator" });
  assert.deepEqual(summary.putDesk, { actions: 4, outsideActions: 3, wallets: 2, putsBought: 1, premiumsMicros: "1500000" });
  assert.deepEqual(summary.callDesk, { actions: 1, outsideActions: 1, wallets: 1, callsBought: 1, premiumsMicros: "900000" });
  // Usage stored before the put desk was indexed has no putDesk, and still summarizes.
  assert.deepEqual(summarizeUsage({ ...EMPTY_USAGE }, 0).putDesk, { actions: 0, outsideActions: 0, wallets: 0, putsBought: 0, premiumsMicros: "0" });
});

test("with under one share left to sell the desk is quoted for what is left, and a sold-out epoch says so instead of a revert", async () => {
  setTestDeployment({ ...TEST_DEPLOYMENT, putDesk: DESK });
  const now = 1_765_300_000;
  // The contract's own rule: quote(shares) reverts CapacityExceeded(available) for more than is left (the state of the
  // live desk on 1 Dec 2026: 0.5 MAG7 of capacity, 0.1 sold), and InvalidAmount for nothing.
  const deskWith = (sold) => {
    const asked = [];
    const epoch = [1, now - 600, now + 7 * DAY - 600, now - 660, 100_595_314, 98_583_406, 1_200_000, 49_291_703, 500_000, sold, 123_456, 0, 0, 0, 0];
    const left = 500_000n - BigInt(sold);
    const rpc = async (method, params) => {
      if (method === "eth_chainId") return "0x14a34";
      if (method === "eth_blockNumber") return "0x100";
      if (method === "eth_getBlockByNumber") return { number: "0x100", timestamp: `0x${now.toString(16)}` };
      const [{ data }] = params;
      const selector = data.slice(0, 10);
      const argument = data.length >= 74 ? BigInt(`0x${data.slice(10, 74)}`) : null;
      switch (selector) {
        case PUT_DESK_SELECTORS.strikeBps: return words(200);
        case PUT_DESK_SELECTORS.volatilityWad: return words(300_000_000_000_000_000n);
        case PUT_DESK_SELECTORS.rateWad: return words(40_000_000_000_000_000n);
        case PUT_DESK_SELECTORS.pendingEpoch: return words(2);
        case PUT_DESK_SELECTORS.lastStartedEpoch: return words(1);
        case PUT_DESK_SELECTORS.epoch: return argument === 1n ? words(...epoch) : words(...epoch.map(() => 0));
        case PUT_DESK_SELECTORS.quote:
          asked.push(argument);
          if (argument === 0n) throw Object.assign(new Error("execution reverted"), { data: "0x2c5211c6" });
          if (argument > left) throw Object.assign(new Error("execution reverted"), { data: `0xac235bb4${word(left)}` });
          return words(1_234_567, (argument * 1_234_567n + 999_999n) / 1_000_000n, 100_600_000, now - 120);
        default: throw new Error(`unexpected call ${selector}`);
      }
    };
    return { rpc, asked };
  };
  try {
    const some = deskWith(100_000);
    const { desk } = await readPutDesk(null, { rpc: some.rpc });
    assert.deepEqual(some.asked, [400_000n], "asked for the 0.4 that is left, not for a whole share");
    assert.deepEqual(desk.quote, { perShareMicros: 1_234_567n, navMicros: 100_600_000n, navEffectiveAt: now - 120 });
    // A buyer's order of any size up to what is left is priced from it.
    assert.equal(putPremiumCost(250_000n, desk.quote.perShareMicros), 308_642n);

    const none = deskWith(500_000);
    const soldOut = (await readPutDesk(null, { rpc: none.rpc })).desk.quote;
    assert.deepEqual(none.asked, [], "nothing is asked of a sold-out desk");
    assert.equal(soldOut.perShareMicros, null);
    assert.match(soldOut.reason, /^Sold out: every put the collateral secures/);
  } finally {
    setTestDeployment(TEST_DEPLOYMENT);
  }
});
