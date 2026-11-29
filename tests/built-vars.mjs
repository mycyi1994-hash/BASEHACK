// The Worker vars the build pins (dist/server/wrangler.json, written from vite.config.ts), put on the
// `cloudflare:workers` env the tests' loader provides, so a page renders as the built Worker serves it
// by default. `overrides` replace single vars (for example ONE_CLICK_BUY_ENABLED: "false").
import { readFileSync } from "node:fs";
import { env } from "cloudflare:workers";

export function builtVars() {
  return JSON.parse(readFileSync(new URL("../dist/server/wrangler.json", import.meta.url), "utf8")).vars ?? {};
}

export function applyBuiltVars(overrides = {}) {
  const vars = { ...builtVars(), ...overrides };
  Object.assign(env, vars);
  return vars;
}

/** Runs `run` with one var changed, then puts the built value back. */
export async function withVar(name, value, run) {
  const before = env[name];
  env[name] = value;
  try { return await run(); } finally { if (before === undefined) delete env[name]; else env[name] = before; }
}
