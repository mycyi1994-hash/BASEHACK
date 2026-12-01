/**
 * End-to-end test of the deployed app on Base Sepolia with a real test wallet. Run it after
 * `npm run deploy:sepolia` and the app's deploy, from a checkout of the deployed commit (the pins are
 * compiled in):
 *
 *   E2E_PRIVATE_KEY=0x… E2E_SITE=https://<the app> npm run e2e:sepolia              # the browser
 *   E2E_PRIVATE_KEY=0x… E2E_SITE=https://<the app> E2E_API_ONLY=1 npm run e2e:sepolia  # no browser
 *
 * The browser mode drives the public app in Chromium (Playwright) with an injected EIP-1193 + EIP-6963
 * test wallet (scripts/e2e/wallet.ts): connect, the attestation, claim demo dollars, invest, Portfolio,
 * Transparency, redeem part, collateral and a loan, liquidity, write and buy a put, write and buy a
 * call. After each, the result is asserted on chain through the RPC (scripts/e2e/journey.ts
 * `expectations`), and every transaction the pages signed is read back by its receipt.
 *
 * The app refuses transacting to the United States and its territories. From a US host the browser
 * mode still opens the app and connects the wallet, then reports "blocked by region (expected from a
 * US host)" and skips every transacting step: run it from a machine outside the United States. The API-only mode (E2E_API_ONLY=1) works from anywhere: it imports the
 * app's own call builders and sends the same calldata straight to the chain, with the Builder Code
 * suffix the deployment serves, and makes the same on-chain assertions. It proves the deployed
 * contracts and the app's call-building, not the pages.
 *
 * Settings: E2E_PRIVATE_KEY (required; a throwaway key holding test ETH only; never printed),
 * E2E_SITE (the app's origin; required for the browser, optional for API-only, where it supplies the
 * Builder Code suffix), E2E_RPC (default https://sepolia.base.org), E2E_START_EPOCH=1 (let the
 * harness start a put epoch when one can be started; it locks writers' pending deposits for a week),
 * E2E_REPORT=<file> (write the JSON report), E2E_SHOTS=<dir> (a screenshot after each browser step),
 * E2E_TIMEOUT_MS (default 180000), E2E_HEADED=1. The wallet acts on chain 84532 only: it refuses any
 * other chain's RPC, any switch away, and any transaction naming another chain.
 *
 * Exit code: 0 every step passed; 1 a step failed; 2 nothing failed but a step was blocked (region,
 * not deployed, the NAV over an hour old outside the US session, no put on sale).
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { privateKeyToAccount } from "viem/accounts";
import { DEFAULT_SETTLEMENT_CHAIN } from "../lib/chains.ts";
import { setTestDeployment } from "../lib/deployment.ts";
import { readFundAccount } from "../lib/stocks/fund.ts";
import { readLending } from "../lib/stocks/lending.ts";
import { readLiquidity } from "../lib/stocks/liquidity.ts";
import { readPutDesk } from "../lib/puts/desk.ts";
import { readCallDesk } from "../lib/calls/desk.ts";
import { readRangePool } from "../lib/stocks/range-liquidity.ts";
import { deployment } from "../lib/deployment.ts";
import { ATTESTATION_TEXT } from "../lib/geoblock.ts";
import { Blocked, DEFAULT_AMOUNTS, apiSteps, checkRegion, expectations, preflightSteps, runSteps, summarize } from "./e2e/journey.ts";
import { E2E_CHAIN_ID, E2E_WALLET_INFO, answer, createTestWallet, injectedWalletSource } from "./e2e/wallet.ts";

const env = process.env;
const API_ONLY = env.E2E_API_ONLY === "1";
const SITE = env.E2E_SITE ? env.E2E_SITE.replace(/\/$/, "") : null;
const RPC_URL = env.E2E_RPC || DEFAULT_SETTLEMENT_CHAIN.rpcUrl;
const WAIT = Number(env.E2E_TIMEOUT_MS ?? 180_000);
const local = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(RPC_URL);
const fail = message => { console.error(message); process.exit(64); };

if (!/^0x[0-9a-fA-F]{64}$/.test(env.E2E_PRIVATE_KEY ?? "")) fail("Set E2E_PRIVATE_KEY to the test wallet's key (0x and 64 hex digits). Use a throwaway key that holds test ETH only.");
if (!API_ONLY && !SITE) fail("Set E2E_SITE to the deployed app's origin, or E2E_API_ONLY=1 to test the contracts and the app's call-building without the pages.");
// The pins are the checkout's own. A local proof (scripts/e2e-local.mjs) points the app's modules at a local stack instead.
if (env.E2E_PINS) {
  if (!local) fail("E2E_PINS is for a local chain only; against Base Sepolia the harness uses the pins compiled into this checkout.");
  setTestDeployment(JSON.parse(readFileSync(env.E2E_PINS, "utf8")));
}

const signer = privateKeyToAccount(env.E2E_PRIVATE_KEY);
let id = 0;
/** JSON-RPC to the chain. An error keeps its `data` (the revert) and loses any URL. */
async function rpc(method, params) {
  const response = await fetch(RPC_URL, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }), signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`The RPC answered HTTP ${response.status}.`);
  const body = await response.json();
  if (body.error) throw Object.assign(new Error(String(body.error.message ?? "The RPC rejected the request.").replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, "[url]")), { data: body.error.data, code: body.error.code });
  return body.result;
}

// Before anything else: this is Base Sepolia, or nothing runs.
const chainId = Number(BigInt(await rpc("eth_chainId", [])));
if (chainId !== E2E_CHAIN_ID) fail(`The RPC reports chain ${chainId}. The harness runs on Base Sepolia (${E2E_CHAIN_ID}) only and has sent nothing.`);

const wallet = createTestWallet({ signer, rpc });
const log = line => console.log(line);
console.log(`Grabit end-to-end on Base Sepolia (${E2E_CHAIN_ID}): ${API_ONLY ? "API-only (the app's calldata, sent straight to the chain)" : `the browser, against ${SITE}`}`);
console.log(`test wallet ${wallet.address}${local ? " (a local chain)" : ""}\n`);

let region = null;
if (SITE) {
  try { region = await checkRegion(SITE); } catch (error) { if (!API_ONLY) fail(`The app could not be reached: ${error.message}`); console.log(`note: ${error.message} No Builder Code suffix is appended.`); }
  if (region) console.log(`region: ${region.text}`);
}

const context = {
  rpc, wallet, suffix: region?.builderDataSuffix ?? null, amounts: DEFAULT_AMOUNTS, hashes: [],
  minGasWei: 200_000_000_000_000n, startEpoch: env.E2E_START_EPOCH === "1", receiptTimeoutMs: WAIT,
};

let results;
let problems = [];
if (API_ONLY) {
  results = await runSteps(apiSteps, context, log);
} else {
  ({ results, problems } = await browserJourney());
}

const summary = summarize(results);
console.log(`\n${summary.passed} passed, ${summary.failed} failed, ${summary.blocked} blocked, ${summary.skipped} skipped; ${context.hashes.length} transactions from the test wallet confirmed on chain (${wallet.signed.length} signed for the pages, ${wallet.sent.length} sent by the wallet itself).`);
if (problems.length) console.log(`page problems:\n  ${[...new Set(problems)].slice(0, 20).join("\n  ")}`);
if (env.E2E_REPORT) {
  writeFileSync(env.E2E_REPORT, `${JSON.stringify({
    ranAt: new Date().toISOString(), mode: API_ONLY ? "api-only" : "browser", chainId, local, site: SITE, wallet: wallet.address,
    region: region ? { canTransact: region.canTransact, country: region.country } : null, builderCodeSuffix: Boolean(context.suffix),
    summary, steps: results, walletMethods: [...new Set(wallet.asked)].sort(), pageProblems: [...new Set(problems)].slice(0, 50),
  }, null, 2)}\n`);
  console.log(`report: ${env.E2E_REPORT}`);
}
process.exit(summary.exitCode);

/* ------------------------------------------------------------------ the browser */

/** Playwright from this project, from a global install (NODE_PATH), or from PLAYWRIGHT_MODULE. */
async function loadPlaywright() {
  if (process.env.PLAYWRIGHT_MODULE) return import(process.env.PLAYWRIGHT_MODULE);
  try { return createRequire(import.meta.url)("playwright"); } catch { throw new Error("Playwright is not installed here: `npm i --no-save playwright && npx playwright install chromium`, or set PLAYWRIGHT_MODULE to its path."); }
}

async function browserJourney() {
  const { chromium } = await loadPlaywright();
  const browser = await chromium.launch({ headless: env.E2E_HEADED !== "1" });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const seen = [];
  page.on("pageerror", error => seen.push(`pageerror: ${error.message.slice(0, 200)}`));
  page.on("console", message => { if (message.type() === "error") seen.push(`console: ${message.text().slice(0, 200)}`); });
  page.on("response", response => { if (response.status() >= 500) seen.push(`HTTP ${response.status()} ${new URL(response.url()).pathname}`); });
  // The wallet: requests cross to Node, where the key is; the page gets answers only.
  await page.exposeFunction("__grabitE2eWallet", (method, params) => answer(wallet, method, params));
  await page.addInitScript(injectedWalletSource(wallet.address));
  // On another RPC than the public one (a fork, a local chain), the page's own chain reads go there too.
  if (RPC_URL !== DEFAULT_SETTLEMENT_CHAIN.rpcUrl) await page.route(DEFAULT_SETTLEMENT_CHAIN.rpcUrl, async route => route.fulfill({ response: await route.fetch({ url: RPC_URL }) }));
  if (env.E2E_SHOTS) mkdirSync(env.E2E_SHOTS, { recursive: true });

  const open = path => page.goto(`${SITE}${path}`, { waitUntil: "domcontentloaded", timeout: WAIT });
  const account = () => readFundAccount(wallet.address, { rpc });
  /** Ticks the attestation where a panel asks for it (once per wallet, kept by the page). */
  const attest = async () => {
    const box = page.getByLabel(ATTESTATION_TEXT).first();
    if (!(await appears(box, 8_000))) return false;
    await box.check();
    await page.getByRole("button", { name: "Continue", exact: true }).first().click();
    return true;
  };
  const appears = (locator, timeout) => locator.waitFor({ state: "visible", timeout }).then(() => true, () => false);
  /** "Connect wallet", then the test wallet in the picker (the app lists it from its EIP-6963 announcement). */
  const connectHere = async () => {
    const button = page.getByRole("button", { name: "Connect wallet" }).first();
    if (!(await appears(button, 15_000))) return;
    const picker = page.getByRole("dialog", { name: "Connect a wallet" });
    // A click before the page is interactive does nothing: ask again until the picker opens or the wallet is asked.
    for (let attempt = 0; attempt < 5 && !wallet.asked.includes("eth_requestAccounts"); attempt += 1) {
      await button.click({ timeout: 5_000 }).catch(() => {});
      if (await appears(picker, 3_000)) { await picker.getByRole("button", { name: new RegExp(E2E_WALLET_INFO.name) }).click(); break; }
    }
    for (let waited = 0; waited < 15_000 && !wallet.asked.includes("eth_requestAccounts"); waited += 250) await page.waitForTimeout(250);
  };
  /** One order at the fund: the side, the amount, the fund as the venue, review, confirm. */
  const order = async (side, amount) => {
    await page.getByRole("button", { name: side, exact: true }).click();
    await page.locator("#wallet-amount").fill(amount);
    const venue = page.locator('input[name="wallet-venue"][value="fund"]');
    await page.waitForFunction(() => { const radio = document.querySelector('input[name="wallet-venue"][value="fund"]'); return radio && !radio.disabled; }, null, { timeout: WAIT });
    await venue.check({ force: true });
    await page.getByRole("button", { name: /Review order/ }).click();
    await page.getByRole("button", { name: /Confirm in wallet/ }).click();
    await page.getByText(/Order filled|Added to your basket|Taken out of your basket/).first().waitFor({ timeout: WAIT });
  };
  /** One action of a lending-style dialog: open it by its row's button, fill the amount, submit, wait for Done. */
  const dialogAction = async (scope, label, amount) => {
    await page.locator(scope).getByRole("button", { name: label, exact: true }).first().click();
    const dialog = page.locator(".grb-lending-dialog");
    await dialog.locator("#lending-amount").fill(amount);
    await dialog.locator("button.grb-lending-submit").click();
    await dialog.locator(".grb-lending-done").waitFor({ timeout: WAIT });
    await dialog.getByRole("button", { name: "Done" }).click();
  };
  const shot = async name => { if (env.E2E_SHOTS) await page.screenshot({ path: `${env.E2E_SHOTS}/${name}.png` }).catch(() => {}); };
  /**
   * The transactions the pages asked the wallet to sign during a step, once mined: the app broadcasts
   * them itself after `eth_signTransaction`, so the harness learns each hash from the signed bytes and
   * reads its receipt. A reverted one fails the step, whatever the page showed.
   */
  let counted = 0;
  const collect = async () => {
    const fresh = wallet.signed.slice(counted);
    counted = wallet.signed.length;
    for (const hash of fresh) {
      const receipt = await rpc("eth_getTransactionReceipt", [hash]).catch(() => null);
      if (!receipt) continue; // signed, never broadcast or not mined: not a transaction of this run
      context.hashes.push(hash);
      if (receipt.status !== "0x1") throw new Error(`a transaction the page sent reverted on chain: ${hash}`);
    }
  };
  const ui = (id, title, needs, run) => ({ id, title, needs, run: async () => {
    let result;
    try { result = await run(); } finally { await shot(id); await collect().catch(error => { if (result !== undefined) throw error; }); }
    return result;
  } });

  const steps = [
    ui("open", "the app opens", [], async () => {
      const response = await open("/products/mag7");
      if (!response || response.status() !== 200) throw new Error(`the MAG7 page answered HTTP ${response?.status()}`);
      return `${SITE}/products/mag7 answered 200`;
    }),
    ui("connect", "the app finds the test wallet (EIP-6963) and connects it", ["open"], async () => {
      await connectHere();
      if (!wallet.asked.includes("eth_requestAccounts")) throw new Error("the app never asked the wallet for its account");
      // Connected: the header's button now carries the address.
      const short = new RegExp(`${wallet.address.slice(0, 6)}`, "i");
      if (!(await appears(page.getByText(short).first(), 15_000))) throw new Error("the page does not show the connected address");
      return `the picker listed "${E2E_WALLET_INFO.name}"; the app asked it for its account (${[...new Set(wallet.asked)].join(", ")}) and shows ${wallet.address.slice(0, 6)}…`;
    }),
    // Reading and connecting are open to every region; transacting is not. From a blocked country the
    // app is doing what it must, and nothing past this can be driven from here.
    { id: "region", title: "the app lets this machine transact", run: async () => { if (!region.canTransact) throw new Blocked(region.text); return region.text; } },
    ...preflightSteps,
    ui("attest", "the attestation before the wallet's first transaction", ["connect", "region", "deployed"], async () => (await attest()) ? "ticked “I am not a U.S. person…” and continued" : "already attested for this wallet in this browser"),
    ui("claim", "claim demo dollars on the MAG7 page", ["attest"], async () => {
      const before = await account();
      const claim = page.locator("#investment").getByRole("button", { name: /Get .* demo dollars/ });
      if (!(await appears(claim, 20_000))) {
        if (before.dollarsMicros >= DEFAULT_AMOUNTS.investMicros) return `the page offers no claim now; the wallet holds $${Number(before.dollarsMicros) / 1e6}`;
        throw new Blocked("the page offers no claim and the wallet holds too few demo dollars (one claim a day)");
      }
      await claim.click();
      await page.waitForFunction(() => [...document.querySelectorAll("#investment .grb-wallet-claim")].every(row => !row.querySelector('button, [role="status"], [role="alert"]')), null, { timeout: WAIT });
      return expectations.claimed(context, before.dollarsMicros);
    }),
    ui("invest", "invest at the fund from the order panel", ["claim"], async () => {
      const before = await account();
      if (before.nav.navMicros === null) throw new Blocked(`the fund accepts no order now: ${before.nav.reason}`);
      await order("Buy", String(Number(DEFAULT_AMOUNTS.investMicros) / 1e6));
      return expectations.invested(context, before, DEFAULT_AMOUNTS.investMicros * 1_000_000n * 99n / (before.nav.navMicros * 100n));
    }),
    ui("portfolio", "Portfolio shows the wallet's MAG7", ["invest"], async () => {
      await open("/portfolio");
      await page.getByText(new RegExp(wallet.address.slice(0, 6), "i")).first().waitFor({ timeout: WAIT });
      const holds = await account();
      const text = (Number(holds.sharesMicros) / 1e6).toFixed(2);
      await page.getByText(new RegExp(text.replace(".", "\\."))).first().waitFor({ timeout: WAIT });
      return `the page shows ${wallet.address.slice(0, 6)}… and ${text} MAG7, which is what the chain holds`;
    }),
    ui("transparency", "Transparency checks the latest record in the browser", ["open"], async () => {
      await open("/products/mag7/transparency");
      await page.getByRole("heading", { name: /Transparency/ }).first().waitFor({ timeout: WAIT });
      const failed = await appears(page.getByText(/does not match|could not be verified|mismatch/i).first(), 15_000);
      if (failed) throw new Error("the page reports a check that does not match");
      return "the page rendered its checks and reports no mismatch";
    }),
    ui("redeem", "redeem part at the fund", ["invest"], async () => {
      await open("/products/mag7");
      const before = await account();
      const part = before.sharesMicros / 4n;
      await order("Sell", (Number(part) / 1e6).toFixed(6));
      return expectations.redeemed(context, before, BigInt(Math.round(Number((Number(part) / 1e6).toFixed(6)) * 1e6)));
    }),
    ui("borrow", "supply MAG7 as collateral and borrow on the Borrow page", ["invest"], async () => {
      await open("/borrow");
      await connectHere();
      await attest();
      const { account: before } = await readLending(wallet.address, { rpc });
      const collateral = before.sharesMicros / 2n;
      await dialogAction("#borrow", "Deposit MAG7", (Number(collateral) / 1e6).toFixed(6));
      await dialogAction("#borrow", "Borrow dUSD", "12");
      return expectations.borrowed(context, before.collateralMicros + BigInt(Math.round(Number((Number(collateral) / 1e6).toFixed(6)) * 1e6)), before.debtMicros + 12_000_000n);
    }),
    ui("liquidity", "add liquidity on the Pools page", ["invest"], async () => {
      await open("/pools");
      const provide = page.locator("#provide");
      if (!(await provide.count())) await page.getByText(/Constant product|MAG7\/dUSD/).first().click();
      await connectHere();
      await attest();
      const { account: before } = await readLiquidity(wallet.address, { rpc });
      // The page's default plan opens a position in the range pool; other plans add MAG7-LP. Either is liquidity added.
      const range = deployment().rangePool;
      const positionsBefore = range ? (await readRangePool(range, wallet.address, { rpc })).account?.positions.length ?? 0 : null;
      await provide.locator("#liquidity-simple").fill(String(Number(DEFAULT_AMOUNTS.liquidityDollarsMicros) / 1e6));
      await provide.getByRole("button", { name: /Add liquidity/ }).click();
      await page.getByText(/Liquidity added|Position #\d+ opened/).first().waitFor({ timeout: WAIT });
      return expectations.liquidityAdded(context, before.lpMicros, positionsBefore);
    }),
    ui("put-write", "write puts on the Options page: deposit collateral", ["claim"], async () => {
      await open("/options/puts");
      await connectHere();
      await attest();
      const { account: before } = await readPutDesk(wallet.address, { rpc });
      await page.getByRole("group", { name: "Action" }).getByRole("button", { name: "Deposit dUSD", exact: true }).click();
      await page.locator("#puts-amount").fill(String(Number(DEFAULT_AMOUNTS.putCollateralMicros) / 1e6));
      await page.locator("button.grb-lending-submit").click();
      await page.locator(".grb-lending-done").first().waitFor({ timeout: WAIT });
      return expectations.putsWritten(context, before.pendingDeposit, DEFAULT_AMOUNTS.putCollateralMicros);
    }),
    ui("put-buy", "buy a put on the Options page", ["claim"], async () => {
      await open("/options/puts");
      const { desk, account: before } = await readPutDesk(wallet.address, { rpc });
      if (!desk.quote || desk.quote.perShareMicros === null) throw new Blocked(`no put is on sale now: ${desk.quote && "reason" in desk.quote ? desk.quote.reason : "no epoch is live"}`);
      await page.getByRole("group", { name: "Action" }).getByRole("button", { name: "Buy puts", exact: true }).click();
      await page.locator("#puts-amount").fill((Number(DEFAULT_AMOUNTS.putsMicros) / 1e6).toFixed(2));
      await page.locator("button.grb-lending-submit").click();
      await page.locator(".grb-lending-done").first().waitFor({ timeout: WAIT });
      return expectations.putsBought(context, before.currentPuts, DEFAULT_AMOUNTS.putsMicros);
    }),
    ui("call-write", "write calls on the Options page: deposit MAG7 for the next epoch", ["invest"], async () => {
      await open("/options");
      await connectHere();
      await attest();
      const { account: before } = await readCallDesk(wallet.address, { rpc });
      const deposit = before.sharesMicros / 10n;
      if (deposit === 0n) throw new Blocked("the wallet holds no MAG7 to deposit");
      const text = (Number(deposit) / 1e6).toFixed(6);
      await page.getByRole("group", { name: "Action" }).getByRole("button", { name: "Deposit MAG7", exact: true }).click();
      await page.locator("#calls-amount").fill(text);
      await page.locator("button.grb-lending-submit").click();
      await page.locator(".grb-lending-done").first().waitFor({ timeout: WAIT });
      return expectations.callsWritten(context, before.pendingDeposit, BigInt(Math.round(Number(text) * 1e6)));
    }),
    ui("call-buy", "buy a call on the Options page", ["claim"], async () => {
      await open("/options");
      const { desk, account: before } = await readCallDesk(wallet.address, { rpc });
      if (!desk.quote || desk.quote.perShareMicros === null) throw new Blocked(`no call is on sale now: ${desk.quote && "reason" in desk.quote ? desk.quote.reason : "no epoch is live"}`);
      // A size under what is left, and under one share: the panel must price it.
      const left = desk.current.depositedShares - desk.current.soldShares;
      const size = left / 8n > 50_000n ? 50_000n : left / 8n;
      if (size === 0n) throw new Blocked("the live epoch has almost nothing left to sell");
      await page.getByRole("group", { name: "Action" }).getByRole("button", { name: "Buy calls", exact: true }).click();
      await page.locator("#calls-amount").fill((Number(size) / 1e6).toFixed(6));
      await page.locator("button.grb-lending-submit").click();
      await page.locator(".grb-lending-done").first().waitFor({ timeout: WAIT });
      return expectations.callsBought(context, before.currentCalls, size);
    }),
  ];
  try {
    return { results: await runSteps(steps, context, log), problems: seen };
  } finally {
    await browser.close();
  }
}
