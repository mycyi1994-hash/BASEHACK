/** Cloudflare Worker entry point for the vinext-starter template. */
import { handleImageOptimization, DEFAULT_DEVICE_SIZES, DEFAULT_IMAGE_SIZES } from "vinext/server/image-optimization";
import handler from "vinext/server/app-router-entry";
import { navRecordOutcome, runMag7NavCycle } from "../lib/engine/runner";
import type { EngineEnv } from "../lib/engine/types";
import { ACTIVITY_CRON, runActivityIndex, runLpMarkout } from "../lib/stocks/activity-index";
import { POOLS_CRON, runPoolsSnapshot } from "../lib/stocks/pools-api";
import { runNavSnapshot } from "../lib/stocks/nav-api";
import { COUNTRY_HEADER, cloudflareCountry, geoblock, normalizeCountry } from "../lib/geoblock";
import { withHeartbeat } from "../lib/engine/heartbeat";
import { NOT_DEPLOYED } from "../lib/deployment";
import { frameAncestors, miniappManifestResponse } from "../lib/miniapp";
import { installServerRpc } from "../lib/rpc/server";

interface Env extends EngineEnv {
  ASSETS: Fetcher;
  IMAGES: {
    input(stream: ReadableStream): {
      transform(options: Record<string, unknown>): {
        output(options: { format: string; quality: number }): Promise<{ response(): Response }>;
      };
    };
  };
}

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

interface ScheduledController {
  scheduledTime: number;
  cron: string;
  noRetry(): void;
}

// The dev server's country for local QA (build/dev-country.ts). Vite compiles this to the empty
// string in every build, so the branch below is dead code in a deployed Worker and no variable,
// secret or header can bring it back; `vinext dev` alone may carry DEV_COUNTRY_OVERRIDE.
declare const __DEV_COUNTRY_OVERRIDE__: string | undefined;
const DEV_COUNTRY: string | null = typeof __DEV_COUNTRY_OVERRIDE__ === "string" && __DEV_COUNTRY_OVERRIDE__ !== "" ? normalizeCountry(__DEV_COUNTRY_OVERRIDE__) : null;

// Image security config. SVG sources with .svg extension auto-skip the
// optimization endpoint on the client side (served directly, no proxy).
// To route SVGs through the optimizer (with security headers), set
// dangerouslyAllowSVG: true in next.config.js and uncomment below:
// const imageConfig: ImageConfig = { dangerouslyAllowSVG: true };

// A fresh nonce for every request, on every script the pages write. The script policy built on it
// (this site's own files, or inline with the nonce) is reported, not yet enforced: enforced, it also
// refuses eval in a wallet's injected provider (measured with a test extension), so it waits for a
// test with the wallets people use, in their extensions and mobile apps. ('strict-dynamic' would also
// refuse the module preloads React writes without the nonce.)
function scriptNonce(): string {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
}

const scriptPolicy = (nonce: string) => `script-src 'self' 'nonce-${nonce}'`;

// vinext puts the nonce of the request's Content-Security-Policy header on every inline script it
// writes, and the root layout reads x-nonce for its own; both are set here, whatever the client sent,
// and so is the visitor's country.
function withNonce(request: Request, nonce: string, country: string | null): Request {
  const headers = new Headers(request.headers);
  headers.set("Content-Security-Policy", scriptPolicy(nonce));
  headers.set("x-nonce", nonce);
  // The visitor's country as Cloudflare saw it, for the eligibility API; never a client's own value.
  headers.delete(COUNTRY_HEADER);
  if (country) headers.set(COUNTRY_HEADER, country);
  return new Request(request, { headers });
}

// Headers on every response. Pages refuse to be framed, so another site cannot lay its own page
// over a wallet prompt; the badges under /embed/ are made to be framed anywhere. MINIAPP_FRAME_ANCESTORS
// may name https origins (a Farcaster web client) that may frame the pages (lib/miniapp.ts).
function withSecurityHeaders(response: Response, pathname: string, nonce: string, ancestors: readonly string[] = []): Response {
  const embeddable = pathname.startsWith("/embed/");
  const headers = new Headers(response.headers);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  headers.set("Strict-Transport-Security", "max-age=31536000");
  headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()");
  headers.set("Content-Security-Policy", `frame-ancestors ${embeddable ? "*" : ancestors.length ? ancestors.join(" ") : "'none'"}; base-uri 'self'; object-src 'none'; form-action 'self'`);
  headers.set("Content-Security-Policy-Report-Only", scriptPolicy(nonce));
  if (embeddable || ancestors.length) headers.delete("X-Frame-Options");
  else headers.set("X-Frame-Options", "DENY");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

const worker = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    // Every server-side read of Base and Base Sepolia goes through the failover transport (lib/rpc/).
    installServerRpc(env);
    const url = new URL(request.url);
    const nonce = scriptNonce();

    if (url.pathname === "/_vinext/image") {
      const allowedWidths = [...DEFAULT_DEVICE_SIZES, ...DEFAULT_IMAGE_SIZES];
      return withSecurityHeaders(await handleImageOptimization(request, {
        fetchAsset: (path) => env.ASSETS.fetch(new Request(new URL(path, request.url))),
        transformImage: async (body, { width, format, quality }) => {
          const result = await env.IMAGES.input(body).transform(width > 0 ? { width } : {}).output({ format, quality });
          return result.response();
        },
      }, allowedWidths), url.pathname, nonce);
    }

    // The Farcaster mini app manifest, from config (lib/miniapp.ts).
    const manifest = miniappManifestResponse(request, env);
    if (manifest) return withSecurityHeaders(manifest, url.pathname, nonce);
    const ancestors = frameAncestors(env);

    // The US geoblock (lib/geoblock.ts): transacting paths answer 451 to the United States and its
    // territories; everything that reads stays open.
    const country = DEV_COUNTRY ?? cloudflareCountry(request);
    const blocked = await geoblock(request, country);
    if (blocked) return withSecurityHeaders(blocked, url.pathname, nonce);

    // Public reads must not consume the database's write budget or start trades.
    // Pricing runs on the cron schedule or through the authenticated operator API.
    return withSecurityHeaders(await handler.fetch(withNonce(request, nonce, country), env, ctx), url.pathname, nonce, ancestors);
  },

  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    if (!env.DB) {
      controller.noRetry();
      return;
    }
    installServerRpc(env);
    // Each job stores a heartbeat (lib/engine/heartbeat.ts) with one line on what the run did, for
    // the status page, and still fails loudly when it throws.
    const skipped = `skipped: ${NOT_DEPLOYED}`;
    // Snapshots for the public NAV and pools APIs, every minute, apart from the NAV record; each
    // job apart, so a failure in one leaves the other.
    if (controller.cron === POOLS_CRON) {
      ctx.waitUntil(withHeartbeat(env, "pools-snapshot", async () => (await runPoolsSnapshot(env)) ? "snapshot stored" : skipped).catch((error) => {
        console.error("Basegate pools snapshot failed", error);
        throw error;
      }));
      ctx.waitUntil(withHeartbeat(env, "nav-snapshot", async () => (await runNavSnapshot(env)) ? "snapshot stored" : skipped).catch((error) => {
        console.error("Basegate NAV snapshot failed", error);
        throw error;
      }));
      return;
    }
    // Market activity has a cron of its own, so its reads never hold up the NAV record.
    if (controller.cron === ACTIVITY_CRON) {
      ctx.waitUntil(withHeartbeat(env, "market-activity", async () => {
        const result = await runActivityIndex(env);
        return "skipped" in result ? skipped : `indexed to Base Sepolia block ${result.toBlock} (${result.rows} rows kept)`;
      }).catch((error) => {
        console.error("Basegate market activity run failed", error);
        throw error;
      }));
      // The pools' results for their providers: apart, so a failure in either leaves the other.
      ctx.waitUntil(withHeartbeat(env, "pool-results", async () => {
        const result = await runLpMarkout(env);
        return "skipped" in result ? skipped : `carried to Base Sepolia block ${result.toBlock} (${result.navRecords} NAV records)`;
      }).catch((error) => {
        console.error("Basegate pool results run failed", error);
        throw error;
      }));
      return;
    }
    // The MAG7 NAV record only: the earlier engine's paper strategies run through the operator API.
    ctx.waitUntil(withHeartbeat(env, "nav-record", async () => navRecordOutcome(await runMag7NavCycle(env))).catch((error) => {
      console.error("Basegate scheduled NAV record failed", error);
      throw error;
    }));
  },
};

export default worker;
