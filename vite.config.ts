import { execFileSync } from "node:child_process";
import vinext from "vinext";
import { defineConfig } from "vite";
import hostingConfig from "./.openai/hosting.json";
import { sites } from "./build/sites-vite-plugin";
import { devCountryDefine } from "./build/dev-country";

const SITE_CREATOR_PLACEHOLDER_DATABASE_ID =
  "00000000-0000-4000-8000-000000000000";

const { d1, r2 } = hostingConfig;

// macOS Seatbelt blocks FSEvents, so Codex previews need polling for HMR.
const isCodexSeatbeltSandbox = process.env.CODEX_SANDBOX === "seatbelt";

// Sites fills in the worker and database at deploy time. A direct
// `wrangler deploy` to Cloudflare Workers names them here instead.
const workerName = process.env.CLOUDFLARE_WORKER_NAME;
const d1DatabaseName = process.env.CLOUDFLARE_D1_DATABASE_NAME;
const d1DatabaseId = process.env.CLOUDFLARE_D1_DATABASE_ID;

// The build's version, shown on /status: the commit being built (APP_COMMIT or GITHUB_SHA when the
// build has no git checkout), and whether the tree had uncommitted changes.
function git(args: string[]): string | null {
  try { return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return null; }
}
const appCommit = process.env.APP_COMMIT || process.env.GITHUB_SHA || git(["rev-parse", "HEAD"]) || "";
const appCommitDirty = process.env.APP_COMMIT ? "false" : String((git(["status", "--porcelain"]) ?? "") !== "");

const localBindingConfig = {
  ...(workerName ? { name: workerName } : {}),
  main: "./worker/index.ts",
  // global_fetch_strictly_public lets the engine reach a settlement relayer
  // Worker on the same Cloudflare account through its workers.dev URL, which
  // otherwise fails with Cloudflare error 1042.
  compatibility_flags: ["nodejs_compat", "global_fetch_strictly_public"],
  // Non-secret settings. BASE_BUILDER_CODE is the Base Builder Code (lib/builder-code.ts), taken from
  // the build's environment so a deploy never blanks it; empty means no attribution suffix.
  // ONE_CLICK_BUY_ENABLED is "true": the owner approved enabling the one-click basket buy on Base
  // mainnet on 29 Nov 2026. It is a real-money path from the visitor's own wallet, behind its caps and
  // gates (lib/oneclick/route.ts); set it to "false" here and redeploy to switch it off.
  // MINIAPP_* fill the Farcaster mini app manifest (lib/miniapp.ts); the account association is absent
  // until the owner signs it for the domain.
  // APP_COMMIT, APP_COMMIT_DIRTY and APP_BUILT_AT are the build's version, for /status (lib/status.ts).
  vars: {
    APP_COMMIT: appCommit,
    APP_COMMIT_DIRTY: appCommitDirty,
    APP_BUILT_AT: new Date().toISOString(),
    BASE_BUILDER_CODE: process.env.BASE_BUILDER_CODE ?? "",
    ONE_CLICK_BUY_ENABLED: "true",
    ONE_CLICK_MAX_USD: process.env.ONE_CLICK_MAX_USD ?? "25",
    ONE_CLICK_DAILY_USD: process.env.ONE_CLICK_DAILY_USD ?? "50",
    ONE_CLICK_MAX_SLIPPAGE_BPS: process.env.ONE_CLICK_MAX_SLIPPAGE_BPS ?? "50",
    MINIAPP_HOME_URL: process.env.MINIAPP_HOME_URL ?? "",
    MINIAPP_FRAME_ANCESTORS: process.env.MINIAPP_FRAME_ANCESTORS ?? "",
    MINIAPP_ACCOUNT_ASSOCIATION_HEADER: process.env.MINIAPP_ACCOUNT_ASSOCIATION_HEADER ?? "",
    MINIAPP_ACCOUNT_ASSOCIATION_PAYLOAD: process.env.MINIAPP_ACCOUNT_ASSOCIATION_PAYLOAD ?? "",
    MINIAPP_ACCOUNT_ASSOCIATION_SIGNATURE: process.env.MINIAPP_ACCOUNT_ASSOCIATION_SIGNATURE ?? "",
  },
  d1_databases: d1
    ? [
        {
          binding: d1,
          database_name: d1DatabaseName || "site-creator-d1",
          database_id: d1DatabaseId || SITE_CREATOR_PLACEHOLDER_DATABASE_ID,
        },
      ]
    : [],
  r2_buckets: r2
    ? [
        {
          binding: r2,
          bucket_name: "site-creator-r2",
        },
      ]
    : [],
  triggers: {
    // The engine cycle and NAV record every five minutes; market activity four minutes past
    // (ACTIVITY_CRON in lib/stocks/activity-index.ts); a snapshot of the pools for the public
    // pools API every minute (POOLS_CRON in lib/stocks/pools-api.ts).
    crons: ["*/5 * * * *", "4-59/5 * * * *", "* * * * *"],
  },
};

export default defineConfig(async ({ command }) => {
  // Keep Wrangler and Miniflare state project-local. These are non-secret tool
  // settings; application environment belongs in ignored `.env*` files.
  process.env.WRANGLER_WRITE_LOGS ??= "false";
  process.env.WRANGLER_LOG_PATH ??= ".wrangler/logs";
  process.env.MINIFLARE_REGISTRY_PATH ??= ".wrangler/registry";

  // Wrangler snapshots its log path while the Cloudflare plugin is imported.
  const { cloudflare } = await import("@cloudflare/vite-plugin");

  return {
    // Local QA only (build/dev-country.ts): the dev server may report another country than
    // Miniflare's; a build always compiles the empty string, so a deployed Worker has no override.
    define: { __DEV_COUNTRY_OVERRIDE__: JSON.stringify(devCountryDefine(command, process.env)) },
    server: isCodexSeatbeltSandbox
      ? { watch: { useFsEvents: false, usePolling: true } }
      : undefined,
    plugins: [
      vinext(),
      sites(),
      cloudflare({
        viteEnvironment: { name: "rsc", childEnvironments: ["ssr"] },
        config: localBindingConfig,
      }),
    ],
  };
});
