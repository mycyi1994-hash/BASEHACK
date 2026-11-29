import assert from "node:assert/strict";
import test from "node:test";
import { applyBuiltVars, withVar } from "./built-vars.mjs";
import { SEPOLIA_HEAD } from "./fixtures/sepolia-head.mjs";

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

test("Markets renders the actual product path without fabricated values or the verification exercise", async () => {
  const response = await render();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);
  const html = visible(await response.text());
  assert.match(html, /Magnificent 7 Basket/);
  assert.match(html, />Invest </);
  assert.match(html, /You are on Base Sepolia\. Balances are demo funds with no real value\./);
  assert.match(html, /Connect wallet/);
  assert.match(html, /<abbr title="Net asset value: what the tokenized stocks behind one share are worth">NAV<\/abbr> per share/);
  assert.match(html, /Priced from Coinbase’s Chainlink NAV feeds on Base/);
  assert.doesNotMatch(html, /Try to break it|Recent investor activity|Built on Base|What you can do/, "no pitch or developer material on the customer page");
  assert.match(html, /href="\/products\/mag7#investment"/);
  assert.doesNotMatch(html, /Try verification|Try changing one price|<img\b[^>]*clearform-stack/);
  assert.doesNotMatch(html, /\$12,454|Example account/);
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
  const expected = [["/", "Markets"], ["/pools", "Pools"], ["/borrow", "Borrow"], ["/portfolio", "Portfolio"], ["/products/mag7/transparency", "Transparency"]];
  for (const [path, current, heading] of [
    ["/", "/", "Magnificent 7 Basket"],
    ["/pools", "/pools", "Provide liquidity to MAG7"],
    ["/borrow", "/borrow", "MAG7 lending market"],
    ["/products/mag7", "/", "Fund overview"],
    ["/products/mag7/transparency", "/products/mag7/transparency", "Transparency"],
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

test("product pages offer investing from a wallet on Base Sepolia next to the verification", async () => {
  for (const path of ["/", "/products/mag7", "/products/mag7/transparency"]) {
    const page = visible(await (await render(path)).text());
    // The one-click basket buy (Base mainnet, real stocks with USDC) is its own section; the rest of the page is the demo.
    const html = page.replace(/<section class="[^"]*grb-one-click[\s\S]*?<\/section>/, "");
    assert.doesNotMatch(html, /Subscriptions not open|Investment access|Know what you own|before investing|USDC/, path);
    assert.match(html, /href="\/products\/mag7\/transparency"/, path);
    assert.match(html, /Base Sepolia/, path);
  }
  // Nothing is deployed on Base Sepolia yet: the order panel and the Borrow page say so, with no figures.
  const product = visible(await (await render("/products/mag7")).text());
  assert.match(product, /<h2 id="invest-title">Invest<\/h2>/);
  assert.match(product, /The MAG7 fund: Not deployed on Base Sepolia yet\./);
  assert.match(product, /href="\/borrow"/, "the MAG7 page's Borrow tab opens the Borrow page");
  assert.doesNotMatch(product, /MAG7 lending market/, "the lending market has its own page");
  const borrow = visible(await (await render("/borrow")).text());
  assert.match(borrow, /<h1[^>]*>Borrow<\/h1>/);
  assert.match(borrow, /The MAG7 lending market: Not deployed on Base Sepolia yet\./);
  assert.doesNotMatch(borrow, /Borrow up to|Your position|id="borrow"/, "no lending panel without the market");
  assert.match(product, /href="\/pools"/, "the MAG7 page links to its liquidity pools");
  assert.match(product, /You are on Base Sepolia/);
  assert.match(product, /No real stocks or money/);
  assert.doesNotMatch(product, /Demo balance|demo balance|Use demo balance/, "no balance held for a visitor off chain");
  assert.match(product, /<dt>Share token<\/dt><dd>Not deployed on Base Sepolia yet<\/dd>/, "the share token in the fund facts");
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
    assert.match(oneClick, /<b>Not an offer and not advice\.<\/b> Grabit never holds your funds and issues nothing: you buy Coinbase tokenized stocks on Aerodrome’s pools from your own wallet/, path);
    assert.match(oneClick, /Grabit takes no fee, gives no investment advice and promises no return\./, path);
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
    assert.match(risks, /No real money moves, and Grabit does not hold the underlying tokenized stocks/);
    assert.doesNotMatch(risks, /Buying the stocks directly uses real funds/);
  });
  // Any value but the exact string "true" is off, and so is no value at all.
  for (const value of ["TRUE", "1", ""]) await withVar("ONE_CLICK_BUY_ENABLED", value, async () => assert.match(oneClickSection(visible(await (await render("/products/mag7")).text())), /One-click buying is not enabled\./, JSON.stringify(value)));
});

test("Pools says the pools are not deployed on Base Sepolia yet, and shows no figures", async () => {
  const response = await render("/pools");
  assert.equal(response.status, 200);
  const html = visible(await response.text());
  assert.match(html, /<h1>Pools<\/h1>/);
  assert.match(html, /Provide liquidity to MAG7 with demo dollars; providers receive a share of the fee on every trade\./);
  assert.match(html, /The MAG7\/dUSD pools: Not deployed on Base Sepolia yet\./);
  assert.match(html, /You are on Base Sepolia\. Balances are demo funds with no real value\./);
  assert.doesNotMatch(html, /\$\d|Example account|\$12,454|Try to break it|npm run|viem|parseAbi|addLiquidity\(|coming soon/i, "no figure or promise without the pools");
  assert.match(html, /<title>Pools · Grabit<\/title>/);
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
  // No registry is pinned yet: the check says there is no record, not that a source failed.
  assert.match(html, /No NAV record to check yet/);
  assert.match(html, /The MAG7 NAV registry: Not deployed on Base Sepolia yet\./);
  assert.match(html, /No record yet/);
  assert.doesNotMatch(html, /A price source could not be reached/);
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
  for (const path of ["/", "/start", "/pools", "/borrow", "/options", "/options/puts", "/products/mag7", "/products/mag7/transparency", "/portfolio", "/developers", "/issuers", "/methodology", "/limitations", "/status"]) {
    const html = visible(await (await render(path)).text());
    assert.doesNotMatch(html, /\bKRW\b|₩|paper portfolio|paper strateg|Strategy Lab|GRBCORE|share ledger|earlier work/i, path);
    if (!["/developers", "/issuers", "/status"].includes(path)) {
      assert.doesNotMatch(html, /SHA-256|canonical JSON|npm run|Public RPC|product key|database budget|arbitrage keeper|unitsWad|priceMicros|Try to break it|Who controls the contracts/i, path);
    }
  }
});

test("public pages and llms.txt name no earlier network, wallet or token family", async () => {
  const earlier = /okx|onchainos|x[ -]?layer|\bokb\b|giwa|xstock|dojang/i;
  for (const path of ["/", "/start", "/pools", "/borrow", "/options", "/options/puts", "/calls", "/indexes", "/products/mag7", "/products/mag7/transparency", "/portfolio", "/developers", "/issuers", "/methodology", "/limitations", "/status", "/embed/mag7", "/proof"]) {
    assert.doesNotMatch(visible(await (await render(path)).text()), earlier, path);
  }
  const { readFile } = await import("node:fs/promises");
  assert.doesNotMatch(await readFile(new URL("../public/llms.txt", import.meta.url), "utf8"), earlier, "llms.txt");
});

test("public pages and llms.txt carry no earlier project or fund name", async () => {
  // The project and the fund were renamed to Grabit and MAG7. The old names are spelled with a
  // character class here so that a repository-wide search for them finds nothing.
  const earlier = /gan[y]mede|us[ ]tech[ ]basket|us-tech[-]x|\bU[S]TX\b|\bg[m]d-|\bG[M]D\b/i;
  for (const path of ["/", "/start", "/pools", "/borrow", "/options", "/options/puts", "/calls", "/indexes", "/products/mag7", "/products/mag7/transparency", "/portfolio", "/developers", "/issuers", "/methodology", "/limitations", "/status", "/embed/mag7", "/proof"]) {
    const html = await (await render(path)).text();
    assert.doesNotMatch(html, earlier, path);
    if (path !== "/proof" && path !== "/calls") assert.match(visible(html), /Grabit|MAG7/, path); // /proof and /calls redirect
  }
  const { readFile } = await import("node:fs/promises");
  assert.doesNotMatch(await readFile(new URL("../public/llms.txt", import.meta.url), "utf8"), earlier, "llms.txt");
});

test("Portfolio reads real tokenized stocks read-only and offers the basket calculator", async () => {
  const html = visible(await (await render("/portfolio")).text());
  assert.match(html, /Connect wallet/);
  assert.match(html, /Or view any public address/);
  assert.match(html, /does not request a payment or signature/);
  assert.match(html, /<h2>Your wallet<\/h2>/);
  assert.doesNotMatch(html, /Size a MAG7-weighted basket/);
  assert.doesNotMatch(html, /GRBCORE|testnet share records|Invest in MAG7/);
});

test("the product page shows fund figures and Markets shows the price source and Base Sepolia", async () => {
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
  assert.match(markets, /Coinbase Chainlink NAV feeds on Base/);
  // The cross-check sits on Markets; the MAG7 page links to Transparency instead of repeating it.
  assert.doesNotMatch(product, /grb-price-confidence/);
  for (const html of [markets]) {
    assert.match(html, /grb-price-confidence is-compact/);
    assert.match(html, /Two price sources/);
    assert.doesNotMatch(html, /Price checks complete/, "price comparison starts unchecked");
  }
  // Markets shows the latest activity in brief and links to the full list on the MAG7 page.
  assert.match(markets, /<section class="grb-market-pulse" aria-labelledby="pulse-title">/);
  assert.match(markets, /href="\/products\/mag7#activity"/);
  assert.match(markets, /href="\/issuers"/);
  assert.match(markets, /href="\/developers"/);
});

test("issuer, developer and embed pages render for partners", async () => {
  const issuers = visible(await (await render("/issuers")).text());
  assert.match(issuers, /Give your basket a clear price/);
  assert.match(issuers, /Contact us/);
  assert.match(issuers, /Start on Testnet/);
  assert.match(issuers, /No paid issuer service or real-money fund is currently offered/);
  assert.doesNotMatch(issuers, /Roadmap|The road to mainnet|How Grabit earns|database writes|configuration file|SHA-256/);
  const developers = visible(await (await render("/developers")).text());
  assert.match(developers, /\/api\/v1\/mag7/);
  assert.match(developers, /latestNav/);
  assert.match(developers, /href="\/api\/v1\/openapi.json"/);
  assert.match(developers, /href="\/llms.txt"/);
  assert.match(developers, /\/embed\/mag7/);
  assert.match(developers, /verify:evidence/);
  assert.match(developers, /Invest from a wallet or a contract/);
  // No contract is deployed on Base Sepolia yet: the samples and links say so instead of naming an address.
  assert.match(developers, /const fund = &quot;&lt;not deployed on base sepolia yet&gt;&quot;;/);
  assert.match(developers, /MAG7 token on Basescan: Not deployed on Base Sepolia yet/);
  assert.match(developers, /AggregatorV3Interface\(address\(0\) \/\* not deployed on base sepolia yet \*\/\)/);
  // The one address named is Coinbase's own AAPLc NAV feed on Base mainnet, in the Base panel's sample.
  assert.doesNotMatch(developers.replace(/0x787f13dea48db0897cbcdd985de77809d837f988/gi, ""), /0x[0-9a-f]{40}(?![0-9a-f])/i, "no contract address is named before it is deployed");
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
  assert.match(developers, /Its ten tools read and never sign/);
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
  // The second, configuration-file basket and its badge are gone with MAG3.
  assert.doesNotMatch(developers, /Publish your own basket|basket:publish|\/embed\/basket/);
  assert.equal((await render("/embed/basket?config=/baskets/mag3/basket.json")).status, 404);
});

test("Markets shows MAG7 alone, and the other funds' pages are gone", async () => {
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

test("Options: the Calls tab says the call desk is not deployed and still explains the pricing, with no figures of its own", async () => {
  const response = await render("/options");
  assert.equal(response.status, 200);
  const html = visible(await response.text());
  assert.match(html, /<h1[^>]*>Options<\/h1>/);
  assert.match(html, /The MAG7 covered call desk: Not deployed on Base Sepolia yet\./);
  assert.match(html, /How a week’s call is priced/);
  assert.match(html, /How the desk works/);
  assert.match(html, /first MAG7 NAV record at or after expiry/);
  assert.doesNotMatch(html, /Your covered calls|Settled epochs|Ready to claim/, "no desk panel without the desk");
  // Both tabs are links, the Calls tab marked as the page shown.
  assert.match(html, /<nav class="grb-options-tabs" aria-label="Options desk"><a[^>]*href="\/options" aria-current="page"[^>]*>Covered calls<\/a><a[^>]*href="\/options\/puts"[^>]*>Cash-secured puts<\/a><\/nav>/);
  // The sidebar lists Options under Invest, after Borrow, and marks it as the page shown.
  assert.match(html, /href="\/borrow"[^>]*>[\s\S]*?Borrow[\s\S]*?href="\/options" aria-current="page"[^>]*>[\s\S]*?Options/);
});

test("Options: the Puts tab says the put desk is not deployed and still explains a put's price and collateral, with no figures of its own", async () => {
  const response = await render("/options/puts");
  assert.equal(response.status, 200);
  const html = visible(await response.text());
  assert.match(html, /<h1[^>]*>Options<\/h1>/);
  assert.match(html, /The MAG7 cash-secured put desk: Not deployed on Base Sepolia yet\./);
  assert.match(html, /How a week’s put is priced/);
  assert.match(html, /How the put desk works/);
  assert.match(html, /puts on as many MAG7 shares as the collateral pays for at the strike, never more/);
  assert.match(html, /first MAG7 NAV record at or after expiry/);
  assert.doesNotMatch(html, /Your puts|Settled put epochs|Ready to claim|coming soon/i, "no desk panel without the desk");
  assert.match(html, /href="\/options\/puts" aria-current="page"[^>]*>Cash-secured puts/);
  // The sidebar still marks Options as the page shown.
  assert.match(html, /href="\/options" aria-current="page"[^>]*>[\s\S]*?Options/);
});

test("Indexes previews in the browser, and says the factory is not deployed on Base instead of offering a transaction", async () => {
  const html = visible(await (await render("/indexes")).text());
  assert.match(html, /<h1>Indexes<\/h1>/);
  assert.match(html, /Build your own index of Coinbase tokenized stocks/);
  assert.match(html, /Index factory not deployed on Base yet/);
  assert.doesNotMatch(html, /Create on Base|coming soon/i);
  for (const symbol of ["NVDAc", "ANTc", "SPCXc"]) assert.match(html, new RegExp(symbol));
  assert.doesNotMatch(html, /COINc/);
  const detail = visible(await (await render(`/indexes/0x${"1".repeat(40)}`)).text());
  assert.match(detail, /Index factory not deployed on Base yet, so no index exists to read/);
});


test("the quick start walks the loop in order and says honestly what is not deployed yet", async () => {
  const response = await render("/start");
  assert.equal(response.status, 200);
  const html = visible(await response.text());
  assert.match(html, /<title>Try it in 3 minutes · Grabit<\/title>/);
  assert.match(html, /<h1>Try Grabit in 3 minutes<\/h1>/);
  const steps = [...html.matchAll(/<h2 id="start-step-(\d)"><span class="grb-sr-only">Step \d: <\/span>([^<]*)<\/h2>/g)].map(([, n, title]) => [Number(n), title]);
  assert.deepEqual(steps.map(([n]) => n), [1, 2, 3, 4, 5, 6]);
  assert.match(steps[1][1], /Connect a wallet on Base Sepolia/);
  assert.match(html, /Apple, Microsoft, NVIDIA, Amazon, Meta, Tesla and Alphabet/);
  // Nothing is deployed: each step that needs a contract says so instead of a figure or a tick.
  assert.match(html, /The MAG7 NAV record: Not deployed on Base Sepolia yet\./);
  assert.match(html, /The MAG7 fund: Not deployed on Base Sepolia yet\./);
  assert.match(html, /The NAV registry: Not deployed on Base Sepolia yet, so there is no record to verify yet\./);
  assert.match(html, /The options desk: Not deployed on Base Sepolia yet\. The page still prices a call and a put from a NAV you type\./);
  assert.match(html, /factory: not deployed on Base yet/);
  assert.match(html, /Usage since launch/);
  assert.match(html, /UNAVAILABLE/);
  assert.doesNotMatch(html, /grb-start-step is-done/, "no step is done before anything is read");
  assert.doesNotMatch(html, /\$\d|coming soon/i, "no figure without the contracts, and no promise");
  for (const href of ["/products/mag7#investment", "/portfolio", "/products/mag7/transparency", "/indexes", "/options", "/pools"]) assert.match(html, new RegExp(`href="${href}"`), href);
});

test("Markets and the sidebar lead to the quick start, and the phone menu lists every page", async () => {
  const html = visible(await (await render("/")).text());
  assert.match(html, /href="\/start"[^>]*>[\s\S]*?Try it in 3 minutes/);
  assert.match(html, /Apple, Microsoft, NVIDIA, Amazon, Meta, Tesla and Alphabet\./, "the seven constituents, no others");
  assert.doesNotMatch(html, /Oracle|Palantir/);
  const menu = html.match(/<nav id="grb-mobile-menu-panel"[^>]*>([\s\S]*?)<\/nav>/)?.[1];
  assert.ok(menu, "the phone menu is rendered");
  for (const href of ["/start", "/", "/pools", "/borrow", "/options", "/portfolio", "/products/mag7/transparency", "/methodology", "/limitations", "/status", "/indexes", "/developers", "/issuers"]) assert.match(menu, new RegExp(`href="${href}"`), href);
  assert.match(html, /aria-controls="grb-mobile-menu-panel"/);
});

test("Integrations lists the Base primitives with their state and how to read each", async () => {
  const html = visible(await (await render("/developers")).text());
  assert.match(html, /What’s new on Base/);
  for (const name of ["Coinbase NAV feeds", "GrabitFeedNav", "GrabitSessionGuard", "GrabitIndexFactory", "Weekend-aware v4 pools", "Covered call desk", "Cash-secured put desk"]) assert.match(html, new RegExp(`<h3 id="base-[a-z-]+">${name}</h3>`), name);
  assert.match(html, /latestRoundData\(\) returns/);
  assert.match(html, /MarketClosed\(SessionState state, uint256 nextOpen\)/);
  assert.match(html, /GrabitCallDesk: Not deployed on Base Sepolia yet\./);
  assert.match(html, /GrabitPutDesk: Not deployed on Base Sepolia yet\./);
  assert.match(html, /address\(0\) \/\* GrabitIndexFactory: not deployed on base yet \*\//, "no address stands in for an undeployed contract");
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
  assert.equal(body.miniapp.name, "Grabit");
  assert.equal(manifest.headers.get("X-Frame-Options"), "DENY");
});

test("Status says what is alive now, and with nothing deployed and no database it says exactly that", async () => {
  const response = await render("/status");
  assert.equal(response.status, 200);
  const html = visible(await response.text());
  assert.match(html, /<h1>Status<\/h1>/);
  assert.match(html, /Whether Grabit is alive right now/);
  assert.match(html, /As of \d{1,2} \w{3} 20\d\d, \d\d:\d\d UTC\. Read again every 30 seconds\./);
  // The last record and the last attempt: unavailable, each with its reason, and no figure.
  assert.match(html, /Last NAV record[\s\S]*?UNAVAILABLE[\s\S]*?Not deployed on Base Sepolia yet: there is no registry to hold a record\./);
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
  // Pins: none filled, each named.
  assert.match(html, /Base Sepolia: 0 of 12 pinned/);
  assert.match(html, /Base mainnet \(read-only price contracts\): 0 of 2 pinned/);
  assert.match(html, /<code>registry<\/code><\/td><td>GrabitNavRegistry<\/td><td>Not deployed<\/td>/);
  assert.match(html, /one-click basket buy enabled/);
  assert.match(html, /href="\/api\/v1\/status"/);
  // No address is named before anything is deployed, and no URL of an RPC or a relayer anywhere.
  assert.doesNotMatch(html, /0x[0-9a-f]{40}(?![0-9a-f])/i);
  assert.doesNotMatch(html, /https?:\/\/[^"\s<]*(sepolia\.base\.org|mainnet\.base\.org|workers\.dev)/);
  // It is linked from the sidebar and the footer of every page.
  assert.match(visible(await (await render("/")).text()), /href="\/status"/);
});
