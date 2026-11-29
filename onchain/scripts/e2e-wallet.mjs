// A browser test of the production app with a team test wallet: Playwright opens the site with the
// wallet injected as window.ethereum (EIP-1193), and every transaction the app asks for is signed here by a
// test key (kept in onchain/.stress/e2e-keys.json, git-ignored) and sent to Base Sepolia.
//
// Flows (E2E_FLOW): default buys $60 at the fund, the constant-product pool and the v4 pool and
// sells everything at the fund; "lending" posts collateral, borrows, repays, withdraws, lends and
// withdraws; "pools" adds liquidity from demo dollars and withdraws it all with the one-button view (SKIP_ADD=1 only withdraws;
// E2E_STRATEGY=Curve, "Spot + Curve" or Custom chooses a strategy first, so part or all of it goes to the v4 pool).
// E2E_SITE (required) names the deployment, such as a local `npm run dev`; E2E_RPC sends every chain request, the
// page's and the wallet's, to another node, such as a local fork (`npx hardhat node --fork …`); E2E_TIMEOUT_MS
// lengthens the waits for a slow fork.
// READ_ONLY=1 only visits the pages. It reports page errors, console errors and HTTP errors.
// The wallet signs what the app asks it to, with the app's fee, gas and nonce, and the app sends it;
// E2E_SEND_ONLY=1 makes it a wallet that can only send, the app's fallback. A new test wallet claims
// demo dollars first.
//
// Run from onchain/: ADMIN_PRIVATE_KEY=… node scripts/e2e-wallet.mjs
//   PLAYWRIGHT_MODULE, CHROMIUM_PATH, BROWSER_PROXY and BROWSER_ARGS adapt it to the machine;
//   SHOTS=dir saves a screenshot after each step.
import fs from "node:fs";
import { createPublicClient, createWalletClient, http, keccak256, parseEther } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");

const SITE = process.env.E2E_SITE;
if (!SITE) throw new Error("Set E2E_SITE to the site to test, for example http://localhost:3000.");
const SHOTS = process.env.SHOTS;
const RPC = process.env.E2E_RPC;
const WAIT = Number(process.env.E2E_TIMEOUT_MS ?? 240000);
const chain = { id: 84532, name: "Base Sepolia", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [RPC ?? "https://sepolia.base.org"] } } };
const transport = http(undefined, { retryCount: 4, retryDelay: 1500, timeout: WAIT });
const reader = createPublicClient({ chain, transport });
const file = new URL("../.stress/e2e-keys.json", import.meta.url);
fs.mkdirSync(new URL("../.stress/", import.meta.url), { recursive: true });
const keys = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : [];
const index = Number(process.env.E2E_WALLET ?? 0);
while (keys.length <= index) keys.push(generatePrivateKey());
fs.writeFileSync(file, JSON.stringify(keys), { mode: 0o600 });
const account = privateKeyToAccount(keys[index]);
const wallet = createWalletClient({ account, chain, transport });

// Gas from the administrator, if the wallet has none.
if ((await reader.getBalance({ address: account.address })) < parseEther("0.0002")) {
  const admin = createWalletClient({ account: privateKeyToAccount(process.env.ADMIN_PRIVATE_KEY.startsWith("0x") ? process.env.ADMIN_PRIVATE_KEY : "0x" + process.env.ADMIN_PRIVATE_KEY), chain, transport });
  const nonce = await reader.getTransactionCount({ address: admin.account.address, blockTag: "latest" });
  await reader.waitForTransactionReceipt({ hash: await admin.sendTransaction({ to: account.address, value: parseEther("0.0005"), gas: 21000n, nonce }) });
}
console.log("test wallet", account.address);

const browser = await chromium.launch({
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
  ...(process.env.BROWSER_PROXY ? { proxy: { server: process.env.BROWSER_PROXY } } : {}),
  args: (process.env.BROWSER_ARGS ?? "").split(" ").filter(Boolean),
});
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const problems = [];
page.on("pageerror", error => problems.push("pageerror: " + error.message));
page.on("console", message => { if (message.type() === "error") problems.push("console: " + message.text().slice(0, 200)); });
page.on("response", async response => { if (response.status() >= 400) { let body = ""; try { body = (await response.text()).slice(0, 200); } catch {} problems.push(`HTTP ${response.status()} ${response.url().slice(0, 120)} req=${(response.request().postData() ?? "").slice(0, 300)} res=${body}`); } });
const sent = [];
if (RPC) await page.route(/sepolia\.base\.org/, async route => route.fulfill({ response: await route.fetch({ url: RPC, timeout: WAIT }) }));
await page.exposeFunction("__walletRequest", async (method, params) => {
  try {
    switch (method) {
      case "eth_requestAccounts": case "eth_accounts": return { result: [account.address] };
      case "eth_chainId": return { result: "0x7a0" };
      case "wallet_switchEthereumChain": case "wallet_addEthereumChain": return { result: null };
      case "wallet_watchAsset": return { result: true };
      // As a wallet does, it signs or sends with the fee, gas and nonce the app names: the app numbers a
      // transaction from the confirmed count, because the public node's pending count can lag behind it.
      // E2E_SEND_ONLY=1 acts as a wallet that cannot sign without sending, the app's fallback.
      case "eth_signTransaction": {
        if (process.env.E2E_SEND_ONLY) return { error: { code: -32601, message: "This wallet only sends transactions." } };
        const [tx] = params;
        const raw = await account.signTransaction({ chainId: chain.id, type: "legacy", to: tx.to, data: tx.data, value: tx.value ? BigInt(tx.value) : 0n, gas: BigInt(tx.gas), gasPrice: BigInt(tx.gasPrice), nonce: Number(BigInt(tx.nonce)) });
        sent.push(keccak256(raw));
        return { result: raw };
      }
      case "eth_sendTransaction": {
        const [tx] = params;
        const hash = await wallet.sendTransaction({ to: tx.to, data: tx.data, value: tx.value ? BigInt(tx.value) : 0n,
          ...(tx.gas ? { gas: BigInt(tx.gas) } : {}), ...(tx.gasPrice ? { gasPrice: BigInt(tx.gasPrice) } : {}), ...(tx.nonce ? { nonce: Number(BigInt(tx.nonce)) } : {}) });
        sent.push(hash);
        return { result: hash };
      }
      default: return { result: await reader.request({ method, params }) };
    }
  } catch (error) {
    const message = error.shortMessage ?? error.message;
    console.log("wallet", method, "failed:", String(message).split("\n")[0].slice(0, 200));
    return { error: { code: error.code ?? -32603, message } };
  }
});
await page.addInitScript(() => {
  window.ethereum = { on() {}, removeListener() {}, async request({ method, params }) {
    const reply = await window.__walletRequest(method, params ?? []);
    if (reply.error) { const error = new Error(reply.error.message); error.code = reply.error.code; throw error; }
    return reply.result;
  } };
});

const step = async (name, run) => {
  const t0 = Date.now();
  try { await run(); console.log("ok  ", name, `${Date.now() - t0} ms`); }
  catch (error) { console.log("FAIL", name, error.message.split("\n")[0]); if (SHOTS) await page.screenshot({ path: `${SHOTS}/e2e-fail-${name.replace(/\W+/g, "-")}.png`, fullPage: false }); throw error; }
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/e2e-${name.replace(/\W+/g, "-")}.png` });
};

if (process.env.READ_ONLY) {
  await page.goto(SITE + "/products/mag7", { waitUntil: "domcontentloaded", timeout: 90000 });
  await page.getByRole("button", { name: "Connect wallet" }).first().click();
  await page.getByText("MAG7 in wallet").waitFor({ timeout: 60000 });
  for (const path of ["/pools", "/portfolio", "/products/mag7/transparency", "/"]) { await page.goto(SITE + path, { waitUntil: "networkidle", timeout: 90000 }).catch(() => {}); await page.waitForTimeout(4000); }
  console.log("problems", JSON.stringify([...new Set(problems)], null, 1));
  await browser.close();
  process.exit(0);
}
const buyAtFund = async dollars => {
  await page.getByRole("button", { name: "Buy", exact: true }).click();
  await page.locator("#wallet-amount").fill(String(dollars));
  await page.waitForFunction(() => { const r = document.querySelector('input[name="wallet-venue"][value="fund"]'); return r && !r.disabled; }, null, { timeout: 60000 });
  await page.locator('input[name="wallet-venue"][value="fund"]').check({ force: true });
  await page.getByRole("button", { name: /Review order/ }).click();
  await page.getByRole("button", { name: /Confirm in wallet/ }).click();
  await page.getByText(/Order filled|Added to your basket/).first().waitFor({ timeout: 180000 });
  await page.getByRole("button", { name: /Place another order/ }).click();
};
// A new test wallet holds no demo dollars, so it claims them as a visitor would. The claim row shows the
// button, then the wallet's and the chain's statuses, then the wait for the next claim (on Pools, which
// shows the row only below $20, it goes instead).
const claimDemoDollars = async root => {
  const scope = page.locator(root);
  const claim = scope.getByRole("button", { name: /Get .* demo dollars/ });
  await claim.or(scope.getByText(/More demo dollars in/)).first().waitFor({ timeout: 30000 }).catch(() => {});
  if (!(await claim.isVisible().catch(() => false))) return;
  await step("claim demo dollars", async () => {
    await claim.click();
    await page.waitForFunction(selector => [...document.querySelectorAll(`${selector} .grb-wallet-claim`)].every(row => !row.querySelector('button, [role="status"], [role="alert"]')), root, { timeout: 120000 });
  });
};
// Each action is a row's button on Borrow, which opens its dialog: the amount, the action, then Done.
const lendingStep = async (label, amount, useMax = false) => {
  await page.locator("#borrow").getByRole("button", { name: label, exact: true }).first().click();
  const dialog = page.locator(".grb-lending-dialog");
  if (useMax) { await dialog.locator(".grb-lending-max").waitFor({ timeout: 60000 }); await dialog.locator(".grb-lending-max").click(); }
  else await dialog.locator("#lending-amount").fill(String(amount));
  await dialog.locator("button.grb-lending-submit").click();
  await dialog.locator(".grb-lending-done").waitFor({ timeout: 180000 });
  await dialog.getByRole("button", { name: "Done" }).click();
};
if (process.env.E2E_FLOW === "lending") {
  try {
    await step("open MAG7 and connect", async () => {
      await page.goto(SITE + "/products/mag7", { waitUntil: "domcontentloaded", timeout: 90000 });
      await page.getByRole("button", { name: "Connect wallet" }).first().click();
      await page.getByText("MAG7 in wallet").waitFor({ timeout: 60000 });
    });
    await claimDemoDollars("#investment");
    await step("buy $80 at the fund", () => buyAtFund(80));
    await step("open Borrow", async () => {
      await page.goto(SITE + "/borrow", { waitUntil: "domcontentloaded", timeout: 90000 });
      const connect = page.getByRole("button", { name: "Connect wallet" }).first();
      if (await connect.isVisible().catch(() => false)) await connect.click();
      await page.locator("#borrow .grb-lending-summary").getByText(/supplied ·/).waitFor({ timeout: 60000 });
    });
    await step("deposit 0.5 MAG7 as collateral", () => lendingStep("Deposit MAG7", "0.5"));
    await step("borrow $12", () => lendingStep("Borrow dUSD", "12"));
    await step("repay the loan (max)", () => lendingStep("Repay dUSD", null, true));
    await step("withdraw collateral (max)", () => lendingStep("Withdraw MAG7", null, true));
    await step("lend $20", () => lendingStep("Lend dUSD", "20"));
    await step("withdraw lent dUSD (max)", () => lendingStep("Withdraw dUSD", null, true));
  } catch {}
} else if (process.env.E2E_FLOW === "pools") {
  try {
    await step("open Pools and connect", async () => {
      await page.goto(SITE + "/pools", { waitUntil: "domcontentloaded", timeout: 90000 });
      const provide = page.locator("#provide");
      if (!(await provide.count())) await page.getByText(/Constant product|MAG7\/dUSD/).first().click();
      const connect = page.locator("#provide").getByRole("button", { name: "Connect wallet" });
      if (await connect.isVisible().catch(() => false)) await connect.click();
      await page.locator("#liquidity-simple").waitFor({ timeout: WAIT });
    });
    if (!process.env.SKIP_ADD) await claimDemoDollars("#provide");
    // The one-button view: an amount of demo dollars and Add liquidity; Withdraw all returns everything as demo dollars.
    if (!process.env.SKIP_ADD) await step("add $40 of liquidity from demo dollars with one button", async () => {
      const provide = page.locator("#provide");
      if (process.env.E2E_STRATEGY) await provide.getByRole("radio", { name: new RegExp(`^${process.env.E2E_STRATEGY.replace("+", "\\+")}`) }).click();
      await provide.locator("#liquidity-simple").fill("40");
      await page.waitForFunction(() => { const b = [...document.querySelectorAll("#provide button.grb-button")].find(x => /Add liquidity/.test(x.textContent)); return b && !b.disabled; }, null, { timeout: WAIT });
      await provide.getByRole("button", { name: /Add liquidity/ }).click();
      await page.getByText(/Liquidity added|Position #\d+ opened/).first().waitFor({ timeout: WAIT });
      await page.getByRole("button", { name: "Done", exact: true }).first().click();
    });
    await step("withdraw all liquidity as demo dollars with one button", async () => {
      const provide = page.locator("#provide");
      await page.waitForFunction(() => { const b = [...document.querySelectorAll("#provide button.grb-button")].find(x => /Withdraw all as demo dollars/.test(x.textContent)); return b && !b.disabled; }, null, { timeout: WAIT });
      await provide.getByRole("button", { name: "Withdraw all as demo dollars" }).click();
      await page.getByText(/Liquidity withdrawn/).first().waitFor({ timeout: WAIT });
    });
  } catch {}
} else try {
  await step("open MAG7 and connect", async () => {
    await page.goto(SITE + "/products/mag7", { waitUntil: "domcontentloaded", timeout: 90000 });
    await page.getByRole("button", { name: "Connect wallet" }).first().click();
    await page.getByText("MAG7 in wallet").waitFor({ timeout: 60000 });
  });
  await claimDemoDollars("#investment");
  for (const venue of ["fund", "pool", "v4"]) {
    await step(`buy $60 via ${venue}`, async () => {
      await page.getByRole("button", { name: "Buy", exact: true }).click();
      await page.locator("#wallet-amount").fill("60");
      const radio = page.locator(`input[name="wallet-venue"][value="${venue}"]`);
      await radio.waitFor({ timeout: 30000 });
      await page.waitForFunction(v => { const r = document.querySelector(`input[name="wallet-venue"][value="${v}"]`); return r && !r.disabled; }, venue, { timeout: 60000 });
      await radio.check({ force: true });
      await page.getByRole("button", { name: /Review order/ }).click();
      await page.getByRole("button", { name: /Confirm in wallet/ }).click();
      await page.getByText(/Order filled|Added to your basket/).first().waitFor({ timeout: 180000 });
      await page.getByRole("button", { name: /Place another order/ }).click();
    });
  }
  await step("sell all at the fund", async () => {
    await page.getByRole("button", { name: "Sell", exact: true }).click();
    await page.locator(".grb-order-presets").getByRole("button", { name: "All", exact: true }).click();
    await page.waitForFunction(() => { const r = document.querySelector('input[name="wallet-venue"][value="fund"]'); return r && !r.disabled; }, null, { timeout: 60000 });
    await page.locator('input[name="wallet-venue"][value="fund"]').check({ force: true });
    await page.getByRole("button", { name: /Review order/ }).click();
    await page.getByRole("button", { name: /Confirm in wallet/ }).click();
    await page.getByText(/Order filled|Taken out of your basket/).first().waitFor({ timeout: 180000 });
  });
  await step("portfolio shows the wallet", async () => {
    await page.goto(SITE + "/portfolio", { waitUntil: "domcontentloaded" });
    await page.getByText(account.address.slice(0, 6), { exact: false }).first().waitFor({ timeout: 60000 });
  });
} catch {}
console.log("transactions", sent.length, sent.join(" "));
console.log("problems", JSON.stringify([...new Set(problems)].slice(0, 20), null, 1));
await browser.close();
