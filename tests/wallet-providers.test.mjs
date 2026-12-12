import "./fixtures/deployment.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import {
  BASE_ACCOUNT_ID, LEGACY_INJECTED_ID, WALLET_CHOICE_KEY, baseAccountOptions, discoverWallets, isSmartWallet, loadBaseAccount,
  markSmartWallet, readChoice, restoreChoice, walletOptions, writeChoice,
} from "../lib/wallet/providers.ts";
import { sendWalletTransaction } from "../lib/stocks/wallet-send.ts";

const ICON = "data:image/svg+xml;base64,PHN2Zy8+";
const provider = (name) => ({ name, request: async () => [] });
const detail = (rdns, name, wallet = provider(name), icon = ICON) => ({ info: { uuid: `${rdns}-uuid`, name, icon, rdns }, provider: wallet });

/** A window stand-in: each wallet announces itself when asked, as EIP-6963 says. */
function page(wallets) {
  const target = new EventTarget();
  target.addEventListener("eip6963:requestProvider", () => {
    for (const entry of wallets) target.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail: entry }));
  });
  return target;
}

test("EIP-6963 discovery asks every wallet to announce itself, keeps one per rdns and ignores malformed announcements", () => {
  const first = detail("io.metamask", "MetaMask");
  const again = detail("io.metamask", "MetaMask", first.provider);
  const coinbase = detail("com.coinbase.wallet", "Coinbase Wallet");
  const target = page([first, { info: { name: "No provider" } }, coinbase, again]);
  let seen = [];
  const stop = discoverWallets(target, (wallets) => { seen = wallets; });
  assert.deepEqual(seen.map((entry) => entry.info.rdns), ["io.metamask", "com.coinbase.wallet"]);
  // A wallet that loads later announces on its own, and is added.
  target.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail: detail("app.rabby", "Rabby") }));
  assert.deepEqual(seen.map((entry) => entry.info.name), ["MetaMask", "Coinbase Wallet", "Rabby"]);
  stop();
  target.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail: detail("app.other", "Other") }));
  assert.equal(seen.length, 3, "nothing is heard after stopping");
});

test("the options are the announced wallets, then window.ethereum when it announced nothing, then Base Account", () => {
  const metamask = detail("io.metamask", "MetaMask");
  // window.ethereum is the announced MetaMask: offered once.
  assert.deepEqual(walletOptions([metamask], metamask.provider).map((option) => option.id), ["eip6963:io.metamask", BASE_ACCOUNT_ID]);
  // A legacy wallet that announces nothing is still offered.
  const legacy = provider("legacy");
  const options = walletOptions([metamask], legacy);
  assert.deepEqual(options.map((option) => [option.id, option.kind, option.name]), [["eip6963:io.metamask", "injected", "MetaMask"], [LEGACY_INJECTED_ID, "injected", "Browser wallet"], [BASE_ACCOUNT_ID, "base-account", "Base Account"]]);
  assert.equal(options[1].provider, legacy);
  assert.equal(options[2].provider, null, "Base Account's provider is created only when it is picked");
  // No wallet at all: Base Account alone.
  assert.deepEqual(walletOptions([], undefined).map((option) => option.id), [BASE_ACCOUNT_ID]);
  // Only data: URI icons are shown; a remote URL is never loaded.
  assert.equal(walletOptions([detail("x.y", "X", provider("x"), "https://tracker.example/icon.png")], null)[0].icon, null);
  assert.equal(options[0].icon, ICON);
});

test("the remembered choice is restored only while that wallet is on offer, and storage failures are ignored", () => {
  const metamask = detail("io.metamask", "MetaMask");
  const options = walletOptions([metamask], null);
  assert.equal(restoreChoice(options, "eip6963:io.metamask").provider, metamask.provider);
  assert.equal(restoreChoice(options, "eip6963:app.rabby"), null);
  assert.equal(restoreChoice(options, null), null);
  const store = new Map();
  const storage = { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, value), removeItem: (key) => store.delete(key) };
  writeChoice(storage, BASE_ACCOUNT_ID);
  assert.equal(store.get(WALLET_CHOICE_KEY), BASE_ACCOUNT_ID);
  assert.equal(readChoice(storage), BASE_ACCOUNT_ID);
  writeChoice(storage, null);
  assert.equal(readChoice(storage), null);
  const blocked = { getItem: () => { throw new Error("SecurityError"); }, setItem: () => { throw new Error("SecurityError"); }, removeItem: () => { throw new Error("SecurityError"); } };
  assert.equal(readChoice(blocked), null);
  assert.doesNotThrow(() => writeChoice(blocked, "x"));
  assert.equal(readChoice(null), null);
});

test("Base Account is created from the SDK on first use, for Base Sepolia and Base, once per page, and marked a smart wallet", async () => {
  // Base Sepolia first (the default chain), then Base mainnet, where the Index Builder sends createIndex.
  assert.deepEqual(baseAccountOptions("https://grabit.test", 84532, null), { appName: "Basegate", appLogoUrl: "https://grabit.test/favicon.svg", appChainIds: [84532, 8453], preference: { telemetry: false } });
  assert.deepEqual(baseAccountOptions("https://grabit.test", 8453, null).appChainIds, [8453]);
  const suffix = "0x6263010080218021802180218021802180218021";
  assert.deepEqual(baseAccountOptions("https://grabit.test", 84532, suffix).preference, { telemetry: false, attribution: { dataSuffix: suffix } });
  // A failed download is not kept: the next pick loads again.
  await assert.rejects(loadBaseAccount("https://grabit.test", 84532, null, async () => { throw new Error("offline"); }), /offline/);
  const created = [];
  const sdkProvider = provider("base-account");
  const load = async () => ({ createBaseAccountSDK: (options) => { created.push(options); return { getProvider: () => sdkProvider }; } });
  const first = await loadBaseAccount("https://grabit.test", 84532, null, load);
  const second = await loadBaseAccount("https://grabit.test", 84532, null, load);
  assert.equal(first, sdkProvider);
  assert.equal(second, first);
  assert.equal(created.length, 1);
  assert.deepEqual(created[0].appChainIds, [84532, 8453]);
  assert.equal(isSmartWallet(first), true);
  assert.equal(isSmartWallet(provider("injected")), false);
  assert.equal(isSmartWallet(null), false);
});

test("a smart wallet is asked to send the call itself, with no fee, nonce or raw signature of the app's", async () => {
  const requests = [];
  const smart = markSmartWallet({ request: async ({ method, params }) => { requests.push({ method, params }); if (method === "eth_sendTransaction") return `0x${"ab".repeat(32)}`; throw new Error(`unexpected ${method}`); } });
  const rpcCalls = [];
  const rpc = async (method) => { rpcCalls.push(method); throw new Error("the public RPC is not needed"); };
  const hash = await sendWalletTransaction(smart, "0x00000000000000000000000000000000000a11ce", { to: "0x000000000000000000000000000000000000f0d2", data: "0x4e71d92d" }, rpc);
  assert.equal(hash, `0x${"ab".repeat(32)}`);
  assert.deepEqual(requests.map((entry) => entry.method), ["eth_sendTransaction"]);
  assert.deepEqual(requests[0].params[0], { from: "0x00000000000000000000000000000000000a11ce", to: "0x000000000000000000000000000000000000f0d2", data: "0x4e71d92d", value: "0x0", chainId: "0x14a34" });
  assert.deepEqual(rpcCalls, []);
});
