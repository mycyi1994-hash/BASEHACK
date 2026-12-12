import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { accountAssociation, frameAncestors, miniappEmbeds, miniappManifest, miniappManifestResponse, miniappOrigin } from "../lib/miniapp.ts";
import { MINIAPP_WALLET_ID, connectMiniApp, currentMiniAppWallet, mightBeMiniApp, onMiniAppWallet, setMiniAppWallet, walletOptions } from "../lib/wallet/providers.ts";

const b64url = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const SIGNED = (domain, type = "custody") => ({
  MINIAPP_ACCOUNT_ASSOCIATION_HEADER: b64url({ fid: 12345, type, key: "0x2cd85a093261f59270804a6ea697ceA4CeBEcafE" }),
  MINIAPP_ACCOUNT_ASSOCIATION_PAYLOAD: b64url({ domain }),
  MINIAPP_ACCOUNT_ASSOCIATION_SIGNATURE: Buffer.from("not-a-real-signature-for-tests").toString("base64"),
});
const https = (value) => /^https:\/\//.test(value);
const pngSize = (path) => { const data = readFileSync(new URL(`../public${path}`, import.meta.url)); assert.equal(data.subarray(1, 4).toString(), "PNG"); return [data.readUInt32BE(16), data.readUInt32BE(20)]; };

test("the manifest has the spec's fields within its limits, and no account association until the owner signs one", () => {
  const manifest = miniappManifest({}, "https://grabit.example");
  assert.equal(manifest.accountAssociation, undefined, "nothing claimed before it is signed");
  const app = manifest.miniapp;
  assert.equal(app.version, "1");
  assert.ok(app.name.length <= 32 && app.subtitle.length <= 30 && app.description.length <= 170 && app.tagline.length <= 30 && app.ogTitle.length <= 30 && app.ogDescription.length <= 100);
  assert.ok(app.tags.length <= 5 && app.tags.every(tag => tag.length <= 20 && !/\s/.test(tag)));
  assert.equal(app.primaryCategory, "finance");
  for (const key of ["iconUrl", "homeUrl", "splashImageUrl", "ogImageUrl"]) assert.ok(https(app[key]) && app[key].length <= 1024, key);
  assert.equal(app.homeUrl, "https://grabit.example/");
  assert.match(app.splashBackgroundColor, /^#[0-9a-f]{6}$/i);
  assert.deepEqual(app.requiredChains, ["eip155:84532", "eip155:8453"]);
  assert.deepEqual(app.requiredCapabilities, ["wallet.getEthereumProvider"]);
  assert.equal(app.noindex, true, "unsigned, it asks not to be listed");
  // The images exist at the sizes the spec asks: a square icon, a 200 × 200 splash, a 3:2 embed.
  assert.deepEqual(pngSize("/miniapp/icon.png"), [1024, 1024]);
  assert.deepEqual(pngSize("/miniapp/splash.png"), [200, 200]);
  const [width, height] = pngSize("/miniapp/embed.png");
  assert.equal(width * 2, height * 3);
});

test("the association comes from config, only whole and only for the manifest's own domain", () => {
  const signed = miniappManifest({ ...SIGNED("grabit.example"), MINIAPP_HOME_URL: "https://grabit.example" }, "https://grabit-base.workers.dev");
  assert.deepEqual(signed.accountAssociation, { header: SIGNED("grabit.example").MINIAPP_ACCOUNT_ASSOCIATION_HEADER, payload: SIGNED("grabit.example").MINIAPP_ACCOUNT_ASSOCIATION_PAYLOAD, signature: SIGNED("grabit.example").MINIAPP_ACCOUNT_ASSOCIATION_SIGNATURE });
  assert.equal(signed.miniapp.noindex, undefined);
  assert.equal(signed.miniapp.homeUrl, "https://grabit.example/");
  // Signed for another domain, a part missing, or an unknown header type: left out.
  assert.equal(accountAssociation(SIGNED("other.example"), "grabit.example"), null);
  assert.equal(accountAssociation(SIGNED("www.grabit.example"), "grabit.example"), null);
  assert.equal(accountAssociation({ ...SIGNED("grabit.example"), MINIAPP_ACCOUNT_ASSOCIATION_SIGNATURE: "" }, "grabit.example"), null);
  assert.equal(accountAssociation(SIGNED("grabit.example", "app"), "grabit.example"), null);
  assert.equal(accountAssociation({ ...SIGNED("grabit.example"), MINIAPP_ACCOUNT_ASSOCIATION_PAYLOAD: "%%%" }, "grabit.example"), null);
  // Only an https origin with no path is taken from config.
  assert.equal(miniappOrigin({ MINIAPP_HOME_URL: "http://grabit.example" }, "https://x.example"), "https://x.example");
  assert.equal(miniappOrigin({ MINIAPP_HOME_URL: "https://grabit.example/start" }, "https://x.example"), "https://x.example");
  assert.equal(miniappOrigin({ MINIAPP_HOME_URL: "https://grabit.example/" }, "https://x.example"), "https://grabit.example");
});

test("GET /.well-known/farcaster.json is served as JSON; other paths are left to the app", async () => {
  const response = miniappManifestResponse(new Request("https://grabit.example/.well-known/farcaster.json"), {});
  assert.equal(response.status, 200);
  assert.match(response.headers.get("Content-Type"), /application\/json/);
  const body = await response.json();
  assert.equal(body.miniapp.name, "Basegate");
  assert.equal(miniappManifestResponse(new Request("https://grabit.example/start"), {}), null);
  assert.equal(miniappManifestResponse(new Request("https://grabit.example/.well-known/farcaster.json", { method: "POST" }), {}).status, 405);
  // The Worker serves it before the app.
  assert.match(readFileSync(new URL("../worker/index.ts", import.meta.url), "utf8"), /miniappManifestResponse\(request, env\)/);
});

test("the embed meta tags: fc:miniapp with launch_miniapp and the legacy fc:frame with launch_frame", () => {
  const tags = miniappEmbeds("https://grabit.example");
  const miniapp = JSON.parse(tags["fc:miniapp"]);
  const frame = JSON.parse(tags["fc:frame"]);
  assert.equal(miniapp.version, "1");
  assert.equal(miniapp.imageUrl, "https://grabit.example/miniapp/embed.png");
  assert.ok(miniapp.button.title.length <= 32);
  assert.equal(miniapp.button.action.type, "launch_miniapp");
  assert.equal(frame.button.action.type, "launch_frame");
  assert.equal(miniapp.button.action.name, "Basegate");
  assert.equal(miniapp.button.action.url, undefined, "the shared page opens itself");
  assert.equal(miniapp.button.action.splashImageUrl, "https://grabit.example/miniapp/splash.png");
});

test("framing stays refused unless https origins are configured", () => {
  assert.deepEqual(frameAncestors({}), []);
  assert.deepEqual(frameAncestors({ MINIAPP_FRAME_ANCESTORS: "https://farcaster.xyz, http://evil.example, https://x.example/path, *" }), ["https://farcaster.xyz"]);
});

test("the mini app wallet joins the provider abstraction: first in the picker, ready() called, nothing loaded outside a host", async () => {
  const host = { request: async () => [] };
  const options = walletOptions([], null, host);
  assert.equal(options[0].id, MINIAPP_WALLET_ID);
  assert.equal(options[0].kind, "miniapp");
  assert.equal(options[0].provider, host);
  assert.equal(walletOptions([], null).some(option => option.kind === "miniapp"), false);

  assert.equal(mightBeMiniApp({ parent: "p", self: "s" }), true, "framed");
  assert.equal(mightBeMiniApp({ ReactNativeWebView: {} }), true, "a mobile WebView");
  const top = {}; top.parent = top; top.self = top;
  assert.equal(mightBeMiniApp(top), false);

  const calls = [];
  const sdk = (inside, provider = host) => async () => ({ sdk: { isInMiniApp: async () => { calls.push("isInMiniApp"); return inside; }, actions: { ready: async () => { calls.push("ready"); } }, wallet: { getEthereumProvider: async () => { calls.push("getEthereumProvider"); return provider; } } } });
  assert.deepEqual(await connectMiniApp(sdk(true)), { inMiniApp: true, provider: host });
  assert.deepEqual(calls, ["isInMiniApp", "ready", "getEthereumProvider"]);
  calls.length = 0;
  assert.deepEqual(await connectMiniApp(sdk(false)), { inMiniApp: false, provider: null });
  assert.deepEqual(calls, ["isInMiniApp"], "outside a host, ready() is not called");
  assert.deepEqual(await connectMiniApp(sdk(true, null)), { inMiniApp: true, provider: null });

  const seen = [];
  const stop = onMiniAppWallet(provider => seen.push(provider));
  setMiniAppWallet(host);
  assert.equal(currentMiniAppWallet(), host);
  stop();
  setMiniAppWallet(null);
  assert.deepEqual(seen, [host]);
});
