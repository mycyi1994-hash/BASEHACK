import "./fixtures/deployment.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { encodeFunctionData } from "viem";
import { TEST_DEPLOYMENT } from "./fixtures/deployment.mjs";
import { UNDEPLOYED_DEPLOYMENT } from "../lib/deployment.ts";
import { fundCalls, poolCalls } from "../lib/stocks/fund.ts";
import { lendingCalls } from "../lib/stocks/lending.ts";
import { encodeBuilderCodes } from "../lib/builder-code.ts";
import { SMART_ACCOUNT_ABI, checkCalls, checkPaymasterRequest, decodeAccountCalls, paymasterLimits, readPaymasterRequest, sponsorPolicy } from "../lib/paymaster/policy.ts";
import { issueTicket, readTicket } from "../lib/paymaster/ticket.ts";
import { proxyPaymaster } from "../lib/paymaster/proxy.ts";
import { isTransactingRequest } from "../lib/geoblock.ts";
import { POST as ticketRoute } from "../app/api/paymaster-ticket/route.ts";
import { POST as proxyRoute } from "../app/api/paymaster/[ticket]/route.ts";

const ACCOUNT = "0x00000000000000000000000000000000000a11ce";
const SECRET = "https://api.developer.coinbase.com/rpc/v1/base-sepolia/test-client-key";
const NOW = new Date("2026-11-30T15:00:00Z");
const MAX = (1n << 256n) - 1n;
const policy = sponsorPolicy(TEST_DEPLOYMENT);

const batch = (calls, suffix = "") => encodeFunctionData({ abi: SMART_ACCOUNT_ABI, functionName: "executeBatch", args: [calls.map(call => ({ target: call.to, value: call.value ?? 0n, data: call.data }))] }) + suffix;
const single = (call) => encodeFunctionData({ abi: SMART_ACCOUNT_ABI, functionName: "execute", args: [call.to, call.value ?? 0n, call.data] });
const userOpRequest = (callData, { method = "pm_getPaymasterStubData", chainId = "0x14a34", sender = ACCOUNT } = {}) => ({
  jsonrpc: "2.0", id: 7, method,
  params: [{ sender, nonce: "0x1", initCode: "0x", callData, callGasLimit: "0x0", verificationGasLimit: "0x0", preVerificationGas: "0x0", maxFeePerGas: "0x0", maxPriorityFeePerGas: "0x0" }, "0x5FF137D4b0FDCD49DcA30c7CF57E578a026d2789", chainId, {}],
});

/** engine_state in memory, answering the two statements the proxy uses. */
function memoryDb() {
  const rows = new Map();
  return {
    rows,
    prepare(query) {
      return { bind: (...values) => ({
        run: async () => { if (/^INSERT/.test(query)) rows.set(values[0], String(Number(rows.get(values[0]) ?? 0) + 1)); return { meta: { changes: 1 } }; },
        first: async () => (rows.has(values[0]) ? { value: rows.get(values[0]) } : null),
      }) };
    },
  };
}

test("the policy sponsors our pinned contracts and the app's selectors, and nothing else", () => {
  const ok = (calls) => checkCalls(decodeAccountCalls(batch(calls)), policy);
  assert.equal(ok([fundCalls.approve(10_000_000n), fundCalls.invest(10_000_000n, 1n)]).ok, true);
  assert.equal(ok([lendingCalls.approveShares(5n), lendingCalls.supplyCollateral(5n)]).ok, true);
  assert.equal(ok([poolCalls.approveDollars(5n), poolCalls.buy(5n, 1n, 1)]).ok, true);
  assert.equal(checkCalls(decodeAccountCalls(single(fundCalls.claim())), policy).ok, true);
  // A contract that is not ours.
  assert.match(ok([{ to: "0x000000000000000000000000000000000000dead", data: fundCalls.claim().data }]).reason, /not sponsored/);
  // Our contract, a function the app never calls (transfer).
  assert.match(ok([{ to: TEST_DEPLOYMENT.dollar, data: `0xa9059cbb${"0".repeat(128)}` }]).reason, /function .* not sponsored/);
  // ETH sent along.
  assert.match(ok([{ ...fundCalls.claim(), value: 1n }]).reason, /send ETH/);
  // An unlimited approval, and an approval to someone else's spender.
  const unlimited = { to: TEST_DEPLOYMENT.dollar, data: `0x095ea7b3${TEST_DEPLOYMENT.fund.slice(2).padStart(64, "0")}${MAX.toString(16)}` };
  assert.match(ok([unlimited]).reason, /Unlimited/);
  const elsewhere = { to: TEST_DEPLOYMENT.dollar, data: `0x095ea7b3${"dead".padStart(64, "0")}${(5n).toString(16).padStart(64, "0")}` };
  assert.match(ok([elsewhere]).reason, /spender/);
  // Nothing is sponsored while nothing is deployed.
  assert.equal(checkCalls(decodeAccountCalls(batch([fundCalls.claim()])), sponsorPolicy(UNDEPLOYED_DEPLOYMENT)).ok, false);
  // Calldata that is not Coinbase Smart Wallet's execute / executeBatch.
  assert.equal(decodeAccountCalls("0xe9ae5c53"), null);
  assert.equal(decodeAccountCalls("not hex"), null);
});

test("the Builder Code suffix after the account's calldata does not change the verdict", () => {
  const suffix = encodeBuilderCodes(["bc_test1234"]).slice(2);
  const calls = decodeAccountCalls(batch([fundCalls.approve(10n), fundCalls.invest(10n, 1n)], suffix));
  assert.equal(calls.length, 2);
  assert.equal(checkCalls(calls, policy).ok, true);
});

test("requests: only the two ERC-7677 methods, Base Sepolia only", () => {
  const callData = batch([fundCalls.claim()]);
  assert.equal(readPaymasterRequest({ jsonrpc: "2.0", id: 1, method: "eth_sendUserOperation", params: [] }), null);
  assert.equal(readPaymasterRequest({ method: "pm_getPaymasterStubData", params: [null] }), null);
  const request = readPaymasterRequest(userOpRequest(callData));
  assert.deepEqual({ ...request, callData: undefined }, { id: 7, method: "pm_getPaymasterStubData", sender: ACCOUNT, callData: undefined, chainId: 84532, final: false });
  assert.equal(checkPaymasterRequest(request, policy).ok, true);
  assert.match(checkPaymasterRequest(readPaymasterRequest(userOpRequest(callData, { chainId: "0x2105" })), policy).reason, /Only Base Sepolia/);
  assert.equal(readPaymasterRequest(userOpRequest(callData, { chainId: 84532 })).chainId, 84532);
});

test("tickets are bound to one wallet and one UTC day", async () => {
  const ticket = await issueTicket(SECRET, ACCOUNT, NOW);
  assert.match(ticket, /^0{35}a11ce-20261130-[0-9a-f]{40}$/);
  assert.equal(await readTicket(SECRET, ticket, NOW), ACCOUNT);
  assert.equal(await readTicket(SECRET, ticket, new Date("2026-12-01T00:00:01Z")), null, "tomorrow");
  assert.equal(await readTicket(`${SECRET}-rotated`, ticket, NOW), null, "another paymaster URL");
  assert.equal(await readTicket(SECRET, ticket.replace("a11ce-", "a11cf-"), NOW), null, "another wallet");
  await assert.rejects(issueTicket(SECRET, "0x1234", NOW));
});

test("the proxy forwards only what passes, counts the wallet's and the site's day, and never returns the CDP URL", async () => {
  const db = memoryDb();
  const ticket = await issueTicket(SECRET, ACCOUNT, NOW);
  const forwarded = [];
  const fetcher = async (url, init) => { forwarded.push({ url, body: JSON.parse(init.body) }); return new Response(JSON.stringify({ jsonrpc: "2.0", id: 7, result: { paymasterAndData: "0x1234" } }), { status: 200 }); };
  const limits = { perWalletPerDay: 2, perSitePerDay: 100, perVisitorPerMinute: 100 };
  const run = (body, overrides = {}) => proxyPaymaster({ paymasterUrl: SECRET, db, ticket, body, visitor: "198.51.100.7", now: NOW, pins: TEST_DEPLOYMENT, limits, fetcher, ...overrides });
  const good = userOpRequest(batch([fundCalls.approve(10_000_000n), fundCalls.invest(10_000_000n, 1n)]));

  const first = await run(good);
  assert.equal(first.status, 200);
  assert.deepEqual(await first.json(), { jsonrpc: "2.0", id: 7, result: { paymasterAndData: "0x1234" } });
  assert.equal(first.headers.get("Access-Control-Allow-Origin"), "*");
  assert.equal(forwarded.length, 1);
  assert.equal(forwarded[0].url, SECRET);
  assert.deepEqual(forwarded[0].body, good);
  // The final request of the same operation is not counted again.
  assert.equal((await run({ ...good, method: "pm_getPaymasterData" })).status, 200);
  assert.equal((await run(good)).status, 200);
  // The third operation today is over the wallet's cap of two.
  const capped = await (await run(good)).json();
  assert.equal(capped.error.code, -32003);
  assert.match(capped.error.message, /used today's sponsored transactions/);
  assert.equal(forwarded.length, 3);

  // Denied by the policy, never forwarded.
  const denied = await (await run(userOpRequest(batch([{ to: "0x000000000000000000000000000000000000dead", data: "0x12345678" }])))).json();
  assert.equal(denied.error.code, -32002);
  // Another wallet's operation with this ticket.
  const stolen = await (await run(userOpRequest(batch([fundCalls.claim()]), { sender: "0x000000000000000000000000000000000000b0b0" }))).json();
  assert.equal(stolen.error.code, -32001);
  // Not configured: 404, and nothing forwarded.
  assert.equal((await run(good, { paymasterUrl: "" })).status, 404);
  // A batch of JSON-RPC requests, and another method.
  assert.equal((await (await run([good])).json()).error.code, -32600);
  assert.equal((await (await run({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] })).json()).error.code, -32601);
  assert.equal(forwarded.length, 3);
  // No response ever carries the CDP URL.
  for (const response of [denied, stolen, capped]) assert.equal(JSON.stringify(response).includes("coinbase.com"), false);
});

test("the proxy rate limits each visitor per minute and caps the site's day", async () => {
  const ticket = await issueTicket(SECRET, ACCOUNT, NOW);
  const fetcher = async () => new Response("{}", { status: 200 });
  const good = userOpRequest(batch([fundCalls.claim()]));
  const db = memoryDb();
  const limits = { perWalletPerDay: 100, perSitePerDay: 100, perVisitorPerMinute: 2 };
  const run = () => proxyPaymaster({ paymasterUrl: SECRET, db, ticket, body: good, visitor: "198.51.100.7", now: NOW, pins: TEST_DEPLOYMENT, limits, fetcher });
  assert.equal((await run()).status, 200);
  assert.equal((await run()).status, 200);
  assert.equal((await run()).status, 429);
  const site = memoryDb();
  const siteRun = () => proxyPaymaster({ paymasterUrl: SECRET, db: site, ticket, body: good, visitor: "198.51.100.7", now: NOW, pins: TEST_DEPLOYMENT, limits: { perWalletPerDay: 100, perSitePerDay: 1, perVisitorPerMinute: 100 }, fetcher });
  assert.equal((await siteRun()).status, 200);
  assert.match((await (await siteRun()).json()).error.message, /run out/);
  assert.deepEqual(paymasterLimits({}), { perWalletPerDay: 20, perSitePerDay: 500, perVisitorPerMinute: 30 });
  assert.equal(paymasterLimits({ PAYMASTER_DAILY_PER_WALLET: "5", PAYMASTER_DAILY_SITE: "x" }).perWalletPerDay, 5);
});

test("the routes: geoblocked (451), same-site and attested tickets, 404 while no paymaster is configured", async () => {
  const ORIGIN = "https://grabit.example";
  assert.equal(isTransactingRequest("POST", "/api/paymaster-ticket"), true);
  assert.equal(isTransactingRequest("POST", `/api/paymaster/abc`), true);
  assert.equal(isTransactingRequest("GET", "/api/paymaster-ticket"), false);
  const body = JSON.stringify({ address: ACCOUNT, attested: true });
  const headers = (country) => ({ "Content-Type": "application/json", "x-grabit-country": country, "x-grabit-attested": "1" });
  assert.equal((await ticketRoute(new Request(`${ORIGIN}/api/paymaster-ticket`, { method: "POST", headers: headers("US"), body }))).status, 451);
  assert.equal((await ticketRoute(new Request(`${ORIGIN}/api/paymaster-ticket`, { method: "POST", headers: { ...headers("DE"), origin: "https://evil.example" }, body }))).status, 403);
  // The test environment has no CDP_PAYMASTER_URL: the capability is not offered.
  const unset = await ticketRoute(new Request(`${ORIGIN}/api/paymaster-ticket`, { method: "POST", headers: headers("DE"), body }));
  assert.equal(unset.status, 404);
  assert.equal((await unset.json()).code, "not_configured");
  assert.equal((await proxyRoute(new Request(`${ORIGIN}/api/paymaster/x`, { method: "POST", headers: headers("PR"), body: "{}" }), { params: Promise.resolve({ ticket: "x" }) })).status, 451);
  assert.equal((await proxyRoute(new Request(`${ORIGIN}/api/paymaster/x`, { method: "POST", headers: headers("DE"), body: "{}" }), { params: Promise.resolve({ ticket: "x" }) })).status, 404);
});

test("with a paymaster configured, a ticket is issued only to an attested visitor", async () => {
  const { env } = await import("cloudflare:workers");
  env.CDP_PAYMASTER_URL = SECRET;
  try {
    const ORIGIN = "https://grabit.example";
    const request = (headers, body) => new Request(`${ORIGIN}/api/paymaster-ticket`, { method: "POST", headers: { "Content-Type": "application/json", "x-grabit-country": "DE", ...headers }, body: JSON.stringify(body) });
    assert.equal((await ticketRoute(request({}, { address: ACCOUNT, attested: true }))).status, 403, "no attestation header");
    assert.equal((await ticketRoute(request({ "x-grabit-attested": "1" }, { address: ACCOUNT }))).status, 403, "not attested");
    assert.equal((await ticketRoute(request({ "x-grabit-attested": "1" }, { address: "0x12", attested: true }))).status, 400);
    const issued = await (await ticketRoute(request({ "x-grabit-attested": "1" }, { address: ACCOUNT, attested: true }))).json();
    assert.match(issued.url, /^https:\/\/grabit\.example\/api\/paymaster\/0{35}a11ce-\d{8}-[0-9a-f]{40}$/);
    assert.equal(issued.url.includes("coinbase"), false);
  } finally {
    delete env.CDP_PAYMASTER_URL;
  }
});
