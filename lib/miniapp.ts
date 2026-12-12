/**
 * Basegate as a Farcaster mini app: the manifest at `/.well-known/farcaster.json`, served by the
 * Worker (worker/index.ts) from config, and the `fc:miniapp` / `fc:frame` embed meta tags every page
 * carries (app/layout.tsx).
 *
 * The specification is Farcaster's, https://miniapps.farcaster.xyz (llms-full.txt and the
 * `@farcaster/miniapp-core` schemas `manifest.ts` and `embeds.ts` on GitHub, read 28 Nov 2026):
 *
 * - Manifest: `accountAssociation` (a JSON Farcaster Signature `{ header, payload, signature }`,
 *   each base64url, whose payload is `{ domain }` equal to the exact host serving the manifest, signed
 *   by the owner's Farcaster custody or auth address) and `miniapp` (`version` "1", `name` ≤ 32,
 *   `iconUrl`, `homeUrl`, and optional `splashImageUrl`, `splashBackgroundColor`, `subtitle` ≤ 30,
 *   `description` ≤ 170, `primaryCategory`, `tags` (≤ 5, each ≤ 20, no spaces), `tagline` ≤ 30,
 *   `ogTitle` ≤ 30, `ogDescription` ≤ 100, `ogImageUrl`, `noindex`, `requiredChains` (CAIP-2),
 *   `requiredCapabilities`). The schema requires `accountAssociation`; the owner signs it for the
 *   domain (MINIAPP_ACCOUNT_ASSOCIATION_*). Until then the manifest leaves it out and says
 *   `noindex: true`, so it claims no ownership and asks not to be listed.
 * - Embed: `{ version: "1", imageUrl (3:2), button: { title ≤ 32, action: { type: "launch_miniapp"
 *   (or "launch_frame" in the legacy `fc:frame` tag), name, url?, splashImageUrl?,
 *   splashBackgroundColor? } } }`. Without `url` the action opens the page that was shared.
 * - The app must call `sdk.actions.ready()` once loaded, or the host keeps its splash screen; the
 *   wallet is `sdk.wallet.getEthereumProvider()`, an EIP-1193 provider (app/product-ui/MiniApp.tsx).
 *
 * Base's own docs (docs.base.org, "Migrated and Deprecated Products", read 28 Nov 2026) say MiniKit
 * and Base App mini apps are sunset: Base App, renamed Coinbase Wallet, opens standard web apps in its
 * in-app browser with no manifest, and apps are listed by registering on the Base Dashboard. So this
 * manifest is for Farcaster clients; in Coinbase Wallet the site works as a web page and its injected
 * wallet is found like any other.
 */

export const MINIAPP_NAME = "Basegate";
export const MINIAPP_SPLASH_BACKGROUND = "#f7f8fa";
export const MINIAPP_COPY = {
  subtitle: "Programmable stock markets",
  // The project's one sentence (lib/positioning.ts), cut to the manifest's 170 characters, with what a store listing must say of the demo.
  description: "Programmable stock markets on Base, built for when the NAV feeds freeze. Demo basket MAG7 tracks seven stocks and holds none. Demo funds, no value. Not for U.S. persons.",
  tagline: "Correct when the oracle sleeps",
  ogTitle: "Basegate · Stocks on Base",
  ogDescription: "Stock markets on Base built for the hours the NAV feeds are frozen. Demo funds, no value.",
  buttonTitle: "Open Basegate",
  tags: ["base", "stocks", "oracle", "nav", "demo"],
} as const;
/** Base Sepolia (the demo) and Base mainnet (prices, Portfolio, Indexes), as CAIP-2. */
export const MINIAPP_CHAINS = ["eip155:84532", "eip155:8453"] as const;

type MiniAppEnv = { MINIAPP_HOME_URL?: string; MINIAPP_ACCOUNT_ASSOCIATION_HEADER?: string; MINIAPP_ACCOUNT_ASSOCIATION_PAYLOAD?: string; MINIAPP_ACCOUNT_ASSOCIATION_SIGNATURE?: string; MINIAPP_FRAME_ANCESTORS?: string };

const base64url = /^[A-Za-z0-9_-]+={0,2}$/;
const base64 = /^[A-Za-z0-9+/_-]+={0,2}$/;

function decodeBase64Url(value: string): string | null {
  try { return atob(value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=")); } catch { return null; }
}

/** The origin the manifest names: MINIAPP_HOME_URL when it is an https origin with no path, else the request's own. */
export function miniappOrigin(env: MiniAppEnv, requestOrigin: string): string {
  const configured = (env.MINIAPP_HOME_URL ?? "").trim();
  try {
    const url = new URL(configured);
    if (url.protocol === "https:" && (url.pathname === "/" || url.pathname === "") && !url.search && !url.hash) return url.origin;
  } catch { /* Not set or not a URL: the request's origin. */ }
  return requestOrigin;
}

export type AccountAssociation = { header: string; payload: string; signature: string };

/**
 * The owner's signed association, only when all three parts are set, well formed, and the payload's
 * domain is exactly the manifest's host; null otherwise, so the manifest never names a domain it was
 * not signed for. The signature itself is checked by the Farcaster client, not here.
 */
export function accountAssociation(env: MiniAppEnv, host: string): AccountAssociation | null {
  const header = (env.MINIAPP_ACCOUNT_ASSOCIATION_HEADER ?? "").trim();
  const payload = (env.MINIAPP_ACCOUNT_ASSOCIATION_PAYLOAD ?? "").trim();
  const signature = (env.MINIAPP_ACCOUNT_ASSOCIATION_SIGNATURE ?? "").trim();
  if (!header || !payload || !signature || !base64url.test(header) || !base64url.test(payload) || !base64.test(signature)) return null;
  try {
    const decoded = JSON.parse(decodeBase64Url(payload) ?? "") as { domain?: unknown };
    const head = JSON.parse(decodeBase64Url(header) ?? "") as { type?: unknown; fid?: unknown };
    if (decoded.domain !== host || (head.type !== "custody" && head.type !== "auth")) return null;
  } catch {
    return null;
  }
  return { header, payload, signature };
}

export function miniappManifest(env: MiniAppEnv, requestOrigin: string) {
  const origin = miniappOrigin(env, requestOrigin);
  const association = accountAssociation(env, new URL(origin).host);
  return {
    ...(association ? { accountAssociation: association } : {}),
    miniapp: {
      version: "1",
      name: MINIAPP_NAME,
      iconUrl: `${origin}/miniapp/icon.png`,
      homeUrl: `${origin}/`,
      splashImageUrl: `${origin}/miniapp/splash.png`,
      splashBackgroundColor: MINIAPP_SPLASH_BACKGROUND,
      subtitle: MINIAPP_COPY.subtitle,
      description: MINIAPP_COPY.description,
      primaryCategory: "finance",
      tags: [...MINIAPP_COPY.tags],
      tagline: MINIAPP_COPY.tagline,
      ogTitle: MINIAPP_COPY.ogTitle,
      ogDescription: MINIAPP_COPY.ogDescription,
      ogImageUrl: `${origin}/miniapp/embed.png`,
      requiredChains: [...MINIAPP_CHAINS],
      requiredCapabilities: ["wallet.getEthereumProvider"],
      // Unsigned, the app asks not to be listed in Farcaster's discovery.
      ...(association ? {} : { noindex: true }),
    },
  };
}

/** GET /.well-known/farcaster.json; null for any other path. */
export function miniappManifestResponse(request: Request, env: MiniAppEnv): Response | null {
  const url = new URL(request.url);
  if (url.pathname !== "/.well-known/farcaster.json") return null;
  if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  return new Response(request.method === "HEAD" ? null : JSON.stringify(miniappManifest(env, url.origin), null, 2), {
    status: 200,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "public, max-age=300", "Access-Control-Allow-Origin": "*" },
  });
}

/** The page embed: `fc:miniapp` (launch_miniapp) and the legacy `fc:frame` (launch_frame). No url: the shared page opens. */
export function miniappEmbeds(origin: string) {
  const action = { name: MINIAPP_NAME, splashImageUrl: `${origin}/miniapp/splash.png`, splashBackgroundColor: MINIAPP_SPLASH_BACKGROUND };
  const embed = (type: "launch_miniapp" | "launch_frame") => ({ version: "1", imageUrl: `${origin}/miniapp/embed.png`, button: { title: MINIAPP_COPY.buttonTitle, action: { type, ...action } } });
  return { "fc:miniapp": JSON.stringify(embed("launch_miniapp")), "fc:frame": JSON.stringify(embed("launch_frame")) };
}

/**
 * Origins allowed to frame the pages (a Farcaster web client shows a mini app in an iframe), from
 * MINIAPP_FRAME_ANCESTORS: https origins only, comma separated. Empty by default: pages refuse every
 * frame, so another site cannot lay its page over a wallet prompt; mobile clients use a WebView and
 * need none of this.
 */
export function frameAncestors(env: MiniAppEnv): string[] {
  return (env.MINIAPP_FRAME_ANCESTORS ?? "").split(",").map(value => value.trim()).filter(value => {
    try { const url = new URL(value); return url.protocol === "https:" && url.origin === value; } catch { return false; }
  });
}
