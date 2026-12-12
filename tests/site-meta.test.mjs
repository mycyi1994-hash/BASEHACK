import assert from "node:assert/strict";
import test from "node:test";
import { applyBuiltVars } from "./built-vars.mjs";
import { PUBLIC_PAGES } from "../lib/site-pages.ts";

applyBuiltVars();

async function render(pathname) {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}-${pathname}`);
  const { default: worker } = await import(workerUrl.href);
  return worker.fetch(
    new Request(`http://localhost${pathname}`, { headers: { accept: "text/html" } }),
    { ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) } },
    { waitUntil() {}, passThroughOnException() {} },
  );
}

const attr = (html, pattern) => html.match(pattern)?.[1] ?? null;

test("each page in the sitemap names its own canonical URL, and the product pages carry their own description", async () => {
  const descriptions = new Map();
  for (const path of PUBLIC_PAGES) {
    const response = await render(path);
    assert.equal(response.status, 200, `${path} renders`);
    const html = await response.text();
    const canonical = attr(html, /<link rel="canonical" href="([^"]+)"/);
    assert.ok(canonical, `${path} has a canonical link`);
    assert.equal(new URL(canonical).pathname, path, `${path} is its own canonical`);
    const description = attr(html, /<meta name="description" content="([^"]+)"/);
    assert.ok(description, `${path} has a description`);
    descriptions.set(path, description);
  }
  for (const path of ["/products/mag7", "/products/mag7/transparency", "/earn", "/options", "/options/puts", "/pools", "/borrow", "/portfolio", "/methodology", "/limitations"]) {
    const shared = [...descriptions].filter(([other, text]) => other !== path && text === descriptions.get(path)).map(([other]) => other);
    assert.deepEqual(shared, [], `${path} has a description of its own`);
  }
});

test("robots.txt points crawlers at the sitemap and keeps the design preview out; sitemap.xml lists every public page", async () => {
  const robots = await (await render("/robots.txt")).text();
  assert.match(robots, /^User-agent: \*$/m);
  assert.match(robots, /^Disallow: \/design-preview$/m);
  assert.match(robots, /^Sitemap: https?:\/\/[^/\s]+\/sitemap\.xml$/m);
  const sitemap = await render("/sitemap.xml");
  assert.match(sitemap.headers.get("content-type") ?? "", /xml/);
  const locations = [...(await sitemap.text()).matchAll(/<loc>([^<]+)<\/loc>/g)].map(([, loc]) => new URL(loc).pathname);
  assert.deepEqual(locations, [...PUBLIC_PAGES]);
});
