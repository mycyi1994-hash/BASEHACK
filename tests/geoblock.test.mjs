import "./fixtures/deployment.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import { devCountryDefine } from "../build/dev-country.ts";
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

test("transacting paths are the faucet and MCP calls of tools that return transactions", () => {
  assert.equal(isTransactingRequest("POST", "/api/faucet"), true);
  assert.equal(isTransactingRequest("POST", "/api/faucet/"), true);
  // The retired paper ledger's routes are gone, and nothing at their path transacts.
  assert.equal(isTransactingRequest("POST", "/api/portfolio"), false);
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
  assert.equal((await geoblock(visitor("/api/faucet", { method: "POST", header: "GU", body: {} })))?.status, 451);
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

// ── DEV_COUNTRY_OVERRIDE: the dev server's country for local QA, and nothing a deployed Worker can be given ──

test("the dev country override is a compile-time constant that every build sets to nothing", () => {
  // Only the dev server (`vite serve`) may carry one, and only a two-letter country.
  assert.equal(devCountryDefine("serve", { DEV_COUNTRY_OVERRIDE: "kr" }), "KR");
  assert.equal(devCountryDefine("serve", {}), "");
  for (const value of ["", "K", "KOR", "K1", "US;", "../x"]) assert.equal(devCountryDefine("serve", { DEV_COUNTRY_OVERRIDE: value }), "", value);
  // A build compiles the empty string whatever its environment holds.
  for (const command of ["build", "preview", "", "SERVE"]) assert.equal(devCountryDefine(command, { DEV_COUNTRY_OVERRIDE: "KR" }), "", command);
  // vite.config.ts hands that function the command, and the Worker reads the constant, never `env`.
  const config = readFileSync(new URL("../vite.config.ts", import.meta.url), "utf8");
  assert.match(config, /define: \{ __DEV_COUNTRY_OVERRIDE__: JSON\.stringify\(devCountryDefine\(command, process\.env\)\) \}/);
  assert.doesNotMatch(config.slice(config.indexOf("vars: {"), config.indexOf("d1_databases")), /DEV_COUNTRY/, "it is not a Worker variable");
  const worker = readFileSync(new URL("../worker/index.ts", import.meta.url), "utf8");
  assert.match(worker, /const country = DEV_COUNTRY \?\? cloudflareCountry\(request\);/);
  assert.doesNotMatch(worker, /env\.DEV_COUNTRY|env\[["']DEV_COUNTRY/, "the Worker never reads a country from its environment");
});

test("the built Worker carries no country override and ignores one in its environment, its headers and its URL", async () => {
  // Nothing of it is left in the server bundle: the constant compiled to the empty string and the branch went with it.
  const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(new URL(`${entry.name}/`, dir)) : [new URL(entry.name, dir)]));
  const bundle = walk(new URL("../dist/server/", import.meta.url)).filter((file) => /\.(m?js|json)$/.test(file.pathname));
  assert.ok(bundle.length > 0, "the build was made");
  for (const file of bundle) assert.doesNotMatch(readFileSync(file, "utf8"), /DEV_COUNTRY_OVERRIDE/, file.pathname);

  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("test", `geoblock-${process.pid}-${Date.now()}`);
  const { default: worker } = await import(workerUrl.href);
  // A production Worker given the override every way a deployment could: a var, a secret, a header, a query.
  const env = { ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) }, DEV_COUNTRY_OVERRIDE: "KR", __DEV_COUNTRY_OVERRIDE__: "KR" };
  const context = { waitUntil() {}, passThroughOnException() {} };
  const from = (path, init = {}) => worker.fetch(new Request(`http://localhost${path}`, { ...init, headers: { "CF-IPCountry": "US", "x-grabit-country": "KR", "DEV_COUNTRY_OVERRIDE": "KR", ...(init.headers ?? {}) } }), env, context);
  globalThis.__DEV_COUNTRY_OVERRIDE__ = "KR";
  try {
    const faucet = await from("/api/faucet?DEV_COUNTRY_OVERRIDE=KR", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ address: `0x${"1".repeat(40)}` }) });
    assert.equal(faucet.status, 451);
    assert.equal((await faucet.json()).code, "region_unavailable");
    const quote = await from("/api/one-click/quote", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ target: { kind: "mag7" }, usd: 10, intent: "preview" }) });
    assert.equal(quote.status, 451);
    const eligible = await (await from("/api/eligibility")).json();
    assert.deepEqual([eligible.status, eligible.country, eligible.canTransact], ["blocked", "US", false]);
  } finally {
    delete globalThis.__DEV_COUNTRY_OVERRIDE__;
  }
});
