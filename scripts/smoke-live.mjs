/**
 * Smoke check of a deployed Grabit: the pages a judge opens, the public API and the MCP server,
 * read from outside like any visitor. Read only: it signs and sends nothing.
 *
 *   npm run smoke:live                              # https://grabit-base.gana003.workers.dev
 *   npm run smoke:live -- --url http://localhost:3000
 *   npm run smoke:live -- --expect-commit <sha>     # also fail unless that build is the one serving
 *
 * Each page is opened in Chromium (Playwright) at desktop, 390 px and 320 px: status 200, its h1, no
 * uncaught script error, no horizontal scroll on a phone, and no serious or critical WCAG 2 A/AA
 * finding from axe-core on the desktop render. Each API answers with its documented shape.
 * Prints one line per check and exits 1 when any check fails. A NAV that is stale or a guard that is
 * unavailable is reported as WARN, not as a failure: that is the app saying so honestly.
 */
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";

const arg = (name) => { const at = process.argv.indexOf(`--${name}`); return at > 0 ? process.argv[at + 1] : undefined; };
const BASE = (arg("url") ?? process.env.SMOKE_URL ?? "https://grabit-base.gana003.workers.dev").replace(/\/$/, "");
const EXPECT_COMMIT = arg("expect-commit");

const PAGES = [
  ["/", /Markets/],
  ["/products/mag7", /Magnificent 7|MAG7/],
  ["/options", /Options/],
  ["/indexes", /Indexes/],
  ["/pools", /Pools/],
  ["/weekend", /./],
  ["/start", /Try Grabit in 3 minutes/],
  ["/developers", /./],
  ["/primitives", /Primitives/],
  ["/status", /Status/],
  ["/permissions", /./],
  ["/products/mag7/transparency", /./],
  ["/options/puts", /Options/],
  ["/borrow", /Borrow/],
  ["/portfolio", /Portfolio|portfolio/],
  ["/methodology", /./],
  ["/limitations", /./],
  ["/issuers", /./],
];

const results = [];
const record = (state, check, note = "") => { results.push({ state, check, note }); console.log(`${state.padEnd(4)}  ${check}${note ? `  ${note}` : ""}`); };
const pass = (check, note) => record("PASS", check, note);
const fail = (check, note) => record("FAIL", check, note);
const warn = (check, note) => record("WARN", check, note);

async function getJson(path, init) {
  const response = await fetch(`${BASE}${path}`, { headers: { accept: "application/json" }, ...init });
  const text = await response.text();
  let body = null;
  try { body = JSON.parse(text); } catch { /* reported below */ }
  return { response, body, text };
}

async function apis() {
  const status = await getJson("/api/v1/status");
  if (status.response.status !== 200 || !status.body) fail("GET /api/v1/status", `HTTP ${status.response.status}`);
  else {
    const { version, nav, session } = status.body;
    pass("GET /api/v1/status", `commit ${version?.commit?.slice(0, 12) ?? "?"}, built ${version?.builtAt ?? "?"}`);
    if (EXPECT_COMMIT) (version?.commit?.startsWith(EXPECT_COMMIT) ? pass : fail)("deployed commit", `${version?.commit ?? "none"} (expected ${EXPECT_COMMIT})`);
    else {
      try {
        const main = execFileSync("git", ["rev-parse", "origin/main"], { encoding: "utf8" }).trim();
        (version?.commit === main ? pass : warn)("deployed commit vs origin/main", version?.commit === main ? main.slice(0, 12) : `serving ${version?.commit?.slice(0, 12)}, origin/main is ${main.slice(0, 12)}`);
      } catch { /* not in a git checkout */ }
    }
    if (nav?.state === "live") pass("NAV record", "live");
    else (session?.open ? warn : pass)("NAV record", `${nav?.state}: ${nav?.reason ?? ""}${session?.open ? " (the US session is open)" : " (the US session is closed)"}`);
  }

  const mag7 = await getJson("/api/v1/mag7");
  (mag7.response.status === 200 && mag7.body?.nav ? pass : mag7.response.status === 503 && mag7.body?.code ? warn : fail)("GET /api/v1/mag7", `HTTP ${mag7.response.status}${mag7.body?.code ? ` ${mag7.body.code}` : ""}`);

  const session = await getJson("/api/v1/session");
  if (session.response.status === 404) warn("GET /api/v1/session", "404: not in this build yet");
  else if (session.response.status !== 200 || !Array.isArray(session.body?.guards)) fail("GET /api/v1/session", `HTTP ${session.response.status}`);
  else {
    pass("GET /api/v1/session", `calendar ${session.body.calendar.extended.open ? "open" : "closed"}; ${session.body.guards.map((guard) => `${guard.id} ${guard.status}${guard.agreesWithCalendar === false ? " DISAGREES" : ""}`).join(", ")}`);
    for (const guard of session.body.guards) {
      if (guard.status === "unavailable") warn(`guard ${guard.id}`, guard.reason);
      if (guard.agreesWithCalendar === false) warn(`guard ${guard.id}`, `says ${guard.state}, the calendar disagrees (within a minute of an edge this is clock skew)`);
    }
  }

  for (const path of ["/api/v1/permissions", "/api/v1/openapi.json", "/api/v1/indexes"]) {
    const { response, body } = await getJson(path);
    const ok = response.status === 200 || (path === "/api/v1/indexes" && response.status === 503 && body?.code === "not_deployed");
    (ok && body ? pass : fail)(`GET ${path}`, `HTTP ${response.status}${body?.code ? ` ${body.code}` : ""}`);
  }

  for (const [path, type] of [["/robots.txt", "text/plain"], ["/sitemap.xml", "application/xml"]]) {
    const response = await fetch(`${BASE}${path}`);
    const ok = response.status === 200 && (response.headers.get("content-type") ?? "").startsWith(type);
    (ok ? pass : warn)(`GET ${path}`, ok ? "" : `HTTP ${response.status}${response.status === 404 ? ": not in this build yet" : ""}`);
  }

  const manifest = await getJson("/.well-known/farcaster.json");
  (manifest.response.status === 200 && manifest.body?.miniapp ? pass : warn)("mini app manifest", manifest.response.status === 200 ? (manifest.body?.miniapp ? `${manifest.body.miniapp.name ?? ""}${manifest.body.accountAssociation ? ", account association signed" : ", no account association"}` : "no miniapp entry") : `HTTP ${manifest.response.status}`);

  const mcp = await getJson("/mcp", { method: "POST", headers: { accept: "application/json, text/event-stream", "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }) });
  const tools = mcp.body?.result?.tools?.map((tool) => tool.name) ?? [];
  (tools.length ? pass : fail)("MCP tools/list", tools.length ? `${tools.length} tools${tools.includes("get_session_status") ? "" : " (no get_session_status: older build)"}` : `HTTP ${mcp.response.status}`);
}

async function pages() {
  let chromium;
  try { ({ chromium } = await import("playwright")); } catch {
    // A global install (NODE_PATH) is reachable through require, not through import.
    try { ({ chromium } = createRequire(import.meta.url)("playwright")); } catch { /* reported below */ }
  }
  if (!chromium) { fail("Playwright", "not installed: npm i -D playwright && npx playwright install chromium"); return;
  }
  const browser = await chromium.launch();
  try {
    // axe-core (a devDependency) runs WCAG 2 A/AA rules on the desktop render; serious and critical findings fail.
    let axeSource = null;
    try { axeSource = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8"); } catch { warn("accessibility", "axe-core is not installed: npm install"); }
    for (const [width, label] of [[1280, "desktop"], [390, "phone"], [320, "small phone"]]) {
      const context = await browser.newContext({ viewport: { width, height: 900 } });
      for (const [path, h1] of PAGES) {
        const page = await context.newPage();
        const errors = [];
        page.on("pageerror", (error) => errors.push(error.message));
        try {
          const response = await page.goto(`${BASE}${path}`, { waitUntil: "domcontentloaded", timeout: 30_000 });
          await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
          const status = response?.status() ?? 0;
          const heading = (await page.locator("h1").first().textContent({ timeout: 5_000 }).catch(() => null))?.trim() ?? null;
          const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          const problems = [
            status !== 200 && `HTTP ${status}`,
            !heading && "no h1",
            heading && !h1.test(heading) && `h1 "${heading}"`,
            errors.length && `script error: ${errors[0].slice(0, 120)}`,
            label !== "desktop" && overflow > 1 && `${overflow}px horizontal scroll at ${width} px`,
          ].filter(Boolean);
          if (label === "desktop" && axeSource) {
            await page.addScriptTag({ content: axeSource });
            const violations = await page.evaluate(async () => (await globalThis.axe.run(document, { runOnly: ["wcag2a", "wcag2aa"] })).violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => `${v.id} ×${v.nodes.length}`));
            if (violations.length) problems.push(`accessibility: ${violations.join(", ")}`);
          }
          (problems.length ? fail : pass)(`${label} ${path}`, problems.length ? problems.join("; ") : `h1 "${heading}"`);
        } catch (error) {
          fail(`${label} ${path}`, error instanceof Error ? error.message.split("\n")[0] : String(error));
        } finally { await page.close(); }
      }
      await context.close();
    }
  } finally { await browser.close(); }
}

console.log(`Smoke check of ${BASE}\n`);
await apis();
await pages();
const failed = results.filter((result) => result.state === "FAIL").length;
const warned = results.filter((result) => result.state === "WARN").length;
console.log(`\n${results.length - failed - warned} passed, ${warned} warnings, ${failed} failed.`);
process.exit(failed ? 1 : 0);
