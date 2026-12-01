import { TEST_DEPLOYMENT } from "./fixtures/deployment.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { OPENAPI } from "../app/api/v1/openapi.json/route.ts";
import { schemaErrors } from "./openapi-check.mjs";
import { GET, OPTIONS } from "../app/api/v1/mag7/calls/route.ts";
import { clearReadCache } from "../lib/read-cache.ts";
import { NOT_DEPLOYED, NotDeployedError, notDeployedBody, setTestDeployment, UNDEPLOYED_DEPLOYMENT } from "../lib/deployment.ts";
import { callPrice, normalCdf, YEAR_SECONDS } from "../lib/calls/black-scholes.ts";
import {
  CALL_DESK_SELECTORS, CALL_DESK_TERMS, PREMIUM_TOLERANCE_MICROS, callDeskCalls, callDeskErrorMessage, checkPremium, decodeEpoch, payoffCurve, payoutFor,
  premiumCost, premiumPerShareMicros, premiumYield, readCallDesk, strikeFor, withPremiumSlippage, checkSettlement, firstRecordAtOrAfter, latestRecordAt,
} from "../lib/calls/desk.ts";
import { isCallDeskDeployed } from "../lib/calls/api.ts";

const USD = 1_000_000n;
const DAY = 86_400;
const DESK = "0x00000000000000000000000000000000000f0c77";
const word = (value) => BigInt(value).toString(16).padStart(64, "0");
const words = (...values) => `0x${values.map(word).join("")}`;

test("the desk's strike, premium, cost and payout follow the contract's rounding", () => {
  assert.equal(strikeFor(100n * USD, 200), 102n * USD);
  assert.equal(strikeFor(99_648_746n, 200), 101_641_721n, "rounded up to the micro");
  // The textbook call: S = K = 100, a year, 20% volatility, 5% rate.
  assert.ok(Math.abs(callPrice(100, 100, 1, 0.2, 0.05) - 10.4506) < 1e-3);
  assert.ok(Math.abs(normalCdf(0) - 0.5) < 1e-7 && Math.abs(normalCdf(1.96) - 0.975) < 1e-4);
  assert.equal(callPrice(110, 100, 0, 0.3, 0.04), 10);
  const week = premiumPerShareMicros(100n * USD, 102n * USD, 7 * DAY, CALL_DESK_TERMS);
  assert.ok(week > 800_000n && week < 1_000_000n, `a week 2% out of the money at 30%: ${week}`);
  assert.equal(premiumPerShareMicros(100n * USD, 102n * USD, 0, CALL_DESK_TERMS), 0n);
  assert.equal(premiumPerShareMicros(110n * USD, 102n * USD, 0, CALL_DESK_TERMS), 8n * USD);
  assert.equal(premiumCost(3_333_333n, 881_234n), 2_937_447n, "rounded up");
  assert.equal(premiumCost(USD, 881_234n), 881_234n);
  assert.equal(withPremiumSlippage(1_000_000n), 1_010_001n);
  assert.equal(payoutFor(10n * USD, 102n * USD, 110n * USD), 727_272n, "rounded down");
  assert.equal(payoutFor(10n * USD, 102n * USD, 102n * USD), 0n);
  assert.equal(payoutFor(10n * USD, 102n * USD, 90n * USD), 0n);
});

test("the browser's check of a premium agrees within 2 micros and flags anything further", () => {
  const recomputed = premiumPerShareMicros(100n * USD, 102n * USD, 7 * DAY, CALL_DESK_TERMS);
  assert.equal(PREMIUM_TOLERANCE_MICROS, 2n);
  assert.equal(checkPremium(recomputed + 1n, 100n * USD, 102n * USD, 7 * DAY, CALL_DESK_TERMS).matches, true);
  assert.equal(checkPremium(recomputed + 2n, 100n * USD, 102n * USD, 7 * DAY, CALL_DESK_TERMS).matches, true);
  const off = checkPremium(recomputed + 3n, 100n * USD, 102n * USD, 7 * DAY, CALL_DESK_TERMS);
  assert.deepEqual([off.matches, off.differenceMicros], [false, 3n]);
  // A different volatility than the desk's is a different price.
  assert.equal(checkPremium(recomputed, 100n * USD, 102n * USD, 7 * DAY, { ...CALL_DESK_TERMS, volatility: 0.31 }).matches, false);
});

test("the payoff caps a deposit at the strike plus the premium, and a call loses at most its premium", () => {
  const premium = premiumPerShareMicros(100n * USD, 102n * USD, 7 * DAY, CALL_DESK_TERMS);
  const curve = payoffCurve(100n * USD, 102n * USD, premium);
  assert.equal(curve.length, 41);
  assert.deepEqual([curve[0].navMicros, curve[40].navMicros, curve[20].navMicros], [80n * USD, 120n * USD, 100n * USD]);
  for (const point of curve) {
    assert.ok(point.depositMicros <= 102n * USD + premium);
    assert.ok(point.callMicros >= -premium);
    assert.equal(point.depositMicros + point.callMicros, point.holdMicros, "what the depositor gives up is what the buyer gets");
  }
  assert.equal(curve[40].depositMicros, 102n * USD + premium);
  const yieldNow = premiumYield(premium, 100n * USD);
  assert.ok(Math.abs(yieldNow.week - Number(premium) / 1e8) < 1e-6);
  assert.ok(Math.abs(yieldNow.annualized - yieldNow.week * 365 / 7) < 1e-9);
});

test("an epoch decodes from the 14 words the contract returns", () => {
  const epoch = decodeEpoch(3, words(2, 1_765_000_000, 1_765_604_800, 1_764_999_900, 100n * USD, 102n * USD, 881_234, 40n * USD, 25n * USD, 22_030_850, 110n * USD, 1_765_604_900, 1_765_605_000, 1_818_181));
  assert.deepEqual(epoch, {
    id: 3, status: "settled", startedAt: 1_765_000_000, expiry: 1_765_604_800, startNavEffectiveAt: 1_764_999_900, startNavMicros: 100n * USD, strikeMicros: 102n * USD,
    startPremiumMicros: 881_234n, depositedShares: 40n * USD, soldShares: 25n * USD, premiumsMicros: 22_030_850n, settlementNavMicros: 110n * USD,
    settlementEffectiveAt: 1_765_604_900, settlementSubmittedAt: 1_765_605_000, payoutShares: 1_818_181n,
  });
  assert.throws(() => decodeEpoch(1, words(7, ...Array(13).fill(0))), /invalid/);
  assert.throws(() => decodeEpoch(1, "0x00"), /invalid/);
});

test("desk errors read in plain words, and the fund's own come through", () => {
  const revert = (data) => Object.assign(new Error("execution reverted"), { data });
  assert.equal(callDeskErrorMessage(revert("0x0671dd5e")), "Sales of this epoch's calls have closed. They close a day before expiry.");
  assert.match(callDeskErrorMessage(revert(`0xac235bb4${word(5n * USD)}`)), /more calls than the desk has left/);
  assert.equal(callDeskErrorMessage(revert(`0x220d4d06${word(1)}`)), "The latest NAV record is over an hour old. Orders at the NAV reopen with the next record.");
  assert.equal(callDeskErrorMessage({ code: 4001, message: "User rejected" }), "You cancelled the request in your wallet.");
});

test("while the desk is not deployed, the API answers 503 not_deployed, reads nothing, and no call can be built", async (t) => {
  setTestDeployment(UNDEPLOYED_DEPLOYMENT);
  try {
    clearReadCache();
    t.mock.method(globalThis, "fetch", async () => { throw new Error("nothing is read before the desk is deployed"); });
    assert.equal(isCallDeskDeployed(), false);
    const response = await GET();
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("access-control-allow-origin"), "*");
    assert.deepEqual(await response.json(), notDeployedBody());
    assert.equal((await OPTIONS()).status, 204);
    assert.throws(() => callDeskCalls.deposit(USD), (error) => error instanceof NotDeployedError && error.message === NOT_DEPLOYED);
    assert.equal(globalThis.fetch.mock.callCount(), 0);
  } finally {
    setTestDeployment(TEST_DEPLOYMENT);
  }
  // The fixture's deployment pins no desk either: the page stays in its honest state.
  assert.equal(isCallDeskDeployed(), false);
});

test("once deployed, the API serves the desk as the OpenAPI document describes it, with the premium recomputed beside the contract's", async (t) => {
  setTestDeployment({ ...TEST_DEPLOYMENT, callDesk: DESK });
  clearReadCache();
  const now = 1_765_300_000;
  const live = [1, now - 2 * DAY, now + 5 * DAY, now - 2 * DAY - 60, 100n * USD, 102n * USD, 881_234, 40n * USD, 10n * USD, 8_812_340, 0, 0, 0, 0];
  const settled = [2, now - 9 * DAY, now - 2 * DAY, now - 9 * DAY - 60, 98n * USD, 99_960_000, 863_000, 30n * USD, 30n * USD, 25_890_000, 101n * USD, now - 2 * DAY + 300, now - 2 * DAY + 400, 1_029_702];
  const premium = premiumPerShareMicros(101n * USD, 102n * USD, 5 * DAY, CALL_DESK_TERMS);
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
      case CALL_DESK_SELECTORS.strikeBps: return answer(words(200));
      case CALL_DESK_SELECTORS.volatilityWad: return answer(words(300_000_000_000_000_000n));
      case CALL_DESK_SELECTORS.rateWad: return answer(words(40_000_000_000_000_000n));
      case CALL_DESK_SELECTORS.pendingEpoch: return answer(words(3));
      case CALL_DESK_SELECTORS.lastStartedEpoch: return answer(words(2));
      case CALL_DESK_SELECTORS.epoch: return answer(id === 3 ? words(0, 0, 0, 0, 0, 0, 0, 5n * USD, 0, 0, 0, 0, 0, 0) : id === 2 ? words(...live) : words(...settled));
      case CALL_DESK_SELECTORS.quote: return answer(words(premium, premium, 101n * USD, now - 120));
      default: throw new Error(`unexpected call ${selector}`);
    }
  });
  try {
    // Epoch 2 is live here and epoch 1 settled: the test's epochs are numbered by their position.
    const response = await GET();
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(schemaErrors(body, OPENAPI.paths["/api/v1/mag7/calls"].get.responses[200].content["application/json"].schema), []);
    assert.equal(body.desk.address, DESK);
    assert.deepEqual(body.terms, { ...body.terms, strikeBps: 200, volatility: 0.3, rate: 0.04, epochDays: 7 });
    assert.deepEqual(body.pendingEpoch, { id: 3, depositedSharesMicros: "5000000" });
    assert.equal(body.currentEpoch.status, "live");
    assert.equal(body.currentEpoch.availableSharesMicros, "30000000");
    assert.deepEqual([body.quote.perShareMicros, body.quote.recomputedPerShareMicros, body.quote.recomputationMatches], [premium.toString(), premium.toString(), true]);
    assert.deepEqual(body.history.map(epoch => [epoch.id, epoch.status, epoch.settlement.payoutSharesMicros]), [[1, "settled", "1029702"]]);
    assert.equal(body.stale, false);
  } finally {
    setTestDeployment(TEST_DEPLOYMENT);
    clearReadCache();
  }
});

test("the explainer's terms are the ones the deploy script gives the contract", async () => {
  const { readFile } = await import("node:fs/promises");
  const script = await readFile(new URL("../onchain/scripts/deploy-call-desk.ts", import.meta.url), "utf8");
  assert.match(script, /STRIKE_BPS = 200n;/);
  assert.match(script, /VOLATILITY_WAD = 300_000_000_000_000_000n;/);
  assert.match(script, /RATE_WAD = 40_000_000_000_000_000n;/);
  assert.deepEqual(CALL_DESK_TERMS, { strikeBps: 200, volatility: 0.3, rate: 0.04 });
  assert.equal(YEAR_SECONDS, 365 * DAY);
});

test("the market activity index reads the desk's deposits, calls bought and claims once it is pinned, each under its wallet", async () => {
  const { scanActivity } = await import("../lib/stocks/activity.ts");
  const { CALL_DESK_EVENTS } = await import("../lib/calls/desk.ts");
  setTestDeployment({ ...TEST_DEPLOYMENT, callDesk: DESK });
  try {
    const buyer = `0x${"b".repeat(40)}`;
    const topic = (address) => `0x${"0".repeat(24)}${address.slice(2)}`;
    const log = (index, event, data) => ({
      address: DESK, topics: [event, `0x${word(3)}`, topic(buyer)], data, blockNumber: "0x64", logIndex: `0x${index.toString(16)}`,
      transactionHash: `0x${String(index).repeat(64).slice(0, 64)}`, blockTimestamp: "0x6553f100",
    });
    let asked = null;
    const rpc = async (method, params) => {
      if (method !== "eth_getLogs") throw new Error(method);
      asked = params[0];
      return [
        log(1, CALL_DESK_EVENTS.deposited, words(5n * USD)),
        log(2, CALL_DESK_EVENTS.callsBought, words(2n * USD, 1_750_000n, 101n * USD, 1_700_000_000)),
        log(3, CALL_DESK_EVENTS.claimed, words(4n * USD, 3_500_000n, 0)),
      ];
    };
    const rows = await scanActivity(rpc, 100, 100);
    assert.ok(asked.address.includes(DESK), "the desk's address is read");
    assert.deepEqual(rows.map(row => [row.kind, row.account, row.sharesMicros, row.dollarsMicros]), [
      ["callClaim", buyer, 4n * USD, 3_500_000n], ["callBuy", buyer, 2n * USD, 1_750_000n], ["callDeposit", buyer, 5n * USD, null],
    ]);
    setTestDeployment(TEST_DEPLOYMENT);
    const unpinned = async (method, params) => { asked = params[0]; return []; };
    await scanActivity(unpinned, 100, 100);
    assert.ok(!asked.address.includes(DESK), "nothing is read from an unpinned desk");
  } finally {
    setTestDeployment(TEST_DEPLOYMENT);
  }
});

test("with under one share left to sell the desk is quoted for what is left, and a sold-out epoch says so instead of a revert", async () => {
  setTestDeployment({ ...TEST_DEPLOYMENT, callDesk: DESK });
  const now = 1_765_300_000;
  // The contract's own rule: quote(shares) reverts CapacityExceeded(available) for more than is left (the state of the
  // live desk on 1 Dec 2026: 0.5 MAG7 deposited, 0.1 sold), and InvalidAmount for nothing.
  const deskWith = (sold) => {
    const asked = [];
    const epoch = [1, now - 600, now + 7 * DAY - 600, now - 660, 100_595_314, 102_607_220, 1_200_000, 500_000, sold, 123_456, 0, 0, 0, 0];
    const left = 500_000n - BigInt(sold);
    const rpc = async (method, params) => {
      if (method === "eth_chainId") return "0x14a34";
      if (method === "eth_blockNumber") return "0x100";
      if (method === "eth_getBlockByNumber") return { number: "0x100", timestamp: `0x${now.toString(16)}` };
      const [{ data }] = params;
      const selector = data.slice(0, 10);
      const argument = data.length >= 74 ? BigInt(`0x${data.slice(10, 74)}`) : null;
      switch (selector) {
        case CALL_DESK_SELECTORS.strikeBps: return words(200);
        case CALL_DESK_SELECTORS.volatilityWad: return words(300_000_000_000_000_000n);
        case CALL_DESK_SELECTORS.rateWad: return words(40_000_000_000_000_000n);
        case CALL_DESK_SELECTORS.pendingEpoch: return words(2);
        case CALL_DESK_SELECTORS.lastStartedEpoch: return words(1);
        case CALL_DESK_SELECTORS.epoch: return argument === 1n ? words(...epoch) : words(...epoch.map(() => 0));
        case CALL_DESK_SELECTORS.quote:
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
    const { desk } = await readCallDesk(null, { rpc: some.rpc });
    assert.deepEqual(some.asked, [400_000n], "asked for the 0.4 that is left, not for a whole share");
    assert.deepEqual(desk.quote, { perShareMicros: 1_234_567n, navMicros: 100_600_000n, navEffectiveAt: now - 120 });
    // A buyer's order of any size up to what is left is priced from it.
    assert.equal(premiumCost(250_000n, desk.quote.perShareMicros), 308_642n);

    const none = deskWith(500_000);
    const soldOut = (await readCallDesk(null, { rpc: none.rpc })).desk.quote;
    assert.deepEqual(none.asked, [], "nothing is asked of a sold-out desk");
    assert.equal(soldOut.perShareMicros, null);
    assert.match(soldOut.reason, /^Sold out: every call of this epoch/);
  } finally {
    setTestDeployment(TEST_DEPLOYMENT);
  }
});

test("the settlement record is found from the registry's state within the limits the public Base Sepolia RPC really has", async () => {
  const LIMITS = JSON.parse(readFileSync(new URL("../fixtures/base-tokenized-stocks/base-sepolia-rpc-limits.json", import.meta.url), "utf8"));
  const REGISTRY = "0x6ca0207434e8c97ee3981aba9f47de35245a5760";
  const FLOOR = 65_546_532; // the fund's deployment block, as pinned
  const T0 = 1_796_031_180; // the time of block FLOOR
  const timeOf = (block) => T0 + 2 * (block - FLOOR);
  // A week of records every five minutes from block FLOOR + 40, each published in the block of its own time.
  const records = Array.from({ length: 2_016 }, (_, index) => ({ block: FLOOR + 40 + index * 150, nav: 100_000_000n + BigInt(index) }));
  const latest = records.at(-1).block + 900;
  const asked = [];
  const refuse = (index) => { throw Object.assign(new Error(LIMITS.refusals[index].error.message), { code: LIMITS.refusals[index].error.code }); };
  // The endpoint as the fixture records it: no header under block 52,000,000, no log query over 200 blocks, state at any block.
  const rpc = async (method, params) => {
    asked.push({ method, params });
    if (method === "eth_blockNumber") return `0x${latest.toString(16)}`;
    if (method === "eth_getBlockByNumber") {
      const block = Number(BigInt(params[0]));
      if (block < LIMITS.earliestHeader) refuse(0);
      return { number: params[0], timestamp: `0x${timeOf(block).toString(16)}` };
    }
    if (method === "eth_getLogs") { if (Number(BigInt(params[0].toBlock)) - Number(BigInt(params[0].fromBlock)) >= LIMITS.maxLogRange) refuse(2); return []; }
    if (method !== "eth_call") throw new Error(method);
    assert.equal(params[0].to, REGISTRY);
    assert.equal(params[0].data, LIMITS.served[1].request.params[0].data, "latestNav(MAG7), the call the endpoint was recorded serving");
    const block = Number(BigInt(params[1]));
    const record = records.findLast((entry) => entry.block <= block);
    return record ? words(record.nav, 0, 0xc5n, timeOf(record.block), timeOf(record.block)) : "0x";
  };
  // The real refusals are what the old search ran into.
  assert.match(LIMITS.refusals[0].error.message, /pruned history unavailable: requested 1000, earliest available 52000000/);
  assert.match(LIMITS.refusals[2].error.message, /limited to a 200 range/);

  for (const index of [0, 1, 700, 1_333, 2_015]) {
    asked.length = 0;
    const expiry = timeOf(records[index].block) - 17; // seventeen seconds before that record: it is the first at or after
    const found = await firstRecordAtOrAfter(rpc, REGISTRY, expiry, { floor: FLOOR });
    assert.deepEqual([found.block, found.navMicros, found.effectiveAt], [records[index].block, records[index].nav, timeOf(records[index].block)], `record ${index}`);
    assert.ok(asked.length <= 30, `${asked.length} requests`);
    assert.ok(asked.every((entry) => entry.method !== "eth_getLogs"), "no event scan");
    const blocks = asked.flatMap((entry) => (entry.method === "eth_call" ? [Number(BigInt(entry.params[1]))] : entry.method === "eth_getBlockByNumber" ? [Number(BigInt(entry.params[0]))] : []));
    assert.ok(blocks.every((block) => block >= FLOOR && block <= latest), "nothing is read under the deployment's block");
  }
  // A record at exactly the expiry is the one; a second later it is the next.
  assert.equal((await firstRecordAtOrAfter(rpc, REGISTRY, timeOf(records[10].block), { floor: FLOOR })).block, records[10].block);
  assert.equal((await firstRecordAtOrAfter(rpc, REGISTRY, timeOf(records[10].block) + 1, { floor: FLOOR })).block, records[11].block);
  // No record at or after the expiry yet: null after two requests, and the page says the epoch waits.
  asked.length = 0;
  assert.equal(await firstRecordAtOrAfter(rpc, REGISTRY, timeOf(latest) + 60, { floor: FLOOR }), null);
  assert.equal(asked.length, 2);
  // An expiry before the registry's first record: that first record.
  assert.equal((await firstRecordAtOrAfter(rpc, REGISTRY, T0 - 86_400, { floor: FLOOR })).block, records[0].block);
  // The registry's state as the endpoint served it on 1 Dec 2026 decodes to its seed record.
  const seed = await latestRecordAt(async () => LIMITS.served[1].result, REGISTRY, 65_547_172);
  assert.deepEqual([seed.navMicros, new Date(seed.effectiveAt * 1000).toISOString()], [99_999_993n, "2026-11-30T09:33:02.000Z"]);
  assert.equal(await latestRecordAt(async () => LIMITS.served[2].result, REGISTRY, 1_000), null);

  // The settled-epoch check uses the same search: the epoch's record, or a mismatch when it settled on another.
  setTestDeployment({ ...TEST_DEPLOYMENT, registry: REGISTRY, blocks: { ...TEST_DEPLOYMENT.blocks, fund: FLOOR } });
  try {
    const expiry = timeOf(records[700].block) - 17;
    const epoch = { status: "settled", expiry, settlementEffectiveAt: timeOf(records[700].block), settlementNavMicros: records[700].nav };
    assert.equal((await checkSettlement(epoch, { rpc })).state, "match");
    assert.equal((await checkSettlement({ ...epoch, settlementEffectiveAt: timeOf(records[701].block), settlementNavMicros: records[701].nav }, { rpc })).state, "mismatch");
    assert.equal((await checkSettlement(epoch, { rpc: async () => refuse(0) })).state, "unavailable");
  } finally {
    setTestDeployment(TEST_DEPLOYMENT);
  }
});
