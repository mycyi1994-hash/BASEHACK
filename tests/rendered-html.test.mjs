import assert from "node:assert/strict";
import test from "node:test";
import { applyBuiltVars, withVar } from "./built-vars.mjs";
import { SEPOLIA_HEAD } from "./fixtures/sepolia-head.mjs";
import { POSITIONING } from "../lib/positioning.ts";
import { GENERATED_BASE_MAINNET, GENERATED_BASE_SEPOLIA } from "../lib/deployment-generated.ts";

// The build compiles in the Base Sepolia pins of onchain/deployments/base-sepolia.json (deployed
// 30 Nov 2026), so the pages render the deployed state: a contract's address is asserted only where
// it is one of these pins. The undeployed state of each module is covered where the module is tested
// with setTestDeployment(UNDEPLOYED_DEPLOYMENT) (tests/deployment.test.mjs, primitives.test.mjs, …).
assert.notEqual(GENERATED_BASE_SEPOLIA, null, "these tests are written for a build with the Base Sepolia pins");
const PINS = GENERATED_BASE_SEPOLIA;
/** Every Base Sepolia address the build pins, lowercase. */
const PINNED = new Set([PINS.registry, PINS.dollar, PINS.fund, PINS.feed, PINS.pool, PINS.arbitrage, PINS.lending, PINS.callDesk, PINS.putDesk, PINS.sessionGuard, PINS.administrator, PINS.relayer, PINS.keeper, PINS.faucet, PINS.v4Pool.hook, PINS.v4Pool.router, PINS.v4Pool.poolManager, PINS.rangePool.hook, PINS.rangePool.arbitrage]);
// Base mainnet: until the read-only set is deployed the build pins nothing there and the pages say so;
// once onchain/deployments/base-mainnet.json is pinned, they name those contracts instead. Both builds pass.
const MAINNET = GENERATED_BASE_MAINNET;
if (MAINNET) for (const address of Object.values(MAINNET)) if (typeof address === "string") PINNED.add(address.toLowerCase());
/** The Basescan addresses a piece of a page links to, in order. */
const basescanAddresses = html => [...html.matchAll(/https:\/\/sepolia\.basescan\.org\/address\/(0x[0-9a-fA-F]{40})/g)].map(([, address]) => address.toLowerCase());

// Pages render with the vars the build pins (dist/server/wrangler.json), as the deployed Worker would:
// the one-click basket buy is on there since the owner's decision of 29 Nov 2026.
const BUILT_VARS = applyBuiltVars();

async function render(pathname = "/") {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}-${pathname}`);
  const { default: worker } = await import(workerUrl.href);
  return worker.fetch(
    new Request(`http://localhost${pathname}`, { headers: { accept: "text/html" } }),
    { ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) } },
    { waitUntil() {}, passThroughOnException() {} },
  );
}
// What a reader sees: no scripts, and no script nonces, which are random and could spell a word by chance.
const visible = html => html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "").replace(/\snonce="[^"]*"/g, "").replaceAll("<!-- -->", "");

test("the home page is Markets: the one sentence, the MAG7 market beside its order panel, then every product as a tile, with no fabricated values", async () => {
  const response = await render();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);
  const raw = await response.text();
  const html = visible(raw);
  // Markets is the page's one h1; the line sits under it, and the title and link preview say the same.
  assert.deepEqual([...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/g)].map(([, text]) => text), ["Markets"]);
  assert.ok(html.includes(POSITIONING.line), "the line under the title");
  assert.match(html, /<title>Basegate — Programmable stock markets on Base<\/title>/);
  const meta = (name) => raw.match(new RegExp(`<meta (?:name|property)="${name}" content="([^"]*)"`))?.[1]?.replaceAll("&#x27;", "'");
  for (const name of ["description", "og:description", "twitter:description"]) assert.equal(meta(name), POSITIONING.description, name);
  for (const name of ["og:title", "twitter:title"]) assert.equal(meta(name), POSITIONING.title, name);
  // In order: the title, the MAG7 market beside its order panel, then every product as a tile.
  const order = ["<h1 class=\"grb-sr-only\">Markets</h1>", "id=\"market-fund-preview\"", "<section class=\"bg-products\" aria-label=\"Products\">"].map(mark => html.indexOf(mark));
  assert.ok(order.every((at, index) => at > 0 && (index === 0 || at > order[index - 1])), `sections in order: ${order}`);
  const products = html.match(/<section class="bg-products" aria-label="Products">([\s\S]*?)<\/section>/)?.[1] ?? "";
  // Two groups: what you buy (Markets) and what earns (Earn); every product is a tile linked to its page.
  assert.deepEqual([...products.matchAll(/<h2>([^<]*)<\/h2>/g)].map(([, label]) => label), ["Markets", "Earn"]);
  assert.deepEqual([...products.matchAll(/<a href="([^"]*)" class="bg-tile" data-category="([a-z]+)"/g)].map(([, href, category]) => `${category} ${href}`),
    // The Morpho Blue market on Base mainnet joins Markets once onchain/deployments/base-mainnet.json records it.
    ["baskets /products/mag7", "indexes /indexes", ...(MAINNET?.morphoMarket ? [`lending https://app.morpho.org/base/market/${MAINNET.morphoMarket}`] : []), "options /options", "options /options/puts", "pools /pools", "pools /pools", "lending /borrow"]);
  // A tile's words are its short name; its full name, chain and state are its accessible name, and a dot shows the state.
  assert.equal(products.match(/<i class="bg-dot is-live" aria-hidden="true"><\/i>/g)?.length, 6 + (MAINNET?.indexFactory ? 1 : 0) + (MAINNET?.morphoMarket ? 1 : 0), "every deployed product is Live");
  assert.match(products, /aria-label="Magnificent 7 Basket \(MAG7\)\. Base Sepolia · demo fund\. Live"/);
  if (!MAINNET?.indexFactory) assert.match(products, /aria-label="[^"]*Preview in your browser\. Index factory: Not deployed on Base yet"[\s\S]*?bg-dot is-off/);
  // The MAG7 market, as in Ganymede.
  assert.match(html, /Magnificent 7 Basket/);
  assert.match(html, /<aside class="bg-side" aria-label="Invest in MAG7">[\s\S]*?<h2 id="invest-title">Invest in MAG7<\/h2>/, "the order panel beside the basket");
  assert.match(html, /You are on Base Sepolia\. Balances are demo funds with no real value\./);
  assert.match(html, /Connect wallet/);
  assert.match(html, /<abbr title="Net asset value: what the tokenized stocks behind one share are worth">NAV<\/abbr> per share/);
  assert.match(html, /Priced from Coinbase’s Chainlink NAV feeds on Base/);
  assert.doesNotMatch(html, /Try to break it|Recent investor activity|Built on Base|What you can do/, "no developer exercise or pitch deck on the page");
  assert.doesNotMatch(html, /Try verification|Try changing one price|<img\b[^>]*clearform-stack/);
  assert.doesNotMatch(html, /\$12,454|Example account|coming soon/i);
});

test("the story page walks one recorded weekend with dated figures, labelled examples and links to the source and tests", async () => {
  const response = await render("/weekend");
  assert.equal(response.status, 200);
  const html = visible(await response.text());
  assert.match(html, /<title>What happens when the market closes · Basegate<\/title>/);
  assert.match(html, /<h1>What happens when the market closes<\/h1>/);
  assert.match(html, /27 to 30 November 2026, as recorded/);
  assert.match(html, /Every figure below was read from Base at the time shown beside it\. Anything hypothetical is marked Example\. Nothing here is a forecast\./);
  // Four stops as tabs, the first shown; every stop is in the page.
  assert.deepEqual([...html.matchAll(/<button type="button" role="tab" id="weekend-tab-([a-z]+)" aria-selected="(true|false)"[^>]*><b>([^<]*)<\/b><span>([^<]*)<\/span>/g)].map(([, id, selected, tab, at]) => [id, selected, tab, at]),
    [["fri", "true", "Friday close", "Fri 27 Nov, 22:00 UTC"], ["sat", "false", "Saturday", "Sat 28 Nov, 06:28 UTC"], ["sun", "false", "Sunday", "Sun 29 Nov, 16:41 UTC"], ["mon", "false", "Monday open", "Mon 30 Nov, 09:37 UTC"]]);
  // A stop holds sections of its own, so each one runs to the start of the next stop (the last to the end of the page).
  const stops = Object.fromEntries([...html.matchAll(/<section class="grb-weekend-stop" role="tabpanel" id="weekend-stop-([a-z]+)"([^>]*)>([\s\S]*?)(?=<section class="grb-weekend-stop"|$)/g)].map(([, id, attrs, body]) => [id, { hidden: /\shidden\b/.test(attrs), body }]));
  assert.deepEqual(Object.keys(stops), ["fri", "sat", "sun", "mon"]);
  assert.deepEqual(Object.values(stops).map(stop => stop.hidden), [false, true, true, true]);
  // All four stops are recordings and marked so; Monday's was read 37 minutes after the open.
  for (const id of ["fri", "sat", "sun", "mon"]) assert.match(stops[id].body, /<span class="grb-state is-recorded">RECORDED<\/span>/, id);
  assert.doesNotMatch(html, /NOT RECORDED|Nothing was recorded/);
  assert.match(stops.mon.body, /the session opened at Mon 30 Nov, 04:00 New York, which is Mon 30 Nov, 09:00 UTC\. At Mon 30 Nov, 09:37 UTC \(Base block 64,205,481\), 37 min later, every feed had updated again: the oldest of the seven latest updates was at Sun 29 Nov, 20:00 New York, the evening the feeds’ week begins, and the newest at 09:27 UTC\./);
  assert.match(stops.mon.body, /All seven pools traded below their feed, the widest METAc at −0\.33%: every one back inside 1%\. On Sunday the widest had been NVDAc at \+1\.30%\./);
  assert.match(stops.mon.body, /<th scope="row">NVDAc<\/th><td>\$149\.61<\/td><td>\$149\.52<\/td><td>Mon 30 Nov, 09:27 UTC<\/td><td>\$149\.36<\/td><td>−0\.11%<\/td>/);
  assert.match(stops.mon.body, /came to \$99\.51 at the pools against \$99\.68 at the feeds, −0\.16%\./);
  // The publisher's first record on Base Sepolia, said to come after the open, with its transaction on Basescan.
  assert.match(stops.mon.body, /Basegate’s contracts went to Base Sepolia that morning \(the NAV registry in block 65,546,525\), so the first record there came after the open, not at it\./);
  assert.match(stops.mon.body, /The deploy published one record to seed the pools, \$99\.999993 a share at 09:33 UTC\. The publisher’s own first record is dated Mon 30 Nov, 09:35 UTC: MAG7 at \$99\.681235 a share, taken with every gate passing/);
  assert.match(stops.mon.body, /href="https:\/\/sepolia\.basescan\.org\/tx\/0x54de33f8b769ed00dfef4a5282b0697d87c774d5da0ca00f22d210cd79ec0980"[^>]*>transaction 0x54de33f8…0980/);
  assert.match(stops.mon.body, /Demo records on a test network: MAG7 there has no value\./);
  // The figures are the recordings (tests/weekend-record.test.mjs ties each to its fixture file).
  assert.match(stops.fri.body, /between 15:17 UTC and 19:27 UTC/);
  assert.match(stops.sat.body, /six of the seven traded below their feed, the widest NVDAc at −0\.90%/);
  assert.match(stops.sat.body, /<th scope="row">NVDAc<\/th><td>\$149\.61<\/td><td>\$148\.27<\/td><td>−0\.90%<\/td>/);
  assert.match(stops.sat.body, /it reported StaleFeed and its strict read reverted/);
  assert.match(stops.sun.body, /All seven pools now traded above their feed, the widest NVDAc at \+1\.30%\. NVDAc’s pool had moved \+2\.22% since Saturday’s reading; its feed had not moved at all\./);
  assert.match(stops.sun.body, /<th scope="row">NVDAc<\/th><td>\$149\.61<\/td><td>\$148\.27<\/td><td>\$151\.56<\/td><td>\+1\.30%<\/td><td>\+2\.22%<\/td>/);
  assert.match(stops.sun.body, /that fee is 5\.00%, more than the 1\.30% gap/);
  assert.match(stops.sun.body, /The pools were not deployed that Sunday \(they went to Base Sepolia on Monday morning\), so this is the hooks’ rule applied to the recorded times, not a fee anyone paid\./);
  // Each stop sets a hypothetical protocol, marked Example, beside what the primitives do, with source and test links.
  for (const [id, stop] of Object.entries(stops)) {
    assert.equal(stop.body.match(/<span class="grb-example-tag">Example<\/span>/g)?.length, 1, `${id}: one example, labelled`);
    const proofs = [...stop.body.matchAll(/<span class="grb-weekend-proof">Source <a href="([^"]*)"[^>]*>[\s\S]*?Proved by <a href="([^"]*)"/g)];
    assert.ok(proofs.length >= 2, `${id}: what the primitives do`);
    for (const [, source, proof] of proofs) for (const link of [source, proof]) assert.match(link, /^https:\/\/github\.com\/mycyi1994-hash\/BASEHACK\/blob\/main\/(contracts|lib|onchain\/test|tests)\//, link);
    assert.match(stop.body, /Recorded in /, `${id}: where its figures come from`);
  }
  for (const file of ["chainlink-feeds-read.json", "pools-onchain-read.json", "feed-nav-fork-run.json", "dex-gauge-2026-11-29.json", "dex-gauge-2026-11-30.json", "nav-first-records-2026-11-30.json"]) assert.match(html, new RegExp(`href="https://github\\.com/mycyi1994-hash/BASEHACK/blob/main/fixtures/base-tokenized-stocks/${file.replaceAll(".", "\\.")}"`), file);
  // "If this were now" claims nothing before the browser reads: the same three tiles, checking.
  const live = html.slice(html.indexOf('id="now"'), html.indexOf('id="check-title"'));
  assert.match(live, /If this were now/);
  assert.equal(live.match(/<article class="grb-now-tile is-checking">/g)?.length, 3);
  assert.match(live, /Checking the session…/);
  assert.doesNotMatch(live, /\$\d|\d%|LIVE/);
  assert.doesNotMatch(html, /coming soon|forecasted|will rise|will fall/i);
});

test("the primitives page lists all eight with their honest state, their source and their tests", async () => {
  const response = await render("/primitives");
  assert.equal(response.status, 200);
  const html = visible(await response.text());
  assert.match(html, /<title>Primitives · Basegate<\/title>/);
  assert.match(html, /<h1>Primitives<\/h1>/);
  assert.deepEqual([...html.matchAll(/<article class="grb-primitive" id="([a-z-]+)" aria-labelledby="primitive-[a-z-]+"><header><div><h3 id="primitive-[a-z-]+">([^<]*)<\/h3>/g)].map(([, id, name]) => [id, name]),
    [["session-guard", "Session Guard"], ["feed-nav", "Basket NAV feed"], ["weekend-pools", "Weekend-aware pools"], ["session-options", "Session-settled options"], ["publisher-gates", "Publisher gates"], ["index-factory", "Index factory"], ["guard-adapters", "Session guard adapters"], ["indicative-nav", "Weekend indicative value"]]);
  // What is on Base Sepolia is live; what is meant for Base mainnet is not deployed and says so.
  const states = Object.fromEntries([...html.matchAll(/<article class="grb-primitive" id="([a-z-]+)"[\s\S]*?<span class="grb-state is-([a-z]+)">/g)].map(([, id, state]) => [id, state]));
  const mainnetState = (pinned) => (pinned ? "live" : "unavailable");
  assert.deepEqual(states, { "session-guard": "live", "feed-nav": mainnetState(MAINNET), "weekend-pools": "live", "session-options": "live", "publisher-gates": "live", "index-factory": mainnetState(MAINNET?.indexFactory), "guard-adapters": mainnetState(MAINNET?.morphoOracle), "indicative-nav": mainnetState(MAINNET?.indicativeNav) });
  assert.equal(html.match(/<p class="grb-primitive-status">Not deployed on Base yet\./g)?.length ?? 0, Object.values(states).filter((state) => state === "unavailable").length);
  // The session guard is deployed on Base Sepolia; until Base mainnet is pinned the card says it has none.
  if (!MAINNET) assert.match(html, /<p class="grb-primitive-status">Deployed on Base Sepolia, where both Uniswap v4 hooks read it before every swap\. The two guards for Base mainnet \(around the basket NAV feed\) are not deployed yet\./);
  assert.equal(html.match(/<b>Without it:<\/b>/g)?.length, 8);
  assert.match(html, /It is indicative, not a NAV, and it gives a reason instead of a number/);
  assert.match(html, /US trading hours \(04:00 to 20:00 New York\) or the hours the feeds are live \(Sunday 20:00 to Friday 20:00\)/);
  assert.match(html, /<p class="grb-primitive-status">Recording to the NAV registry on Base Sepolia\./);
  assert.doesNotMatch(html, /Not deployed on Base Sepolia yet/);
  // Every Base Sepolia address on the page is one the build pins: the two hooks, the two desks, the registry,
  // and the session guard while the card has no Base mainnet guard to link instead.
  assert.deepEqual(basescanAddresses(html).sort(), [...(MAINNET ? [] : [PINS.sessionGuard]), PINS.v4Pool.hook, PINS.rangePool.hook, PINS.callDesk, PINS.putDesk, PINS.registry].sort());
  assert.match(html, /href="https:\/\/github\.com\/mycyi1994-hash\/BASEHACK\/blob\/main\/contracts\/GrabitSessionGuard\.sol"/);
  assert.match(html, /href="https:\/\/github\.com\/mycyi1994-hash\/BASEHACK\/blob\/main\/onchain\/test\/ClosedMarketPools\.test\.ts"/);
  assert.match(html, /Built with them/);
  assert.match(html, /href="\/developers#base"/);
});

test("a tab from before a deploy loads the page it was opening again, once, when its build's files are gone", async () => {
  // Pools did not open in such a tab: the Pools file of its build had gone with the deploy.
  for (const path of ["/", "/pools"]) {
    const html = await (await render(path)).text();
    const script = html.match(/<script\b[^>]*>(\(function\(\)\{var target=null;[\s\S]*?)<\/script>/)?.[1];
    assert.ok(script, `${path} carries the stale-build handler`);
    assert.match(script, /addEventListener\("vite:preloadError"/);
    assert.match(script, /location\.assign\(href\)/);
    assert.match(script, /6e4/, "at most once a minute per address");
  }
});

test("public product routes share navigation and select the right destination before hydration", async () => {
  // Four places, on the top bar and on a phone's bottom bar: Earn holds the options, pools and lending, Status the
  // verification pages. Every other page is in the More menu.
  const expected = [["/", "Markets"], ["/earn", "Earn"], ["/portfolio", "Portfolio"], ["/status", "Status"]];
  for (const [path, current, heading] of [
    ["/", "/", "Magnificent 7 Basket"],
    ["/weekend", "/status", "What happens when the market closes"],
    ["/primitives", null, "Primitives"],
    ["/earn", "/earn", "Earn"],
    ["/pools", "/earn", "Provide liquidity to MAG7"],
    ["/borrow", "/earn", "MAG7 lending market"],
    ["/products/mag7", "/", "Fund overview"],
    ["/products/mag7/transparency", "/status", "Transparency"],
    ["/portfolio", "/portfolio", "Your wallet"],
  ]) {
    const response = await render(path);
    assert.equal(response.status, 200, path);
    const html = visible(await response.text());
    const nav = html.match(/<nav\b[^>]*aria-label="Primary navigation"[^>]*>([\s\S]*?)<\/nav>/)?.[1];
    assert.ok(nav, path);
    const anchors = [...nav.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)];
    assert.deepEqual(anchors.map(([, attrs, label]) => [attrs.match(/href="([^"]*)"/)?.[1], label.replace(/<svg\b[\s\S]*?<\/svg>/g, "").replace(/<[^>]*>/g, "")]), expected);
    const selected = anchors.filter(([, attrs]) => attrs.includes('aria-current="page"'));
    assert.equal(selected.length, current ? 1 : 0, path);
    if (current) assert.ok(selected[0][1].includes(`href="${current}"`));
    assert.ok(html.includes(heading), path);
  }
});

// The More menu holds every page in groups (the sidebar it replaced listed the same).
const sidebarOf = html => html.match(/<nav id="grb-mobile-menu-panel"[^>]*>([\s\S]*?)<\/nav>/)?.[1] ?? "";
const groupsOf = nav => [...nav.matchAll(/<div class="grb-sidebar-group"><span class="grb-sidebar-label">([^<]*)<\/span>([\s\S]*?)<\/div>/g)].map(([, label, body]) => [label, [...body.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)].map(([, attrs, text]) => [text.replace(/<svg\b[\s\S]*?<\/svg>/g, "").replace(/<[^>]*>/g, ""), attrs.match(/href="([^"]*)"/)?.[1]])]);

test("Earn is a directory of every strategy that pays, the chosen one in detail, and the three kinds, each with its state", async () => {
  const response = await render("/earn");
  assert.equal(response.status, 200);
  const html = visible(await response.text());
  assert.match(html, /<title>Earn · Basegate<\/title>/);
  assert.deepEqual([...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/g)].map(([, text]) => text), ["Earn"]);
  assert.deepEqual([...html.matchAll(/<h2 id="earn-[a-z]+">([^<]*)<\/h2>/g)].map(([, title]) => title), ["Options", "Liquidity", "Lending"]);
  // The directory: one row per strategy, the first chosen; its full name, chain and state are the row's accessible name.
  const rows = [...html.matchAll(/<button type="button" class="bg-earn-row( is-chosen)?" aria-pressed="(true|false)"[^>]*aria-label="([^"]*)"/g)];
  assert.deepEqual(rows.map(([, , , label]) => label.split(".")[0]), ["Covered calls on MAG7", "Cash-secured puts on MAG7", "Weekend-aware Uniswap v4 pool", "Range pool of providers’ own bins", "Borrow against MAG7"]);
  assert.deepEqual(rows.map(([, , pressed]) => pressed), ["true", "false", "false", "false", "false"]);
  for (const [, , , label] of rows) assert.match(label, /\. Live$/, label);
  assert.match(html, /aria-label="Covered calls on MAG7\. Base Sepolia · weekly\. Weekly premium\. Live"/);
  // The chosen strategy in detail, with a link to its page.
  assert.match(html, /<b id="earn-detail-title">Calls<\/b>/);
  assert.match(html, /<a href="\/options" class="grb-small-button">Open Calls →<\/a>/);
  assert.doesNotMatch(html, /\$\d|coming soon/i, "no figure is drawn or invented");
});


test("the More menu groups every page (invest, verify, build), and every link leads to a page", async () => {
  const html = visible(await (await render("/")).text());
  const menuOf = sidebarOf;
  const groups = groupsOf(menuOf(html));
  // Status and Permissions join Verify only in a build that has their routes (app/layout.tsx looks
  // for app/status/page.tsx and app/permissions/page.tsx), so this holds before and after they land.
  const optional = [];
  for (const [label, href] of [["Status", "/status"], ["Permissions", "/permissions"]]) if ((await render(href)).status === 200) optional.push([label, href]);
  assert.deepEqual(groups, [
    ["Invest", [["Markets", "/"], ["Earn", "/earn"], ["Pools", "/pools"], ["Options", "/options"], ["Index builder", "/indexes"], ["Borrow", "/borrow"], ["Portfolio", "/portfolio"]]],
    ["Verify", [["Transparency", "/products/mag7/transparency"], ["Weekend record", "/weekend"], ["Methodology", "/methodology"], ["Risks", "/limitations"], ...optional]],
    ["Build", [["Primitives", "/primitives"], ["Try it in 3 minutes", "/start"], ["Integrations", "/developers"], ["For issuers", "/issuers"]]],
  ]);
  assert.doesNotMatch(html, /class="grb-sidebar"/, "no sidebar: the page uses the width");
  // No link in the navigation or the footer leads nowhere: /status and /permissions appear only with their routes.
  const hrefs = new Set([...html.matchAll(/<(?:nav|footer)\b[\s\S]*?<\/(?:nav|footer)>/g)].flatMap(([block]) => [...block.matchAll(/href="(\/[^"#]*)/g)].map(([, href]) => href)));
  for (const href of hrefs) assert.equal((await render(href)).status, 200, href);
  for (const absent of ["/status", "/permissions"]) {
    const status = (await render(absent)).status;
    assert.equal(hrefs.has(absent), status === 200, `${absent} is linked exactly when its route exists (${status})`);
  }
  // Each page marks its own entry, and only that one.
  for (const [path, current] of [["/", "/"], ["/earn", "/earn"], ["/weekend", "/weekend"], ["/primitives", "/primitives"], ["/pools", "/pools"], ["/options/puts", "/options"], ["/indexes", "/indexes"], ["/products/mag7", "/"], ["/products/mag7/transparency", "/products/mag7/transparency"], ["/borrow", "/borrow"], ["/developers", "/developers"]]) {
    const marked = [...menuOf(visible(await (await render(path)).text())).matchAll(/<a\b[^>]*href="([^"]*)"[^>]*aria-current="page"|<a\b[^>]*aria-current="page"[^>]*href="([^"]*)"/g)].map(([, a, b]) => a ?? b);
    assert.deepEqual(marked, [current], path);
  }
});

test("product pages offer investing from a wallet on Base Sepolia next to the verification", async () => {
  for (const path of ["/", "/products/mag7", "/products/mag7/transparency"]) {
    const page = visible(await (await render(path)).text());
    // The one-click basket buy (Base mainnet, real stocks with USDC) is its own section; the rest of the page is the demo.
    const html = page.replace(/<section class="[^"]*grb-one-click[\s\S]*?<\/section>/, "");
    assert.doesNotMatch(html, /Subscriptions not open|Investment access|Know what you own|before investing|USDC/, path);
    assert.match(html, /href="\/products\/mag7\/transparency"/, path);
    assert.match(html, /Base Sepolia/, path);
  }
  // The contracts are on Base Sepolia: the order panel asks for a wallet, and the Borrow page shows the
  // market's fixed terms; no balance, rate or amount is shown before the browser has read the chain.
  const product = visible(await (await render("/products/mag7")).text());
  assert.match(product, /<h2 id="invest-title">Invest in MAG7<\/h2>/);
  assert.match(product, /Connect wallet to invest on Base Sepolia\. You pay with demo dollars, which have no value, and your MAG7 goes straight to your wallet\./);
  assert.doesNotMatch(product, /Not deployed on Base Sepolia yet/);
  assert.match(product, /href="\/borrow"/, "the MAG7 page's Borrow tab opens the Borrow page");
  assert.doesNotMatch(product, /MAG7 lending market/, "the lending market has its own page");
  const borrow = visible(await (await render("/borrow")).text());
  assert.match(borrow, /<h1[^>]*>Borrow<\/h1>/);
  assert.doesNotMatch(borrow, /Not deployed on Base Sepolia yet/);
  assert.match(borrow, /<div id="borrow" class="grb-lending">/);
  assert.match(borrow, /<h2 id="lending-you">Your position<\/h2>/);
  assert.match(borrow, /Connect wallet to deposit MAG7, borrow against it, or lend demo dollars\./);
  assert.match(borrow, /<dt>Borrow up to<\/dt><dd>50% of the MAG7 value<\/dd>/);
  assert.match(borrow, /<dt>Liquidation<\/dt><dd>When the loan passes 65%<\/dd>/);
  assert.match(borrow, new RegExp(`href="https://sepolia\\.basescan\\.org/address/${PINS.lending}"`), "the lending market's own address");
  // The only dollar amount before a read is the contract's fixed smallest loan.
  assert.deepEqual(borrow.match(/\$\d[\d,.]*/g), ["$10"], "no balance or amount before the chain is read");
  assert.match(product, /href="\/pools"/, "the MAG7 page links to its liquidity pools");
  assert.match(product, /You are on Base Sepolia/);
  assert.match(product, /No real stocks or money/);
  assert.doesNotMatch(product, /Demo balance|demo balance|Use demo balance/, "no balance held for a visitor off chain");
  assert.match(product, new RegExp(`<dt>Share token</dt><dd><a class="grb-inline-tx" href="https://sepolia\\.basescan\\.org/token/${PINS.fund}"[^>]*>MAG7 on Base Sepolia`), "the share token in the fund facts, at the pinned address");
  for (const address of basescanAddresses(product)) assert.ok(PINNED.has(address), `${address} is a pinned contract`);
  assert.match(product, /Price source/);
  assert.match(product, /Coinbase Chainlink NAV feeds on Base/);
  assert.doesNotMatch(product, /Testnet demo · demo dollars|Proof of NAV|model share/, "one testnet notice, customer wording");
  assert.match(product, /id="investment"/);
});

const oneClickSection = html => html.match(/<section class="[^"]*grb-one-click[\s\S]*?<\/section>/)?.[0] ?? "";

test("the one-click basket buy is on in the built default: the real-funds warning, and for a visitor with no wallet the connect prompt, not a button that sends or a dead one", async () => {
  assert.equal(BUILT_VARS.ONE_CLICK_BUY_ENABLED, "true", "the build pins the var to \"true\"");
  assert.deepEqual([BUILT_VARS.ONE_CLICK_MAX_USD, BUILT_VARS.ONE_CLICK_DAILY_USD, BUILT_VARS.ONE_CLICK_MAX_SLIPPAGE_BPS], ["25", "50", "50"], "with its caps unchanged");
  for (const [path, title] of [["/products/mag7", "Buy the seven stocks directly"]]) {
    const oneClick = oneClickSection(visible(await (await render(path)).text()));
    assert.match(oneClick, new RegExp(title), path);
    assert.doesNotMatch(oneClick, /One-click buying is not enabled/, path);
    // The first thing the panel says: real USDC, Base mainnet, the most one order can be.
    assert.match(oneClick, /<b>Real USDC on Base mainnet, at most \$25 an order\.<\/b>/, path);
    assert.match(oneClick, /real Coinbase tokenized stocks with real USDC from your own wallet, up to \$50 a day per wallet/, path);
    assert.match(oneClick, /Up to <b>\$25<\/b> an order and <b>\$50<\/b> a day per wallet\. Each stock is protected by a 0\.50% slippage limit and a 10-minute deadline\./, path);
    // No wallet, and no quote read on the server: the reason, and the only button connects a wallet.
    assert.match(oneClick, /Connect a wallet that holds USDC on Base to buy\./, path);
    const buttons = [...oneClick.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>/g)].map(([tag, label]) => ({ tag, label: label.replace(/<svg\b[\s\S]*?<\/svg>/g, "").replace(/<[^>]*>/g, "") }));
    assert.deepEqual(buttons.map(button => button.label), ["Connect wallet"], path);
    assert.doesNotMatch(buttons[0].tag, /\sdisabled\b/, "no dead button");
    assert.doesNotMatch(oneClick, /Buy for|Review before you buy|Buy with one confirmation|Confirm in your wallet/, "the Buy control waits for a wallet, the attestation, the caps, a live quote and every gate");
    // The panel's own terms: who holds what, who issues what, no advice, no affiliation, not for U.S. persons.
    assert.match(oneClick, /<b>Not an offer and not advice\.<\/b> Basegate never holds your funds and issues nothing: you buy Coinbase tokenized stocks on Aerodrome’s pools from your own wallet/, path);
    assert.match(oneClick, /Basegate takes no fee, gives no investment advice and promises no return\./, path);
    assert.match(oneClick, /not affiliated with, endorsed by or sponsored by Coinbase, Aerodrome, Base or any company named here\. Not available to U\.S\. persons or in the United States and its territories\./, path);
    assert.match(oneClick, /refused while the US session is closed, a feed is over 24 hours old or a token is paused, or any pool is more than 1% from its NAV feed/, path);
  }
  // The pages that said no real money moves now name the exception.
  const start = visible(await (await render("/start")).text());
  assert.match(start, /Steps 1 to 5 use demo funds only; step 6 has one optional action with real funds, marked as such\./);
  assert.match(start, /Real funds, optional: buy the real Coinbase tokenized stocks on Base mainnet in MAG7’s weights with your own USDC/);
  assert.doesNotMatch(start, /Nothing here is real money|One-click buying is not enabled/);
  const risks = visible(await (await render("/limitations")).text());
  assert.match(risks, /<h2>Buying the stocks directly uses real funds<\/h2>/);
  assert.match(risks, /Apart from buying the stocks directly, described next, no real money moves/);
  assert.doesNotMatch(risks, /value\. No real money moves/);
  assert.match(visible(await (await render("/products/mag7")).text()), /The one exception to the demo is the one-click basket buy on the MAG7 and index pages/);
});

test("with ONE_CLICK_BUY_ENABLED at \"false\" the page is the read-only preview again: it says so and has no control that sends", async () => {
  await withVar("ONE_CLICK_BUY_ENABLED", "false", async () => {
    const product = visible(await (await render("/products/mag7")).text());
    const oneClick = oneClickSection(product);
    assert.match(oneClick, /Buy the seven stocks directly/);
    assert.match(oneClick, /One-click buying is not enabled\./);
    assert.match(oneClick, /nothing in this panel can send a transaction/);
    assert.doesNotMatch(oneClick, /Buy for|Buy with one confirmation|Connect wallet|Real USDC on Base mainnet|<button\b/, "no button at all");
    assert.doesNotMatch(product, /The one exception to the demo/);
    const start = visible(await (await render("/start")).text());
    assert.match(start, /Nothing here is real money\./);
    assert.match(start, /One-click buying is not enabled, so it is a read-only preview\./);
    const risks = visible(await (await render("/limitations")).text());
    assert.match(risks, /No real money moves, and Basegate does not hold the underlying tokenized stocks/);
    assert.doesNotMatch(risks, /Buying the stocks directly uses real funds/);
  });
  // Any value but the exact string "true" is off, and so is no value at all.
  for (const value of ["TRUE", "1", ""]) await withVar("ONE_CLICK_BUY_ENABLED", value, async () => assert.match(oneClickSection(visible(await (await render("/products/mag7")).text())), /One-click buying is not enabled\./, JSON.stringify(value)));
});

test("Pools offers liquidity from a wallet on Base Sepolia, and shows no pool figure before the browser has read the pools", async () => {
  const response = await render("/pools");
  assert.equal(response.status, 200);
  const html = visible(await response.text());
  assert.match(html, /<h1>Pools<\/h1>/);
  assert.match(html, /Provide liquidity to MAG7 with demo dollars; providers receive a share of the fee on every trade\./);
  assert.doesNotMatch(html, /Not deployed on Base Sepolia yet/);
  assert.match(html, /Connect wallet to provide liquidity with MAG7 and demo dollars, which have no value, and receive a share of the pool’s fees\./);
  assert.match(html, /Demo dollars and MAG7 have no value\. Every figure here is read from the pools on Base Sepolia\./);
  assert.match(html, /You are on Base Sepolia\. Balances are demo funds with no real value\./);
  assert.doesNotMatch(html, /Example account|\$12,454|Try to break it|npm run|viem|parseAbi|addLiquidity\(|coming soon/i, "no pitch, code or promise");
  // Before the browser reads the pools, the only dollar amount is the worked example of a $1,000
  // deposit under "If the NAV moves": no pool value, price or volume.
  const beforeExample = html.slice(0, html.indexOf("If the NAV moves"));
  assert.equal(beforeExample.match(/\$\d[\d,.]*/g), null, "no pool figure before a read");
  assert.match(html, /A deposit worth \$1,000 in demo dollars at the NAV, half of it in MAG7/);
  assert.match(html, /Reading market activity from Base Sepolia…/);
  for (const address of basescanAddresses(html)) assert.ok(PINNED.has(address), `${address} is a pinned contract`);
  assert.match(html, /<title>Pools · Basegate<\/title>/);
  assert.equal(html.match(/You are on Base Sepolia/g).length, 1, "one testnet notice");
});

test("legacy URLs route to the dollar product, and the retired paper Lab's are gone", async () => {
  for (const [path, target] of [["/?app=select", "/products/mag7"], ["/?app=portfolio", "/portfolio"], ["/proof", "/products/mag7/transparency"], ["/calls", "/options"], ["/puts", "/options/puts"]]) {
    const response = await render(path);
    assert.ok([307, 308].includes(response.status), `${path}: ${response.status}`);
    assert.equal(new URL(response.headers.get("location"), "http://localhost").pathname, target);
  }
  for (const path of ["/etfs/grb-core", "/lab", "/lab/strategies/grb-core", "/lab/verification", "/activity", `/activity/0x${"a".repeat(64)}`, "/api/market", "/api/portfolio"]) {
    assert.equal((await render(path)).status, 404, path);
  }
});

test("public Portfolio does not contain the local example account or simulated balances, and no operator console is public", async () => {
  const html = visible(await (await render("/portfolio")).text());
  assert.doesNotMatch(html, /12,454|125\.250000|Example account|Preview processing/);
  const operations = visible(await (await render("/?app=operations")).text());
  assert.doesNotMatch(operations, /Operator workspace|Fund operations|operator access/i, "the old operator console is not served to the public");
  assert.match(operations, /Magnificent 7 Basket/);
  const missing = await render("/not-a-page");
  assert.equal(missing.status, 404);
  assert.match(visible(await missing.text()), /Page not found/);
  const response = await render("/design-preview?screen=portfolio");
  assert.equal(response.status, 404, "design fixtures must not be served by the production build");
});

test("transparency is a customer proof page that starts unverified and states its scope", async () => {
  const response = await render("/products/mag7/transparency");
  const html = visible(await response.text());
  assert.equal(response.status, 200);
  // The registry is pinned, and nothing has been read yet: every check is waiting, none has passed or failed.
  assert.doesNotMatch(html, /Not deployed on Base Sepolia yet|No NAV record to check yet/);
  assert.match(html, /Checking the MAG7 price/);
  assert.match(html, /Waiting for prices/);
  assert.match(html, /Waiting for pool prices/);
  assert.match(html, /Loading records…/);
  assert.doesNotMatch(html, /A price source could not be reached/);
  assert.match(html, new RegExp(`href="https://sepolia\\.basescan\\.org/address/${PINS.registry}`), "the price history is the pinned registry's");
  assert.match(html, /Coinbase NAV feeds/);
  assert.match(html, /Base pool prices/);
  assert.doesNotMatch(html, /OKX|X Layer|xStock/);
  assert.match(html, /Your browser’s result/);
  assert.match(html, /A calculation check, not a third price source/);
  assert.match(html, /Recent records/);
  assert.match(html, /Compare prices/);
  assert.match(html, /See the calculation/);
  assert.match(html, /Published record/);
  assert.match(html, /range is ±1% of the basket value at the NAV feeds/);
  assert.match(html, /do not confirm asset backing/);
  assert.doesNotMatch(html, /Price checks complete|Record matches|Calculation matches/, "no success before browser checks complete");
  assert.doesNotMatch(html, /Try to break it|npm run|Who controls the contracts|SHA-256|Public RPC|JavaScript|fingerprint|The technical checks/);
  const prices = [...html.matchAll(/class="grb-price-source[^"]*"[^>]*>([\s\S]*?)<\/article>/g)];
  assert.equal(prices.length, 3);
  assert.ok(prices.every(([, card]) => !/\$\d/.test(card)), "no fabricated price before data arrives");
});

test("Who can do what lists every contract's keys at its pinned address, claims no holder before the chain is read, and is linked from Risks, Integrations and the footer", async () => {
  const response = await render("/permissions");
  assert.equal(response.status, 200);
  const raw = visible(await response.text());
  const html = raw.replace(/<[^>]+>/g, " ").replace(/&#x27;|’/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");
  assert.match(html, /Who can do what\./);
  // The Base Sepolia contracts are deployed: each is linked at its pinned address, and until the browser
  // has read the chain no holder and no pause state is claimed. The Base mainnet ones say they are not deployed.
  assert.match(html, /Roles and pause flags below are read from Base Sepolia by your browser\./);
  assert.doesNotMatch(html, /Not deployed on Base Sepolia yet/);
  assert.ok((html.match(/Not read from Base Sepolia yet\./g) ?? []).length >= 14, "each Base Sepolia contract waits for the browser's read");
  assert.match(html, /Administrator: not read\./);
  assert.match(html, /Publisher: not read\./);
  assert.match(html, /Not deployed on Base yet\./);
  assert.doesNotMatch(html, /Paused now|Not paused/);
  const linked = new Set(basescanAddresses(raw));
  for (const address of linked) assert.ok(PINNED.has(address), `${address} is a pinned contract`);
  for (const [name, address] of Object.entries({ registry: PINS.registry, fund: PINS.fund, dollar: PINS.dollar, lending: PINS.lending, callDesk: PINS.callDesk, putDesk: PINS.putDesk, v4Hook: PINS.v4Pool.hook, rangeHook: PINS.rangePool.hook })) assert.ok(linked.has(address), `${name} is linked at its address`);
  // The keys, in plain words, and the contracts with none.
  assert.match(html, /The administrator can pause the fund/);
  assert.match(html, /The administrator cannot move, burn or seize anyone's MAG7\./);
  assert.match(html, /No key exists for .*GrabitFeedNav.*GrabitSessionGuard.*GrabitIndexFactory.*: no owner, administrator, pause or setter\./);
  for (const name of ["GrabitCallDesk", "GrabitPutDesk", "GrabitNavRegistry", "GrabitBasketFund", "GrabitDemoDollar", "GrabitLendingMarket", "GrabitRwaLiquidityHook", "GrabitRangeLiquidityHook"]) assert.match(html, new RegExp(name));
  assert.match(html, /Shown by onchain\/test\/Permissions\.test\.ts/);
  assert.match(html, /unaudited/);
  for (const path of ["/limitations", "/developers", "/"]) assert.match(await (await render(path)).text(), /href="\/permissions"/, path);
});

test("the developer page keeps the checks, the experiment on a local copy and the evidence file", async () => {
  const html = visible(await (await render("/developers")).text());
  assert.match(html, /Verify it yourself/);
  assert.match(html, /Who controls the contracts/);
  assert.match(html, /Reading the published record/);
  assert.match(html, /Original composition document/);
  assert.match(html, /latest 12 publications/);
  assert.match(html, /Download evidence/);
  assert.match(html, /npm run verify:evidence/);
  // The experiment is labelled as a browser copy and shows no result before the record is read.
  assert.match(html, /Try to break it/);
  assert.match(html, /edits a copy of the published document in your browser/);
  assert.match(html, /The published record is not changed/);
  assert.match(html, /starts once this browser has read the published record/);
  assert.doesNotMatch(html, /All three checks pass|Try changing one price|Try a change/);
  assert.doesNotMatch(html, /<details[^>]*\bopen(?:[=>\s])/);
});

test("public pages are in US dollars and say nothing of paper portfolios", async () => {
  for (const path of ["/", "/weekend", "/primitives", "/start", "/pools", "/borrow", "/options", "/options/puts", "/products/mag7", "/products/mag7/transparency", "/portfolio", "/developers", "/issuers", "/methodology", "/limitations", "/permissions", "/status"]) {
    const html = visible(await (await render(path)).text());
    assert.doesNotMatch(html, /\bKRW\b|₩|paper portfolio|paper strateg|Strategy Lab|GRBCORE|share ledger|earlier work/i, path);
    if (!["/developers", "/issuers", "/status"].includes(path)) {
      assert.doesNotMatch(html, /SHA-256|canonical JSON|npm run|Public RPC|product key|database budget|arbitrage keeper|unitsWad|priceMicros|Try to break it|Who controls the contracts/i, path);
    }
  }
});

test("public pages and llms.txt name no earlier network, wallet or token family", async () => {
  const earlier = /okx|onchainos|x[ -]?layer|\bokb\b|giwa|xstock|dojang/i;
  // A built file's name ends in a content hash ("/assets/WalletPortfolio-C5f4OoKX.js"), eight random
  // characters that can spell one of these by chance; the hash is not a name, so it is left out.
  const named = html => visible(html).replace(/(\/assets\/[A-Za-z0-9_.-]*?)-[A-Za-z0-9_-]{8}(\.(?:js|css))/g, "$1$2");
  assert.equal(named('<link href="/assets/WalletPortfolio-C5f4OoKX.js"/> OKX'), '<link href="/assets/WalletPortfolio.js"/> OKX');
  for (const path of ["/", "/weekend", "/primitives", "/start", "/pools", "/borrow", "/options", "/options/puts", "/calls", "/indexes", "/products/mag7", "/products/mag7/transparency", "/portfolio", "/developers", "/issuers", "/methodology", "/limitations", "/permissions", "/status", "/embed/mag7", "/proof"]) {
    assert.doesNotMatch(named(await (await render(path)).text()), earlier, path);
  }
  const { readFile } = await import("node:fs/promises");
  assert.doesNotMatch(await readFile(new URL("../public/llms.txt", import.meta.url), "utf8"), earlier, "llms.txt");
});

test("public pages and llms.txt carry no earlier project or fund name", async () => {
  // The project and the fund were renamed to Basegate and MAG7. The old names are spelled with a
  // character class here so that a repository-wide search for them finds nothing.
  const earlier = /gan[y]mede|us[ ]tech[ ]basket|us-tech[-]x|\bU[S]TX\b|\bg[m]d-|\bG[M]D\b/i;
  for (const path of ["/", "/weekend", "/primitives", "/start", "/pools", "/borrow", "/options", "/options/puts", "/calls", "/indexes", "/products/mag7", "/products/mag7/transparency", "/portfolio", "/developers", "/issuers", "/methodology", "/limitations", "/permissions", "/status", "/embed/mag7", "/proof"]) {
    const html = await (await render(path)).text();
    assert.doesNotMatch(html, earlier, path);
    if (path !== "/proof" && path !== "/calls") assert.match(visible(html), /Basegate|MAG7/, path); // /proof and /calls redirect
  }
  const { readFile } = await import("node:fs/promises");
  assert.doesNotMatch(await readFile(new URL("../public/llms.txt", import.meta.url), "utf8"), earlier, "llms.txt");
});

test("Portfolio reads real tokenized stocks read-only and offers the basket calculator", async () => {
  const html = visible(await (await render("/portfolio")).text());
  assert.match(html, /Connect wallet/);
  assert.match(html, /Or view any public address/);
  assert.match(html, /does not request a payment or signature/);
  assert.match(html, /<h2 id="wallet-title">Your wallet<\/h2>/);
  assert.match(html, /<h1[^>]*>Portfolio<\/h1>/);
  assert.doesNotMatch(html, /Size a MAG7-weighted basket/);
  assert.doesNotMatch(html, /GRBCORE|testnet share records|Invest in MAG7/);
});

test("the product page shows fund figures and the home page's market shows the price source and Base Sepolia", async () => {
  const product = visible(await (await render("/products/mag7")).text());
  assert.match(product, /Fund overview/);
  assert.match(product, /href="#overview"/);
  assert.match(product, /Minimum order/);
  assert.match(product, /Net flows, 24h/);
  assert.doesNotMatch(product, /Recent investor activity/);
  // Market activity is read in the browser, so the page arrives with the section and no rows.
  assert.match(product, /<section id="activity"[^>]*aria-labelledby="activity-title"/);
  assert.match(product, /Market activity/);
  assert.match(product, /href="#activity"/);
  assert.match(product, /Reading market activity from Base Sepolia/);
  const markets = visible(await (await render("/")).text());
  // On the page itself, beside the NAV (it used to be matched in the old page description).
  assert.match(markets, /<section id="market-fund-preview"[\s\S]*?Priced from Coinbase’s Chainlink NAV feeds on Base[\s\S]*?<\/section>/);
  // The cross-check lives on Transparency (under Status); Markets and the MAG7 page link to it instead of repeating it.
  assert.doesNotMatch(product, /grb-price-confidence/);
  assert.doesNotMatch(markets, /grb-price-confidence/);
  const transparency = visible(await (await render("/products/mag7/transparency")).text());
  assert.match(transparency, /class="grb-price-confidence"/);
  assert.match(transparency, /Two price sources/);
  assert.doesNotMatch(transparency, /Price checks complete/, "price comparison starts unchecked");
  // The activity list lives on the MAG7 page; Markets keeps to the basket and the product tiles.
  assert.doesNotMatch(markets, /grb-market-pulse/);
  assert.match(markets, /href="\/issuers"/);
  assert.match(markets, /href="\/developers"/);
});

test("issuer, developer and embed pages render for partners", async () => {
  const issuers = visible(await (await render("/issuers")).text());
  assert.match(issuers, /Give your basket a clear price/);
  assert.match(issuers, /Contact us/);
  assert.match(issuers, /Start on Testnet/);
  assert.match(issuers, /No paid issuer service or real-money fund is currently offered/);
  assert.doesNotMatch(issuers, /Roadmap|The road to mainnet|How Basegate earns|database writes|configuration file|SHA-256/);
  const developers = visible(await (await render("/developers")).text());
  assert.match(developers, /\/api\/v1\/mag7/);
  assert.match(developers, /latestNav/);
  assert.match(developers, /href="\/api\/v1\/openapi.json"/);
  assert.match(developers, /href="\/llms.txt"/);
  assert.match(developers, /\/embed\/mag7/);
  assert.match(developers, /verify:evidence/);
  assert.match(developers, /Invest from a wallet or a contract/);
  // The Base Sepolia contracts are deployed: the samples and links name the addresses the build pins.
  assert.match(developers, new RegExp(`const fund = &quot;${PINS.fund}&quot;;`));
  assert.match(developers, new RegExp(`const dollar = &quot;${PINS.dollar}&quot;;`));
  assert.match(developers, new RegExp(`href="https://sepolia\\.basescan\\.org/token/${PINS.fund}"[^>]*>MAG7 token on Basescan`));
  assert.match(developers, new RegExp(`AggregatorV3Interface\\(${PINS.feed}\\)`, "i"), "the MAG7 / USD feed's address in the Solidity sample");
  assert.doesNotMatch(developers, /not deployed on base sepolia yet/i);
  // What is meant for Base mainnet is not deployed, and its samples say so instead of naming an address.
  if (!MAINNET) {
    assert.match(developers, /AggregatorV3Interface\(address\(0\) \/\* GrabitFeedNav: not deployed on base yet \*\/\)/);
    assert.match(developers, /AggregatorV3Interface\(address\(0\) \/\* GrabitSessionGuard: not deployed on base yet \*\/\)/);
  } else {
    assert.match(developers, new RegExp(`AggregatorV3Interface\\(${MAINNET.feedNav}\\)`, "i"));
    assert.match(developers, new RegExp(`AggregatorV3Interface\\(${MAINNET.sessionGuard}\\)`, "i"));
  }
  // Every address named is one the build pins, or Coinbase's own AAPLc NAV feed on Base mainnet in the Base panel's sample.
  for (const [address] of developers.matchAll(/0x[0-9a-f]{40}(?![0-9a-f])/gi)) assert.ok(PINNED.has(address.toLowerCase()) || address.toLowerCase() === "0x787f13dea48db0897cbcdd985de77809d837f988", `${address} is pinned`);
  // "Real tokens": the in-kind vault's recorded simulation, as a dated record of a vault that is not deployed.
  const realTokens = developers.slice(developers.indexOf('id="real-tokens"'), developers.indexOf("</article>", developers.indexOf('id="real-tokens"')));
  assert.match(realTokens, /Real tokens/);
  assert.match(realTokens, /GrabitBasketVault, the in-kind vault: Not deployed on Base yet, and no deployment is planned/);
  assert.match(realTokens, /one recorded simulation at Base block [\d,]+ \(\d{1,2} \w{3} 2026, \d\d:\d\d UTC\), not a live reading/);
  assert.match(realTokens, /eth_simulateV1/);
  assert.match(realTokens, /simulated USDC/);
  assert.match(realTokens, />UNAVAILABLE</);
  for (const symbol of ["AAPLc", "MSFTc", "NVDAc", "AMZNc", "METAc", "TSLAc", "GOOGLc"]) assert.match(realTokens, new RegExp(`<td>${symbol}</td>`));
  assert.match(realTokens, /redeem<\/code> reverted <code>TransferFailed<\/code>/);
  assert.match(realTokens, /npm run simulate:vault/);
  assert.match(developers, /Read the NAV from a contract/);
  assert.match(developers, /Trade MAG7 on Base Sepolia/);
  assert.match(developers, /A keeper checks the pool every five minutes and sends that trade when closing the gap earns at least a cent/);
  assert.match(developers, /quotes the fund and the three pools for each order and routes it to the best price/);
  assert.match(developers, /Its eleven tools read and never sign/);
  assert.match(developers, /Use MAG7 as collateral/);
  assert.match(developers, /Provide liquidity/);
  assert.match(developers, /\/api\/v1\/mag7\/pools/);
  assert.match(developers, /npm run fork:v4/);
  assert.match(developers, /http:\/\/localhost(?::3000)?\/mcp/, "examples name the site that served the page");
  assert.doesNotMatch(developers, /never signs/, "a wallet signs orders on Base Sepolia");
  const embed = await render("/embed/mag7");
  assert.equal(embed.status, 200);
  const badge = visible(await embed.text());
  assert.match(badge, /<h1>MAG7 · Magnificent 7 Basket<\/h1>/);
  assert.match(badge, /Checking the record/);
  assert.doesNotMatch(badge, /Primary navigation/);
  assert.equal(embed.headers.get("x-frame-options"), null, "partners can frame the badge");
  assert.match(badge, /Testnet demo: MAG7 and demo dollars have no value\. Not an offer; not for U\.S\. persons\./, "the framed badge carries its own notice");
  // The second, configuration-file basket and its badge are gone with MAG3.
  assert.doesNotMatch(developers, /Publish your own basket|basket:publish|\/embed\/basket/);
  assert.equal((await render("/embed/basket?config=/baskets/mag3/basket.json")).status, 404);
});

test("the home page's market shows MAG7 alone, and the other funds' pages are gone", async () => {
  const markets = visible(await (await render("/")).text());
  assert.doesNotMatch(markets, /All products|RWA baskets|Covered-call|Structured notes|M7X|SPYC|ELS1/);
  for (const id of ["spy-covered-call", "qqq-covered-call", "spy-qqq-autocall-1", "magnificent-7", "ai-chips", "crypto-economy", "us-core", "retail-favorites", "mag7"]) {
    assert.equal((await render(`/funds/${id}`)).status, 404, id);
  }
});

test("pages refuse to be framed while the badges may be, and every response carries the security headers", async () => {
  const page = await render("/products/mag7");
  assert.equal(page.headers.get("x-frame-options"), "DENY");
  assert.match(page.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/);
  assert.match(page.headers.get("content-security-policy") ?? "", /object-src 'none'/);
  assert.equal(page.headers.get("x-content-type-options"), "nosniff");
  assert.equal(page.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
  const badge = await render("/embed/mag7");
  assert.equal(badge.status, 200);
  assert.equal(badge.headers.get("x-frame-options"), null);
  assert.match(badge.headers.get("content-security-policy") ?? "", /frame-ancestors \*/);
  const moved = await render("/proof");
  assert.equal(moved.status, 307);
  assert.equal(moved.headers.get("x-content-type-options"), "nosniff");
});

test("every script carries the response's own nonce for the reported script policy, and a client cannot choose it", async () => {
  const nonceOf = (response) => /^script-src 'self' 'nonce-([A-Za-z0-9+/=]+)'$/.exec(response.headers.get("content-security-policy-report-only") ?? "")?.[1];
  for (const pathname of ["/", "/pools", "/embed/mag7"]) {
    const response = await render(pathname);
    const nonce = nonceOf(response);
    assert.ok(nonce && nonce.length >= 22, `${pathname} has a script nonce`);
    const scripts = (await response.text()).match(/<script\b[^>]*>/gi) ?? [];
    assert.ok(scripts.length > 0, `${pathname} has scripts`);
    for (const tag of scripts) assert.ok(tag.includes(`nonce="${nonce}"`), `${pathname}: ${tag} carries the nonce`);
  }
  // Two requests get two nonces, and one sent by the client is replaced.
  const [first, second] = [nonceOf(await render("/")), nonceOf(await render("/"))];
  assert.notEqual(first, second);
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}-chosen`);
  const { default: worker } = await import(workerUrl.href);
  const chosen = await worker.fetch(new Request("http://localhost/", { headers: { accept: "text/html", "x-nonce": "chosen", "content-security-policy": "script-src 'nonce-chosen'" } }),
    { ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) } }, { waitUntil() {}, passThroughOnException() {} });
  assert.notEqual(nonceOf(chosen), "chosen");
  assert.doesNotMatch(await chosen.text(), /nonce="chosen"/);
});

test("Options: the Calls tab offers the deployed call desk to a wallet and explains the pricing, with no figure before the NAV is read", async () => {
  const response = await render("/options");
  assert.equal(response.status, 200);
  const html = visible(await response.text());
  assert.match(html, /<h1[^>]*>Options<\/h1>/);
  assert.doesNotMatch(html, /Not deployed on Base Sepolia yet/);
  assert.match(html, /<h3 id="calls-panel-title">Your covered calls<\/h3>/);
  assert.match(html, /Connect wallet to deposit MAG7 or buy calls\./);
  assert.match(html, /Settled epochs/);
  assert.match(html, new RegExp(`href="https://sepolia\\.basescan\\.org/address/${PINS.callDesk}"[^>]*>View the desk on Base Sepolia`), "the desk at its pinned address");
  assert.match(html, /How a week’s call is priced/);
  assert.match(html, /Reading the MAG7 NAV…/);
  assert.match(html, /How the desk works/);
  assert.match(html, /first MAG7 NAV record at or after expiry/);
  assert.doesNotMatch(html, /Ready to claim|\$\d/, "no position and no price before the wallet and the NAV are read");
  // Both tabs are links, the Calls tab marked as the page shown.
  assert.match(html, /<nav class="grb-options-tabs" aria-label="Options desk"><a[^>]*href="\/options" aria-current="page"[^>]*>Covered calls<\/a><a[^>]*href="\/options\/puts"[^>]*>Cash-secured puts<\/a><\/nav>/);
  // The sidebar lists the options desk under Primitives, after the pools, and marks it as the page shown.
  assert.match(sidebarOf(html), /Invest<\/span>[\s\S]*?href="\/pools"[^>]*>[\s\S]*?Pools[\s\S]*?href="\/options" aria-current="page"[^>]*>[\s\S]*?Options<[\s\S]*?Verify/);
});

test("Options: the Puts tab offers the deployed put desk to a wallet and explains a put's price and collateral, with no figure before the NAV is read", async () => {
  const response = await render("/options/puts");
  assert.equal(response.status, 200);
  const html = visible(await response.text());
  assert.match(html, /<h1[^>]*>Options<\/h1>/);
  assert.doesNotMatch(html, /Not deployed on Base Sepolia yet/);
  assert.match(html, /<h3 id="puts-panel-title">Your puts<\/h3>/);
  assert.match(html, /Connect wallet to write or buy puts\./);
  assert.match(html, /Settled put epochs/);
  assert.match(html, new RegExp(`href="https://sepolia\\.basescan\\.org/address/${PINS.putDesk}"[^>]*>View the put desk on Base Sepolia`), "the desk at its pinned address");
  assert.match(html, /Reading the MAG7 NAV…/);
  assert.match(html, /How a week’s put is priced/);
  assert.match(html, /How the put desk works/);
  assert.match(html, /puts on as many MAG7 shares as the collateral pays for at the strike, never more/);
  assert.match(html, /first MAG7 NAV record at or after expiry/);
  assert.doesNotMatch(html, /Ready to claim|coming soon|\$\d/i, "no position and no price before the wallet and the NAV are read");
  assert.match(html, /href="\/options\/puts" aria-current="page"[^>]*>Cash-secured puts/);
  // The sidebar still marks Options as the page shown.
  assert.match(html, /href="\/options" aria-current="page"[^>]*>[\s\S]*?Options/);
});

test("Indexes previews in the browser, and says the factory is not deployed on Base instead of offering a transaction", async () => {
  const html = visible(await (await render("/indexes")).text());
  assert.match(html, /<h1>Indexes<\/h1>/);
  assert.match(html, /Build your own index of Coinbase tokenized stocks/);
  if (!MAINNET?.indexFactory) assert.match(html, /Index factory not deployed on Base yet/);
  else assert.doesNotMatch(html, /Index factory not deployed on Base yet/);
  assert.doesNotMatch(html, /coming soon/i);
  if (!MAINNET?.indexFactory) assert.doesNotMatch(html, /Create on Base/);
  for (const symbol of ["NVDAc", "ANTc", "SPCXc"]) assert.match(html, new RegExp(symbol));
  assert.doesNotMatch(html, /COINc/);
  const detail = visible(await (await render(`/indexes/0x${"1".repeat(40)}`)).text());
  if (!MAINNET?.indexFactory) assert.match(detail, /Index factory not deployed on Base yet, so no index exists to read/);
});


test("the quick start walks the loop in order, marks no step done before it is checked, and says what is not deployed on Base", async () => {
  const response = await render("/start");
  assert.equal(response.status, 200);
  const html = visible(await response.text());
  assert.match(html, /<title>Try it in 3 minutes · Basegate<\/title>/);
  assert.match(html, /<h1>Try Basegate in 3 minutes<\/h1>/);
  const steps = [...html.matchAll(/<h2 id="start-step-(\d)"><span class="grb-sr-only">Step \d: <\/span>([^<]*)<\/h2>/g)].map(([, n, title]) => [Number(n), title]);
  assert.deepEqual(steps.map(([n]) => n), [1, 2, 3, 4, 5, 6]);
  assert.match(steps[1][1], /Connect a wallet on Base Sepolia/);
  assert.match(html, /Apple, Microsoft, NVIDIA, Amazon, Meta, Tesla and Alphabet/);
  // The Base Sepolia contracts are deployed, so no step says otherwise; before the browser has read
  // the feeds, the wallet and the record, the steps that need a read are still checking and the rest
  // are to do: none is done, and there is no figure.
  assert.doesNotMatch(html, /Not deployed on Base Sepolia yet/);
  assert.deepEqual([...html.matchAll(/grb-start-step is-([a-z]+)/g)].map(([, state]) => state), ["checking", "todo", "todo", "todo", "checking", "todo"]);
  assert.match(html, /Reading the seven feeds from Base…/);
  assert.match(html, /Connect a wallet first\./);
  assert.match(html, /Deposit MAG7 for a covered call’s premium or demo dollars for a cash-secured put’s, or buy either, priced on chain with Black–Scholes\./);
  // The index factory is meant for Base mainnet and is not deployed there.
  if (!MAINNET?.indexFactory) assert.match(html, /factory: not deployed on Base yet/);
  else assert.doesNotMatch(html, /factory: not deployed on Base yet/);
  assert.match(html, /Usage since launch/);
  assert.doesNotMatch(html, /grb-start-step is-done/, "no step is done before anything is read");
  assert.doesNotMatch(html, /\$\d|coming soon/i, "no figure before a read, and no promise");
  for (const href of ["/products/mag7#investment", "/portfolio", "/products/mag7/transparency", "/indexes", "/options", "/pools"]) assert.match(html, new RegExp(`href="${href}"`), href);
});

test("the More menu and the story page lead to the quick start, the session wave to the weekend story, and the menu lists every page", async () => {
  const html = visible(await (await render("/")).text());
  assert.match(sidebarOf(html), /href="\/start"[^>]*>[\s\S]*?Try it in 3 minutes/, "the quick start in the More menu");
  assert.match(html, /<div class="bg-wave[^"]*">[\s\S]*?href="\/weekend"[^>]*>When the market closes/, "the weekend story on the session wave");
  assert.match(html, /Apple, Microsoft, NVIDIA, Amazon, Meta, Tesla, Alphabet</, "the seven constituents, no others");
  assert.doesNotMatch(html, /Oracle|Palantir/);
  const menu = html.match(/<nav id="grb-mobile-menu-panel"[^>]*>([\s\S]*?)<\/nav>/)?.[1];
  assert.ok(menu, "the phone menu is rendered");
  for (const href of ["/start", "/weekend", "/primitives", "/", "/pools", "/borrow", "/options", "/portfolio", "/products/mag7/transparency", "/methodology", "/limitations", "/status", "/indexes", "/developers", "/issuers"]) assert.match(menu, new RegExp(`href="${href}"`), href);
  assert.match(html, /aria-controls="grb-mobile-menu-panel"/);
  assert.match(visible(await (await render("/weekend")).text()), /href="\/start"[^>]*>[\s\S]*?Try it in 3 minutes/);
  // The quick start opens with the same sentence.
  assert.ok(visible(await (await render("/start")).text()).includes(`<p>${POSITIONING.line} Six steps through it, each checked live against your wallet and the chain.`));
});

test("Integrations lists the Base primitives with their state and how to read each", async () => {
  const html = visible(await (await render("/developers")).text());
  assert.match(html, /What’s new on Base/);
  for (const name of ["Coinbase NAV feeds", "GrabitFeedNav", "GrabitSessionGuard", "Session guard adapters", "Weekend indicative value", "GrabitIndexFactory", "Weekend-aware v4 pools", "Covered call desk", "Cash-secured put desk"]) assert.match(html, new RegExp(`<h3 id="base-[a-z-]+">${name}</h3>`), name);
  assert.match(html, /new GrabitMorphoOracle\(guard, (address\(0\)|0x[0-9a-fA-F]{40}), 8, 6/);
  assert.match(html, /href="https:\/\/github\.com\/mycyi1994-hash\/BASEHACK\/blob\/main\/docs\/INTEGRATING_SESSION_GUARD\.md"/);
  assert.match(html, /Basegate is not affiliated with those protocols\./);
  if (!MAINNET?.indicativeNav) assert.match(html, /GrabitIndicativeNav: Not deployed on Base yet\./);
  assert.match(html, /It is indicative, not a NAV: nothing here settles, lends or liquidates on it/);
  assert.match(html, /latestRoundData\(\) returns/);
  assert.match(html, /MarketClosed\(SessionState state, uint256 nextOpen\)/);
  // The desks and the v4 pools are on Base Sepolia, each card linked at its pinned address; the Base mainnet ones are not deployed.
  assert.doesNotMatch(html, /Not deployed on Base Sepolia yet/);
  const base = html.slice(html.indexOf("What’s new on Base"));
  for (const address of [PINS.callDesk, PINS.putDesk, PINS.v4Pool.hook]) assert.ok(basescanAddresses(base).includes(address), `${address} is linked in the Base panel`);
  const undeployed = [MAINNET?.feedNav, MAINNET?.sessionGuard, MAINNET?.morphoOracle, MAINNET?.indexFactory].filter((pin) => !pin).length;
  assert.equal(base.match(/<p class="grb-base-state" role="status">Not deployed on Base yet\./g)?.length ?? 0, undeployed, "the feed NAV, the guard, the adapters and the index factory");
  if (!MAINNET?.indexFactory) assert.match(html, /address\(0\) \/\* GrabitIndexFactory: not deployed on base yet \*\//, "no address stands in for an undeployed contract");
  assert.doesNotMatch(html, /basescan\.org\/address\/0x0{40}/);
});

test("every page carries the Farcaster mini app embed, and the Worker serves the manifest from config", async () => {
  const html = await (await render("/start")).text();
  const tag = (name) => { const match = html.match(new RegExp(`<meta name="${name}" content="([^"]*)"`)); return match ? JSON.parse(match[1].replaceAll("&quot;", "\"").replaceAll("&amp;", "&")) : null; };
  const miniapp = tag("fc:miniapp");
  assert.ok(miniapp, "fc:miniapp meta tag");
  assert.equal(miniapp.version, "1");
  assert.equal(miniapp.button.action.type, "launch_miniapp");
  assert.match(miniapp.imageUrl, /^http:\/\/localhost(:\d+)?\/miniapp\/embed\.png$/);
  assert.equal(tag("fc:frame")?.button.action.type, "launch_frame");
  const manifest = await render("/.well-known/farcaster.json");
  assert.equal(manifest.status, 200);
  const body = await manifest.json();
  assert.equal(body.accountAssociation, undefined, "no association is configured in the build");
  assert.equal(body.miniapp.name, "Basegate");
  assert.equal(manifest.headers.get("X-Frame-Options"), "DENY");
});

test("Status says what is alive now: the pinned contracts, and with no database and no relayer in the test it says exactly that", async () => {
  const response = await render("/status");
  assert.equal(response.status, 200);
  const html = visible(await response.text());
  assert.match(html, /<h1[^>]*>Status<\/h1>/);
  assert.match(html, /As of \d{1,2} \w{3}, \d\d:\d\d UTC · every 30s/);
  // One light per part, each with its state in its accessible name; no database and no relayer here.
  const lights = [...html.matchAll(/<a href="#[a-z]+" aria-label="([^"]*)"><i class="bg-signal is-([a-z]+)"/g)].map(([, label, tone]) => [label.split(":")[0], tone]);
  assert.deepEqual(lights.map(([name]) => name), ["NAV record", "US session", "Pricing gates", "Record job", "Scheduled jobs", "Base Sepolia RPC", "Relayer", "Database", "Contracts"]);
  assert.deepEqual(Object.fromEntries(lights)["Database"], "off");
  assert.deepEqual(Object.fromEntries(lights)["Base Sepolia RPC"], "live");
  assert.match(html, /aria-label="Relayer: Unavailable\. Not configured"/);
  // The pages that show the working, then the full details.
  assert.deepEqual([...html.matchAll(/<a href="([^"]*)" class="bg-tile"/g)].map(([, href]) => href), ["/products/mag7/transparency", "/weekend", "/methodology", "/limitations", "/permissions"]);
  assert.match(html, /<details id="status-details" class="bg-card bg-status-details"><summary>Details<\/summary>/);
  assert.match(html, /As of \d{1,2} \w{3} 20\d\d, \d\d:\d\d UTC\. Read again every 30 seconds\./);
  // The last record and the last attempt: unavailable, each with its reason, and no figure.
  assert.match(html, /Last NAV record[\s\S]*?UNAVAILABLE[\s\S]*?The engine database could not be read\./);
  assert.match(html, /Last record attempt[\s\S]*?UNAVAILABLE[\s\S]*?The engine database could not be read\./);
  assert.doesNotMatch(html, /MAG7 \$\d/, "no NAV figure while there is no record");
  // The session by the calendar, the build's commit.
  assert.match(html, /US market session[\s\S]*?(Open until|Closed)/);
  assert.match(html, new RegExp(`Commit <code>${BUILT_VARS.APP_COMMIT.slice(0, 12)}</code>`));
  // Every gate, every scheduled job, each with a state.
  for (const gate of ["US market session", "Coinbase NAV feeds on Base", "Coinbase Tokenized Stocks API", "Coinbase oracle registry on Base", "Base pools within 1% of the NAV", "Something new to record"]) assert.match(html, new RegExp(`<b>${gate}</b>`), gate);
  assert.match(html, />NOT CHECKED</);
  for (const job of ["nav-record", "market-activity", "pool-results", "pools-snapshot", "nav-snapshot"]) assert.match(html, new RegExp(`<b>${job}</b>`), job);
  // Settlement: the RPC answered (the tests' stand-in), no relayer is configured.
  assert.match(html, new RegExp(`Block ${SEPOLIA_HEAD.toLocaleString("en-US")}, answered by sepolia\\.base\\.org, checked`));
  assert.match(html, /Chain 84532; public RPCs\./);
  assert.match(html, /No settlement relayer is configured/);
  // Pins: every Base Sepolia one filled with its address, each named; none on Base mainnet.
  assert.match(html, /Base Sepolia: 12 of 12 pinned/);
  if (!MAINNET) assert.match(html, /Base mainnet \(read-only price contracts\): 0 of 3 pinned/);
  else assert.match(html, /Base mainnet \(read-only price contracts\): 3 of 3 pinned/);
  for (const [pin, contract, address] of [["registry", "GrabitNavRegistry", PINS.registry], ["fund", "GrabitBasketFund \\(MAG7\\)", PINS.fund], ["putDesk", "GrabitPutDesk", PINS.putDesk], ["rangePool", "GrabitRangeLiquidityHook \\(Uniswap v4\\)", PINS.rangePool.hook]]) {
    assert.match(html, new RegExp(`<code>${pin}</code></td><td>${contract}</td><td>(?:<[^>]*>)*${address}`), pin);
  }
  if (!MAINNET?.indexFactory) assert.match(html, /<code>indexFactory<\/code><\/td><td>GrabitIndexFactory<\/td><td>Not deployed<\/td>/);
  else assert.match(html, new RegExp(`<code>indexFactory</code></td><td>GrabitIndexFactory</td><td>(?:<[^>]*>)*${MAINNET.indexFactory}`, "i"));
  assert.match(html, /one-click basket buy enabled/);
  assert.match(html, /href="\/api\/v1\/status"/);
  // Every address named is a pinned contract, and there is no URL of an RPC or a relayer anywhere.
  for (const [address] of html.matchAll(/0x[0-9a-f]{40}(?![0-9a-f])/gi)) assert.ok(PINNED.has(address.toLowerCase()), `${address} is pinned`);
  assert.doesNotMatch(html, /https?:\/\/[^"\s<]*(sepolia\.base\.org|mainnet\.base\.org|workers\.dev)/);
  // It is linked from the sidebar and the footer of every page.
  assert.match(visible(await (await render("/")).text()), /href="\/status"/);
});
