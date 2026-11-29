/**
 * Deploy-day checklist for the three Workers and the app's pins. Prints names and states only, never
 * a value:
 *
 *   npm run deploy:check               # configs, pins and records on disk
 *   npm run deploy:check -- --remote   # also the secrets each deployed Worker has (wrangler secret list;
 *                                      # needs `wrangler login` or CLOUDFLARE_API_TOKEN)
 *
 * It checks:
 *   - the app Worker: the built config (dist/server/wrangler.json: name, D1 database id, crons,
 *     BASE_BUILDER_CODE) and the settings it reads at run time;
 *   - the relayer (relayer/wrangler.jsonc) and the keeper (relayer/wrangler.keeper.jsonc): vars, the
 *     relayer's D1 database id, and that the keeper's addresses are the pinned ones;
 *   - the pins: lib/deployment.ts (from lib/deployment-generated.ts) against
 *     onchain/deployments/base-sepolia.json and base-mainnet.json, for whatever is deployed or enabled.
 *
 * Exits 1 while anything required is missing or differs, so it can gate a deploy.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { BASE_MAINNET_DEPLOYMENT, BASE_SEPOLIA_DEPLOYMENT } from "../lib/deployment.ts";

const root = new URL("..", import.meta.url);
const remote = process.argv.includes("--remote");
const rows = [];
let failures = 0;
const row = (worker, item, state, note = "") => {
  if (state === "MISSING" || state === "MISMATCH") failures += 1;
  rows.push({ worker, item, state, note });
};
const read = path => readFileSync(new URL(path, root), "utf8");
const exists = path => existsSync(new URL(path, root));
const lower = value => (typeof value === "string" ? value.toLowerCase() : value);
const PLACEHOLDER_ID = /^0{8}-0{4}-[04]0{3}-[08]0{3}-0{12}$/;

/** JSON with // and /* comments (wrangler's jsonc), without touching strings. */
function parseJsonc(text) {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (char === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j;
    } else if (char === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i += 1;
      out += "\n";
    } else if (char === "/" && text[i + 1] === "*") {
      i = text.indexOf("*/", i + 2) + 1;
    } else out += char;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
}

/** Secret names of a deployed Worker, or null when not asked (--remote) or not readable. */
function secretNames(group, worker, config) {
  if (!remote) return null;
  try {
    const args = ["wrangler", "secret", "list", "--format", "json", ...(config ? ["-c", config] : ["--name", worker])];
    const output = execFileSync("npx", args, { cwd: config ? new URL("relayer/", root) : root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return new Set(JSON.parse(output).map(secret => secret.name));
  } catch (error) {
    row(group, "wrangler secret list", "unchecked", String(error.message).split("\n")[0].slice(0, 120));
    return null;
  }
}
function secrets(group, worker, names, required, config) {
  const found = secretNames(group, worker, config);
  for (const name of names) {
    if (found === null) row(group, `secret ${name}`, "unchecked", remote ? "" : "pass --remote to list the deployed Worker's secrets");
    else row(group, `secret ${name}`, found.has(name) ? "ok" : required.includes(name) ? "MISSING" : "optional", found.has(name) ? "set" : "not set");
  }
}

// ── pins against the records ─────────────────────────────────────────────────
const sepoliaRecord = exists("onchain/deployments/base-sepolia.json") ? JSON.parse(read("onchain/deployments/base-sepolia.json")) : null;
const mainnetRecord = exists("onchain/deployments/base-mainnet.json") ? JSON.parse(read("onchain/deployments/base-mainnet.json")) : null;
const pins = BASE_SEPOLIA_DEPLOYMENT;
const sepoliaPins = {
  registry: "GrabitNavRegistry", dollar: "GrabitDemoDollar", fund: "GrabitBasketFund", feed: "GrabitNavFeed", pool: "GrabitMag7Pool", arbitrage: "GrabitNavArbitrage",
  lending: "GrabitLendingMarket", callDesk: "GrabitCallDesk", putDesk: "GrabitPutDesk", sessionGuard: "GrabitSessionGuard",
};
if (!sepoliaRecord) {
  row("pins", "Base Sepolia", Object.keys(sepoliaPins).some(key => pins[key] !== null) ? "MISMATCH" : "not deployed", "no onchain/deployments/base-sepolia.json: run `npm run deploy:sepolia` in onchain/");
} else if (!sepoliaRecord.completedAt) {
  row("pins", "Base Sepolia", "MISSING", `the deployment is incomplete (${Object.values(sepoliaRecord.steps ?? {}).filter(step => step.status === "done").length} steps done): rerun \`npm run deploy:sepolia\` in onchain/ to resume`);
} else {
  for (const [pin, contract] of Object.entries(sepoliaPins)) {
    const recorded = lower(sepoliaRecord.contracts[contract]?.address);
    row("pins", `BASE_SEPOLIA_DEPLOYMENT.${pin}`, pins[pin] === null ? "MISSING" : pins[pin] === recorded ? "ok" : "MISMATCH", pins[pin] === null ? "regenerate with `npm run pins` in onchain/" : "");
  }
  for (const [pin, value] of [["administrator", sepoliaRecord.admin], ["relayer", sepoliaRecord.relayer], ["keeper", sepoliaRecord.keeper], ["faucet", sepoliaRecord.faucet]]) {
    if (value) row("pins", `BASE_SEPOLIA_DEPLOYMENT.${pin}`, pins[pin] === lower(value) ? "ok" : "MISMATCH");
    else row("pins", `BASE_SEPOLIA_DEPLOYMENT.${pin}`, "optional", "not recorded (KEEPER_ADDRESS / FAUCET_ADDRESS at deploy time)");
  }
  row("pins", "BASE_SEPOLIA_DEPLOYMENT.v4Pool", pins.v4Pool?.hook === lower(sepoliaRecord.contracts.GrabitRwaLiquidityHook?.address) ? "ok" : "MISMATCH");
  row("pins", "BASE_SEPOLIA_DEPLOYMENT.rangePool", pins.rangePool?.hook === lower(sepoliaRecord.contracts.GrabitRangeLiquidityHook?.address) && pins.rangePool?.arbitrage === lower(sepoliaRecord.contracts.GrabitRangeArbitrage?.address) ? "ok" : "MISMATCH");
  row("pins", "BASE_SEPOLIA_DEPLOYMENT.blocks", Object.values(pins.blocks).every(Number.isInteger) ? "ok" : "MISSING");
}
const mainnetPins = BASE_MAINNET_DEPLOYMENT;
if (!mainnetRecord) {
  row("pins", "Base mainnet (read-only set)", mainnetPins.indexFactory || mainnetPins.sessionGuard ? "MISMATCH" : "not deployed", "no onchain/deployments/base-mainnet.json: `npm run deploy:mainnet-readonly` in onchain/ (optional)");
} else if (!mainnetRecord.completedAt) {
  row("pins", "Base mainnet (read-only set)", "MISSING", "the deployment is incomplete: rerun `npm run deploy:mainnet-readonly` to resume");
} else {
  row("pins", "BASE_MAINNET_DEPLOYMENT.sessionGuard", mainnetPins.sessionGuard === lower(mainnetRecord.contracts.GrabitSessionGuard?.address) ? "ok" : "MISMATCH");
  row("pins", "BASE_MAINNET_DEPLOYMENT.sessionGuardFeedHours", mainnetPins.sessionGuardFeedHours === lower(mainnetRecord.contracts.GrabitSessionGuardFeedHours?.address) ? "ok" : "MISMATCH");
  row("pins", "BASE_MAINNET_DEPLOYMENT.indexFactory", mainnetPins.indexFactory === lower(mainnetRecord.contracts.GrabitIndexFactory?.address) && mainnetPins.indexFactoryBlock === mainnetRecord.contracts.GrabitIndexFactory?.block ? "ok" : "MISMATCH");
  const indicativeRecorded = lower(mainnetRecord.contracts.GrabitIndicativeNav?.address) ?? null;
  row("pins", "BASE_MAINNET_DEPLOYMENT.indicativeNav", mainnetPins.indicativeNav !== indicativeRecorded ? "MISMATCH" : indicativeRecorded ? "ok" : "optional", indicativeRecorded ? "" : "not deployed: `npm run deploy:mainnet-readonly -- --with-indicative` adds it (optional)");
}
const deployed = Boolean(sepoliaRecord?.completedAt);

// ── the app Worker ─────────────────────────────────────────────────────────────
const app = "app";
if (!exists("dist/server/wrangler.json")) {
  row(app, "dist/server/wrangler.json", "MISSING", "build first: rm -rf .vinext dist && CLOUDFLARE_WORKER_NAME=… CLOUDFLARE_D1_DATABASE_NAME=… CLOUDFLARE_D1_DATABASE_ID=… npm run build");
} else {
  const built = JSON.parse(read("dist/server/wrangler.json"));
  row(app, "worker name", built.name && built.name !== "grabit" ? "ok" : "MISSING", built.name === "grabit" ? "default name: set CLOUDFLARE_WORKER_NAME (for example grabit-base) and rebuild" : built.name);
  const database = built.d1_databases?.[0];
  row(app, "D1 database_id", database && !PLACEHOLDER_ID.test(database.database_id) ? "ok" : "MISSING", database && PLACEHOLDER_ID.test(database.database_id) ? "placeholder: set CLOUDFLARE_D1_DATABASE_ID and rebuild" : database?.database_name ?? "");
  row(app, "crons", (built.triggers?.crons ?? []).length === 3 ? "ok" : "MISMATCH", (built.triggers?.crons ?? []).join(" | "));
  row(app, "var BASE_BUILDER_CODE", built.vars?.BASE_BUILDER_CODE ? "ok" : "optional", built.vars?.BASE_BUILDER_CODE ? "set" : "empty: register on the Base Dashboard and build with BASE_BUILDER_CODE");
  // The commit /status shows; a build from a tree with uncommitted changes is not what should be deployed.
  row(app, "var APP_COMMIT", !/^[0-9a-f]{40}$/.test(built.vars?.APP_COMMIT ?? "") ? "MISSING" : built.vars?.APP_COMMIT_DIRTY === "true" ? "MISMATCH" : "ok", !/^[0-9a-f]{40}$/.test(built.vars?.APP_COMMIT ?? "") ? "build from a git checkout, or set APP_COMMIT" : built.vars?.APP_COMMIT_DIRTY === "true" ? `${built.vars.APP_COMMIT.slice(0, 12)} with uncommitted changes: commit, then rebuild` : built.vars.APP_COMMIT.slice(0, 12));
  // BASE_MAINNET_RPC_URL and BASE_SEPOLIA_RPC_URL are optional private RPC endpoints (lib/rpc/server.ts): without them the Worker reads the pinned public ones.
  secrets(app, built.name, ["OPERATOR_TOKEN", "SETTLEMENT_RELAYER_TOKEN", "SETTLEMENT_RELAYER_URL", "NAV_REGISTRY_ADDRESS", "FAUCET_PRIVATE_KEY", "OPENAI_API_KEY", "CDP_PAYMASTER_URL", "BASE_MAINNET_RPC_URL", "BASE_SEPOLIA_RPC_URL"], deployed ? ["OPERATOR_TOKEN", "SETTLEMENT_RELAYER_TOKEN", "SETTLEMENT_RELAYER_URL", "NAV_REGISTRY_ADDRESS", "FAUCET_PRIVATE_KEY"] : ["OPERATOR_TOKEN"]);
}

// ── the relayer and the keeper ─────────────────────────────────────────────────
const relayer = parseJsonc(read("relayer/wrangler.jsonc"));
row("relayer", "worker name", relayer.name ? "ok" : "MISSING", relayer.name);
row("relayer", "var SETTLEMENT_CHAIN", relayer.vars?.SETTLEMENT_CHAIN === "base-sepolia" ? "ok" : "MISMATCH", relayer.vars?.SETTLEMENT_CHAIN ?? "");
const relayerDb = relayer.d1_databases?.[0];
row("relayer", "D1 database_id", relayerDb && !PLACEHOLDER_ID.test(relayerDb.database_id) ? "ok" : "MISSING", relayerDb && PLACEHOLDER_ID.test(relayerDb.database_id) ? "placeholder: `npm run db:create` in relayer/ and put the id in wrangler.jsonc" : "");
secrets("relayer", relayer.name, ["RELAYER_API_TOKEN", "RELAYER_PRIVATE_KEY", "NAV_REGISTRY_ADDRESS", "BASE_SEPOLIA_RPC_URL"], ["RELAYER_API_TOKEN", "RELAYER_PRIVATE_KEY", "NAV_REGISTRY_ADDRESS"], "wrangler.jsonc");

const keeper = parseJsonc(read("relayer/wrangler.keeper.jsonc"));
const keeperPins = { ARBITRAGE_ADDRESS: pins.arbitrage, DOLLAR_ADDRESS: pins.dollar, V4_HOOK_ADDRESS: pins.v4Pool?.hook ?? null, RANGE_ARBITRAGE_ADDRESS: pins.rangePool?.arbitrage ?? null };
for (const [name, pinned] of Object.entries(keeperPins)) {
  const value = lower(keeper.vars?.[name] ?? "");
  if (!value) row("keeper", `var ${name}`, deployed ? "MISSING" : "not deployed", deployed ? "the deploy writes it; rerun `npm run deploy:sepolia` or set it to the pin" : "empty until the stack is deployed");
  else row("keeper", `var ${name}`, value === pinned ? "ok" : "MISMATCH", value === pinned ? "the pinned address" : "differs from lib/deployment.ts");
}
secrets("keeper", keeper.name, ["KEEPER_PRIVATE_KEY", "BASE_SEPOLIA_RPC_URL"], deployed ? ["KEEPER_PRIVATE_KEY"] : [], "wrangler.keeper.jsonc");

// ── report ─────────────────────────────────────────────────────────────────────
const width = Math.max(...rows.map(entry => entry.item.length));
let current = "";
for (const entry of rows) {
  if (entry.worker !== current) console.log(`\n${(current = entry.worker)}`);
  console.log(`  ${entry.state.padEnd(12)} ${entry.item.padEnd(width)}  ${entry.note}`);
}
console.log(`\n${failures ? `${failures} required item(s) missing or different` : "nothing required is missing"}${remote ? "" : "; secrets unchecked (pass --remote)"}.`);
process.exitCode = failures ? 1 : 0;
