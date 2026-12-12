// Compliance copy checks (Official Rules §6 and the FAQ; docs/COMPLIANCE.md lists what was audited).
// Public copy must not imply an affiliation, shareholder rights, a real-money product or a promised
// return, every page carries the "Not an offer" note, and every wallet transaction passes the geoblock.
import "./fixtures/sepolia-head.mjs";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";
import { MCP_INSTRUCTIONS } from "../lib/mcp/server.ts";
import { mag7Tools } from "../app/mcp/tools.ts";
import { OPENAPI } from "../app/api/v1/openapi.json/route.ts";
import { applyBuiltVars, withVar } from "./built-vars.mjs";

// Pages render with the vars the build pins, so the scans read what the deployed Worker serves: the
// one-click basket buy is on there (the owner's decision of 29 Nov 2026). The scan runs again with it off.
applyBuiltVars();

async function render(pathname) {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}-compliance-${pathname}`);
  const { default: worker } = await import(workerUrl.href);
  return worker.fetch(
    new Request(`http://localhost${pathname}`, { headers: { accept: "text/html" } }),
    { ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) } },
    { waitUntil() {}, passThroughOnException() {} },
  );
}
// What a reader sees: text without tags or scripts, entities and typographic quotes made plain.
const text = html => html
  .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "").replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "")
  .replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;|’/g, "'").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/\s+/g, " ");

const PAGES = ["/", "/weekend", "/primitives", "/start", "/products/mag7", "/products/mag7/transparency", "/pools", "/borrow", "/options", "/options/puts", "/indexes", "/portfolio", "/methodology", "/limitations", "/permissions", "/developers", "/issuers", "/status"];
const COMPANIES = "coinbase|base|chainlink|aerodrome|uniswap|apple|microsoft|nvidia|amazon|meta|tesla|alphabet|google";

/** Phrases public copy must never contain. Each is a claim the Rules or the FAQ forbid. */
// A claim that follows a negation in the same sentence ("not affiliated with, endorsed by or sponsored
// by Coinbase") is the disclaimer, not the claim.
const UNNEGATED = String.raw`(?<!\b(?:not|no|nor|never|neither|without)\b[^.;]{0,60})`;
const BANNED = [
  [new RegExp(`${UNNEGATED}\\b(partnered|in partnership|partnering|affiliated) with (${COMPANIES})\\b`, "i"), "a partnership"],
  [new RegExp(`${UNNEGATED}\\b(${COMPANIES})('s)? (official )?partner\\b`, "i"), "a partnership"],
  [new RegExp(`${UNNEGATED}\\b(powered|backed|sponsored|endorsed) by (${COMPANIES})\\b`, "i"), "an affiliation"],
  [new RegExp(`\\bofficial (${COMPANIES}) (product|app|fund|partner)`, "i"), "an affiliation"],
  [/\b(get|gets|give|gives|grant|grants|with|include|includes|carry|carries|have|has) (full )?(voting|shareholder) rights\b|\bright to vote\b/i, "shareholder rights"],
  [/\b(receive|earn|get|paid) (cash )?dividends\b|\bcash dividends\b/i, "dividends"],
  [/\b(own|owns|ownership of) (the )?(underlying|real) (shares|stocks)\b/i, "a claim on the shares"],
  [/\bguaranteed? (return|yield|profit|income)s?\b|\breturns? (are )?guaranteed\b|\brisk[- ]free\b|\bpassive income\b/i, "a promised return"],
  [/\b(real|actual) money (product|fund|investment)\b|\binvest real money\b/i, "a real-money product"],
  [/\b(registered|regulated) (fund|security|investment product)\b/i, "a regulated offering"],
  // An annualised premium or fee shown as what a deposit earns reads as a promised yield.
  [/\ba year if every (week|day|epoch) paid the same\b|\bif every week paid the same\b/i, "an annualised yield"],
  [/\b(fee|premium|call|option)s? (APR|APY)\b|\b(APR|APY) (on|from) (your )?(deposit|premium|liquidity)/i, "an annualised yield"],
  [/\bat the current fee (APR|APY|rate)\b/i, "a projected return"],
  // Premiums, fees and interest are received, not earned: "earn" reads as a promised income.
  [/\bearn(s|ing)? (the |a |an |what )?(premiums?|fees?|interest|yields?|returns?|borrowers pay)\b/i, "a promised income"],
];

function assertClean(label, value) {
  for (const [pattern, claim] of BANNED) {
    const found = value.match(pattern);
    assert.equal(found, null, `${label} implies ${claim}: "${found?.[0]}"`);
  }
}

test("the banned-phrase scan catches each kind of claim it exists for", () => {
  for (const phrase of [
    "Basegate is partnered with Coinbase", "Powered by Chainlink", "endorsed by Base", "an official Coinbase product",
    "holders get voting rights", "earn dividends every quarter", "you own the underlying shares", "a guaranteed return",
    "a risk-free yield", "a real money fund", "4.1% a year if every week paid the same", "Fee APR 6.62%", "+$5.44 at the current fee APR",
    "earn the premiums of puts sold against it", "earn a fee on every trade",
  ]) assert.ok(BANNED.some(([pattern]) => pattern.test(phrase)), phrase);
  // The disclaimers themselves must pass.
  for (const phrase of ["It is not affiliated with, endorsed by or sponsored by Coinbase", "not affiliated with or endorsed by Coinbase, Base", "no shareholder, voting or dividend rights", "It has no partnership with, endorsement by or sponsorship from Coinbase"]) {
    assert.ok(!BANNED.some(([pattern]) => pattern.test(phrase)), phrase);
  }
});

test("the product UI shows no annualised premium or fee yield, only past figures for their own window", async () => {
  const dir = new URL("../app/product-ui/", import.meta.url);
  for (const name of (await readdir(dir)).filter(file => file.endsWith(".tsx"))) {
    const source = await readFile(new URL(name, dir), "utf8");
    // The copy, not identifiers: string literals, template literals and JSX text.
    const copy = [...source.matchAll(/"([^"\n]*)"|`([^`]*)`|>([^<>{}\n]+)</g)].map(match => match[1] ?? match[2] ?? match[3]).join(" \n ");
    assertClean(name, copy);
    assert.doesNotMatch(copy, /\bannuali[sz]ed\b/i, `${name} shows an annualised figure`);
  }
});

test("rendered pages imply no partnership, shareholder rights, real-money product or promised return", async () => {
  for (const enabled of ["true", "false"]) await withVar("ONE_CLICK_BUY_ENABLED", enabled, async () => {
    for (const path of PAGES) {
      const response = await render(path);
      assert.equal(response.status, 200, path);
      assertClean(`${path} (one-click ${enabled})`, text(await response.text()));
    }
  });
});

test("the one-click panel, on, says what it is: real funds, the visitor's own wallet, nothing held or issued by Basegate, no advice, no affiliation, not for U.S. persons", async () => {
  const page = text(await (await render("/products/mag7")).text());
  assert.match(page, /Real USDC on Base mainnet, at most \$ ?25 an order\./);
  assert.match(page, /Not an offer and not advice\. Basegate never holds your funds and issues nothing: you buy Coinbase tokenized stocks on Aerodrome's pools from your own wallet, and the tokens go straight to it\./);
  assert.match(page, /Basegate takes no fee, gives no investment advice and promises no return\./);
  assert.match(page, /What the tokens are, and any rights they carry, are set by their issuer's terms, not by Basegate\./);
  assert.match(page, /not affiliated with, endorsed by or sponsored by Coinbase, Aerodrome, Base or any company named here\. Not available to U\.S\. persons or in the United States and its territories\./);
  assert.match(page, /Coinbase tokenized stocks are not available to U\.S\. persons\./);
  // The page's Not an offer note no longer calls everything a demo without naming the exception.
  for (const path of PAGES) assert.match(text(await (await render(path)).text()), /The one exception to the demo is the one-click basket buy on the MAG7 and index pages: there a visitor buys Coinbase tokenized stocks on Aerodrome's pools with their own funds from their own wallet on Base mainnet\. Basegate never holds those funds, issues nothing and gives no advice\./, path);
  // Off, the note is the demo's alone and the panel names no real-funds purchase.
  await withVar("ONE_CLICK_BUY_ENABLED", "false", async () => {
    const off = text(await (await render("/products/mag7")).text());
    assert.match(off, /One-click buying is not enabled/);
    assert.doesNotMatch(off, /The one exception to the demo|Real USDC on Base mainnet/);
  });
});

test("every product page carries the Not an offer note: no value, no rights, no affiliation, not for U.S. persons", async () => {
  for (const path of PAGES) {
    const page = text(await (await render(path)).text());
    assert.match(page, /Not an offer\./, path);
    assert.match(page, /have no value/, path);
    assert.match(page, /nothing here is an offer or solicitation to buy or sell any security/, path);
    assert.match(page, /No return is promised\./, path);
    assert.match(page, /no shareholder, voting or dividend rights/, path);
    assert.match(page, /not affiliated with, endorsed by or sponsored by Coinbase, Base, Chainlink, Aerodrome, Uniswap or any company named here/, path);
    assert.match(page, /Not available to U\.S\. persons/, path);
  }
});

test("llms.txt, the OpenAPI document, the MCP instructions and every tool description pass the same scan", async () => {
  const llms = await readFile(new URL("../public/llms.txt", import.meta.url), "utf8");
  assertClean("llms.txt", llms);
  assert.match(llms, /no value/);
  assertClean("openapi", JSON.stringify(OPENAPI));
  assert.match(OPENAPI.info.description, /nothing here is an offer or investment advice/);
  assertClean("MCP instructions", String(MCP_INSTRUCTIONS));
  for (const tool of mag7Tools("https://grabit.example")) assertClean(`MCP ${tool.name}`, `${tool.title ?? ""} ${tool.description} ${JSON.stringify(tool.inputSchema)}`);
});

test("the one-click, paymaster and mini app text (manifest, embeds, server messages) pass the same scan", async () => {
  const { MINIAPP_COPY, miniappEmbeds } = await import("../lib/miniapp.ts");
  assertClean("mini app manifest copy", JSON.stringify(MINIAPP_COPY));
  assertClean("mini app embeds", JSON.stringify(miniappEmbeds("https://grabit.example")));
  assert.match(MINIAPP_COPY.description, /demo/i);
  assert.match(MINIAPP_COPY.description, /no value/);
  assert.match(MINIAPP_COPY.description, /holds none/);
  const files = ["lib/miniapp.ts", "lib/oneclick/route.ts", "lib/oneclick/quote.ts", "lib/oneclick/send.ts", "lib/oneclick/server.ts", "lib/oneclick/aero.ts", "lib/oneclick/panel.ts",
    "lib/paymaster/policy.ts", "lib/paymaster/proxy.ts", "lib/paymaster/ticket.ts", "lib/wallet/batch.ts", "lib/wallet/approve-then-act.ts",
    "app/api/one-click/quote/route.ts", "app/api/paymaster-ticket/route.ts", "app/api/paymaster/[ticket]/route.ts", "app/product-ui/WalletBatch.ts"];
  for (const file of files) {
    const source = await readFile(new URL(`../${file}`, import.meta.url), "utf8");
    const copy = [...source.matchAll(/"([^"\n]*)"|`([^`]*)`/g)].map(match => match[1] ?? match[2]).join(" \n ");
    assertClean(file, copy);
    assert.doesNotMatch(copy, /\bannuali[sz]ed\b/i, `${file} shows an annualised figure`);
  }
});

test("the README and the submission documents pass the same scan", async () => {
  const files = ["../README.md", ...(await readdir(new URL("../docs/submission/", import.meta.url))).filter(name => name.endsWith(".md")).map(name => `../docs/submission/${name}`)];
  for (const file of files) assertClean(file, (await readFile(new URL(file, import.meta.url), "utf8")).replace(/\s+/g, " "));
});

test("every wallet transaction in the app goes through a send that checks the US geoblock and the attestation first", async () => {
  const dir = new URL("../app/product-ui/", import.meta.url);
  const sources = Object.fromEntries(await Promise.all((await readdir(dir)).filter(name => /\.tsx?$/.test(name)).map(async name => [name, await readFile(new URL(name, dir), "utf8")])));
  // Only WalletInvest reaches the single-transaction send primitives, and only WalletBatch the
  // EIP-5792 batch; everything else calls their gated sends.
  for (const [name, source] of Object.entries(sources)) {
    if (name !== "WalletInvest.tsx") assert.doesNotMatch(source, /\b(sendWalletTransaction|sendOnBase)\(|eth_sendTransaction|eth_sendRawTransaction/, name);
    if (name !== "WalletBatch.ts") assert.doesNotMatch(source, /\bsendBatch\(|method: "wallet_sendCalls"/, name);
  }
  // The batch sender on Base Sepolia applies the same refusal before it simulates or sends.
  const batch = sources["WalletBatch.ts"];
  const gateBody = batch.match(/function gate\(from: string\) \{([\s\S]*?)\n\}/)?.[1] ?? "";
  assert.match(gateBody, /walletMayTransact\(from\)[\s\S]*=== "blocked"\) throw new Error\(GEOBLOCK_MESSAGE\)[\s\S]*!== "ready"\) throw/, "WalletBatch's gate refuses a blocked or unattested visitor");
  const sendCalls = batch.match(/export async function sendCallsOnTestnet\([\s\S]*?\n\}/)?.[0] ?? "";
  assert.ok(sendCalls.search(/\bgate\(from\);/) > 0 && sendCalls.search(/\bgate\(from\);/) < sendCalls.search(/\bsendBatch\(/), "sendCallsOnTestnet gates before it sends");
  assert.equal([...batch.matchAll(/\bsendBatch\(/g)].length, [...sendCalls.matchAll(/\bsendBatch\(/g)].length, "every batch send in WalletBatch is inside sendCallsOnTestnet");
  // In lib/, only the two senders speak to the wallet, and the one-click batch refuses first too.
  const lib = new URL("../lib/", import.meta.url);
  for (const name of (await readdir(lib, { recursive: true })).filter(file => file.endsWith(".ts"))) {
    const source = await readFile(new URL(name, lib), "utf8");
    if (!["stocks/wallet-send.ts", "wallet/batch.ts"].includes(name)) assert.doesNotMatch(source, /method: "(eth_sendTransaction|eth_sendRawTransaction|wallet_sendCalls)"/, `lib/${name}`);
    if (!["wallet/batch.ts", "oneclick/send.ts"].includes(name)) assert.doesNotMatch(source, /\bsendBatch\(/, `lib/${name}`);
  }
  const oneClick = await readFile(new URL("oneclick/send.ts", lib), "utf8");
  const order = oneClick.match(/export async function sendBasketOrder\([\s\S]*?\n\}/)?.[0] ?? "";
  const refuse = order.search(/=== "blocked"\) throw new Error\(GEOBLOCK_MESSAGE\)/);
  assert.ok(order.search(/input\.mayTransact\(input\.from\)/) > 0 && refuse > 0 && order.search(/!== "ready"\) throw/) > refuse, "sendBasketOrder refuses a blocked or unattested visitor");
  assert.ok(refuse < order.search(/simulateCalls\(/) && refuse < order.search(/\bsendBatch\(/) && refuse < order.search(/input\.sendOne\(/), "sendBasketOrder refuses before it simulates or sends");
  assert.match(sources["OneClickBuy.tsx"], /mayTransact: walletMayTransact/, "the one-click panel passes the page's geoblock and attestation state");
  // The panel's Buy button is drawn in the "review" step only, inside the attestation gate, and buy() returns in any other.
  const panel = sources["OneClickBuy.tsx"];
  assert.equal([...panel.matchAll(/onClick=\{\(\) => void buy\(\)\}/g)].length, 1, "one Buy control");
  const gate = panel.slice(panel.indexOf("<TransactGate address={address}>"), panel.indexOf("</TransactGate>"));
  assert.match(gate, /\{step === "review" && quote && <div[\s\S]*onClick=\{\(\) => void buy\(\)\}/, "the Buy control is inside the attestation gate, in the review step");
  assert.match(panel, /async function buy\(\) \{\s*if \(step !== "review" \|\| !provider \|\| !totalMicros\) return;/, "buy() does nothing outside the review step");
  assert.match(panel, /\{step === "region" && <RegionNotice \/>\}/, "a geoblocked visitor gets the region notice");
  const invest = sources["WalletInvest.tsx"];
  for (const send of ["sendFromWallet", "sendFromWalletOnBase"]) {
    const body = invest.match(new RegExp(`export async function ${send}\\([^)]*\\)[^{]*\\{([\\s\\S]*?)\\n\\}`))?.[1];
    assert.ok(body, send);
    const gate = body.search(/walletMayTransact\(from\)/);
    const blocked = body.search(/=== "blocked"\) throw new Error\(GEOBLOCK_MESSAGE\)/);
    const sent = body.search(/sendWalletTransaction\(|sendOnBase\(/);
    assert.ok(gate >= 0 && blocked > gate && sent > blocked, `${send} checks the geoblock before it sends`);
  }
  // Each page with transacting controls replaces them with the region notice for a blocked visitor.
  for (const name of ["CoveredCalls.tsx", "CashSecuredPuts.tsx", "OneClickBuy.tsx", "Indexes.tsx", "Lending.tsx", "LiquidityParts.tsx", "InvestPanel.tsx", "WalletInvest.tsx", "GasNotice.tsx"]) {
    assert.match(sources[name], /RegionNotice|useRegionBlocked/, name);
  }
  assert.match(sources["Start.tsx"], /eligibility\?\.canTransact === false/, "the quick start marks the transacting steps unavailable");
});
