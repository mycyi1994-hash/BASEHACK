import "./fixtures/deployment.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  BLOCKED_COUNTRIES, COUNTRY_HEADER, GEOBLOCK_MESSAGE, UNKNOWN_COUNTRY_POLICY, cloudflareCountry, eligibilityOf, geoblock, isTransactingRequest, mcpCallsTransactingTool, normalizeCountry,
} from "../lib/geoblock.ts";
import { readAttestation, transactState, writeAttestation } from "../lib/attestation.ts";
import { POST as faucet } from "../app/api/faucet/route.ts";
import { POST as mcp, GET as mcpGet } from "../app/mcp/route.ts";
import { GET as eligibility } from "../app/api/eligibility/route.ts";

const ORIGIN = "https://grabit.test";
const TERRITORIES = ["PR", "GU", "VI", "AS", "MP", "UM"];
const rpc = (method, params, id = 1) => ({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) });
const prepare = rpc("tools/call", { name: "prepare_mag7_order", arguments: { side: "buy", amount: 100, wallet: "0x" + "1".repeat(40) } });
/** A request as Cloudflare hands it to the Worker, with its country on `cf`. */
const visitor = (path, { method = "GET", country, header, body } = {}) => {
  const request = new Request(`${ORIGIN}${path}`, { method, headers: { "Content-Type": "application/json", ...(header ? { "CF-IPCountry": header } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  if (country !== undefined) Object.defineProperty(request, "cf", { value: { country } });
  return request;
};

test("the United States and every US territory are blocked; other countries and unknown ones are not", () => {
  assert.deepEqual([...BLOCKED_COUNTRIES].sort(), ["AS", "GU", "MP", "PR", "UM", "US", "VI"]);
  for (const country of ["US", ...TERRITORIES]) {
    const result = eligibilityOf(country);
    assert.deepEqual([result.status, result.canTransact, result.message], ["blocked", false, GEOBLOCK_MESSAGE], country);
  }
  for (const country of ["DE", "KR", "CA", "MX", "GB"]) assert.deepEqual([eligibilityOf(country).status, eligibilityOf(country).canTransact, eligibilityOf(country).attestationRequired], ["allowed", true, true], country);
  // No country (local development, Cloudflare's XX and Tor's T1): the named policy decides, and today it asks for the attestation.
  assert.equal(UNKNOWN_COUNTRY_POLICY, "attestation");
  for (const value of [null, undefined, "", "XX", "T1", "usa", 7]) assert.equal(normalizeCountry(value), null, String(value));
  assert.deepEqual(eligibilityOf(null), { status: "unknown", country: null, canTransact: true, attestationRequired: true, message: null });
});

test("the country comes from request.cf, then the CF-IPCountry header", () => {
  assert.equal(cloudflareCountry(visitor("/", { country: "us" })), "US");
  assert.equal(cloudflareCountry(visitor("/", { header: "PR" })), "PR");
  assert.equal(cloudflareCountry(visitor("/", { country: "DE", header: "US" })), "DE", "Cloudflare's own field wins");
  assert.equal(cloudflareCountry(visitor("/", { header: "XX" })), null);
  assert.equal(cloudflareCountry(visitor("/")), null);
});

test("transacting paths are the faucet, the paper ledger's orders and MCP calls of tools that return transactions", () => {
  assert.equal(isTransactingRequest("POST", "/api/faucet"), true);
  assert.equal(isTransactingRequest("POST", "/api/faucet/"), true);
  assert.equal(isTransactingRequest("POST", "/api/portfolio"), true);
  assert.equal(isTransactingRequest("DELETE", "/api/portfolio"), true);
  assert.equal(isTransactingRequest("POST", "/mcp", JSON.stringify(prepare)), true);
  assert.equal(isTransactingRequest("POST", "/mcp", JSON.stringify([rpc("tools/list"), prepare])), true, "a batch carrying the call");
  for (const [method, path, body] of [["GET", "/api/portfolio"], ["GET", "/mcp"], ["POST", "/mcp", JSON.stringify(rpc("tools/call", { name: "quote_mag7_order", arguments: {} }))], ["POST", "/mcp", JSON.stringify(rpc("tools/list"))], ["POST", "/mcp", "{not json"], ["GET", "/api/v1/mag7"], ["GET", "/api/v1/mag7/dex-gauge"], ["GET", "/api/eligibility"], ["POST", "/api/assistant"], ["GET", "/products/mag7"]]) {
    assert.equal(isTransactingRequest(method, path, body ?? null), false, `${method} ${path} ${body ?? ""}`);
  }
  assert.equal(mcpCallsTransactingTool(null), false);
});

test("the Worker's check answers 451 to transacting requests from the US and its territories, and leaves reads open", async () => {
  for (const country of ["US", ...TERRITORIES]) {
    const blocked = await geoblock(visitor("/api/faucet", { method: "POST", country, body: { address: "0x" + "1".repeat(40) } }));
    assert.equal(blocked?.status, 451, country);
    assert.deepEqual(await blocked.json(), { error: GEOBLOCK_MESSAGE, code: "region_unavailable" });
  }
  assert.equal((await geoblock(visitor("/mcp", { method: "POST", country: "US", body: prepare })))?.status, 451);
  assert.equal((await geoblock(visitor("/api/portfolio", { method: "DELETE", header: "GU", body: {} })))?.status, 451);
  // Read-only pages and APIs from the US are unaffected.
  for (const [path, method, body] of [["/", "GET"], ["/products/mag7", "GET"], ["/api/v1/mag7", "GET"], ["/api/v1/mag7/dex-gauge", "GET"], ["/api/eligibility", "GET"], ["/mcp", "POST", rpc("tools/call", { name: "get_mag7_nav", arguments: {} })], ["/llms.txt", "GET"]]) {
    assert.equal(await geoblock(visitor(path, { method, country: "US", body })), null, path);
  }
  // Elsewhere, and from an unknown country, transacting requests go through to the app.
  assert.equal(await geoblock(visitor("/api/faucet", { method: "POST", country: "DE", body: {} })), null);
  assert.equal(await geoblock(visitor("/api/faucet", { method: "POST", body: {} })), null);
  // The MCP body is read from a clone: the app can still read it.
  const request = visitor("/mcp", { method: "POST", country: "DE", body: prepare });
  assert.equal(await geoblock(request), null);
  assert.deepEqual(await request.json(), prepare);
});

test("the routes refuse the same requests from the country the Worker passes on, and serve eligibility", async () => {
  const from = (country) => ({ [COUNTRY_HEADER]: country });
  const faucetResponse = await faucet(new Request(`${ORIGIN}/api/faucet`, { method: "POST", headers: { "Content-Type": "application/json", ...from("US") }, body: "{}" }));
  assert.equal(faucetResponse.status, 451);
  const mcpResponse = await mcp(new Request(`${ORIGIN}/mcp`, { method: "POST", headers: { "Content-Type": "application/json", ...from("VI") }, body: JSON.stringify(prepare) }));
  assert.equal(mcpResponse.status, 451);
  const listed = await mcp(new Request(`${ORIGIN}/mcp`, { method: "POST", headers: { "Content-Type": "application/json", ...from("US") }, body: JSON.stringify(rpc("tools/list")) }));
  assert.equal(listed.status, 200, "listing the tools is a read");
  assert.notEqual((await mcpGet(new Request(`${ORIGIN}/mcp`, { headers: from("US") }))).status, 451);
  const us = await (await eligibility(new Request(`${ORIGIN}/api/eligibility`, { headers: from("US") }))).json();
  assert.deepEqual([us.status, us.canTransact, us.country], ["blocked", false, "US"]);
  const local = await eligibility(new Request(`${ORIGIN}/api/eligibility`));
  assert.equal(local.headers.get("cache-control"), "no-store");
  const unknown = await local.json();
  assert.deepEqual([unknown.status, unknown.canTransact, unknown.attestationRequired, unknown.attestation], ["unknown", true, true, "I am not a U.S. person and I am not in the United States."]);
  const de = await (await eligibility(new Request(`${ORIGIN}/api/eligibility`, { headers: { "CF-IPCountry": "DE" } }))).json();
  assert.equal(de.status, "allowed");
});

test("the Worker sets the country header itself and checks the geoblock before the app", () => {
  const source = readFileSync(new URL("../worker/index.ts", import.meta.url), "utf8");
  assert.match(source, /headers\.delete\(COUNTRY_HEADER\)/, "a client's own country header is dropped");
  assert.ok(source.indexOf("await geoblock(request, country)") < source.indexOf("handler.fetch(withNonce(request, nonce, country)"), "the 451 comes before the app");
});

test("a wallet attests once before its first transaction; storage failures leave it unattested", () => {
  const allowed = eligibilityOf("DE");
  assert.equal(transactState(null, false), "checking");
  assert.equal(transactState(eligibilityOf("US"), true), "blocked", "an attestation never opens a blocked country");
  assert.equal(transactState(allowed, false), "attest");
  assert.equal(transactState(allowed, true), "ready");
  assert.equal(transactState(eligibilityOf(null), false), "attest");
  const store = new Map();
  const storage = { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) };
  const wallet = "0x" + "A".repeat(40);
  assert.equal(readAttestation(storage, wallet), false);
  assert.equal(writeAttestation(storage, wallet), true);
  assert.equal(readAttestation(storage, wallet.toLowerCase()), true, "kept per address, any case");
  assert.equal(readAttestation(storage, "0x" + "b".repeat(40)), false, "another wallet attests for itself");
  const broken = { getItem: () => { throw new Error("SecurityError"); }, setItem: () => { throw new Error("QuotaExceededError"); } };
  assert.equal(readAttestation(broken, wallet), false);
  assert.equal(writeAttestation(broken, wallet), false);
  assert.equal(readAttestation(storage, ""), false);
});
