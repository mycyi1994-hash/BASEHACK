/**
 * Records what Coinbase's Tokenized Stocks API offers besides the full token list, to decide how the
 * publisher can ask it for less (lib/stocks/coinbase-api.ts). Public, keyless GET and HEAD requests
 * only. Writes fixtures/base-tokenized-stocks/api-load-probe.json and metadata-AAPLc.json.
 *
 * Run: node scripts/coinbase-api-probe.mjs
 */
import { writeFileSync } from "node:fs";

const API = "https://api.coinbase.com/v1/tokenized-stocks";
const TICKER = "AAPLc";
const TOKEN = "0xb200000000000000000000C2e324d24d7eEcd1fb";
const dir = new URL("../fixtures/base-tokenized-stocks/", import.meta.url);
const pause = () => new Promise(resolve => setTimeout(resolve, 400));
const headers = response => ({ etag: response.headers.get("etag"), lastModified: response.headers.get("last-modified"), cacheControl: response.headers.get("cache-control"), contentEncoding: response.headers.get("content-encoding") });

async function get(path, init = {}) {
  await pause();
  const response = await fetch(`${API}${path}`, { ...init, headers: { Accept: "application/json", ...(init.headers ?? {}) }, signal: AbortSignal.timeout(30_000) });
  const text = init.method === "HEAD" ? "" : await response.text();
  return { url: `${API}${path}`, status: response.status, bytes: text.length, ...headers(response), text };
}
const json = text => { try { return JSON.parse(text); } catch { return null; } };

const list = await get("?page_size=500");
const listBody = json(list.text);
const metadata = await get(`/metadata/${TICKER}`);
const metadataBody = json(metadata.text);
const metadataByUnderlying = await get("/metadata/AAPL");
const metadataByAddress = await get(`/metadata/${TOKEN}`);
const totalSupply = await get(`/total-supply/${TOKEN}`);
const navFeeds = await get("/nav-feeds");
const head = await get("?page_size=500", { method: "HEAD" });
const conditional = [];
for (const [header, value] of [["If-None-Match", '"any"'], ["If-Modified-Since", new Date().toUTCString()]]) {
  const attempt = await get("?page_size=500", { headers: { [header]: value } });
  conditional.push({ header, status: attempt.status, bytes: attempt.bytes });
}
const filters = [];
for (const query of [`symbol=${TICKER}`, `ticker=${TICKER}`, `tickers=${TICKER},MSFTc`, `contract_address=${TOKEN}`, "fields=contract_address,symbol,multiplier,decimals", "has_nav_feed=true"]) {
  const attempt = await get(`?${query}`);
  filters.push({ query, status: attempt.status, bytes: attempt.bytes, tokens: json(attempt.text)?.tokens?.length ?? null });
}
const strip = (read) => Object.fromEntries(Object.entries(read).filter(([key]) => key !== "text"));

writeFileSync(new URL(`metadata-${TICKER}.json`, dir), `${JSON.stringify(metadataBody, null, 1)}\n`);
writeFileSync(new URL("api-load-probe.json", dir), `${JSON.stringify({
  recordedAt: new Date().toISOString(),
  note: "Public, keyless requests. Sizes are the decoded JSON bodies; the list travels gzipped (contentEncoding) when the client accepts it.",
  list: { ...strip(list), tokens: listBody?.tokens?.length ?? null, nextPageToken: listBody?.next_page_token ?? null, fields: Object.keys(listBody?.tokens?.find(token => token.symbol === TICKER) ?? {}), tokensWithPausedFeatures: listBody?.tokens?.filter(token => "paused_features" in token).length ?? null },
  navFeeds: { ...strip(navFeeds), mappings: json(navFeeds.text)?.nav_feeds?.length ?? null },
  metadata: { ...strip(metadata), fields: Object.keys(metadataBody ?? {}) },
  metadataByUnderlying: { ...strip(metadataByUnderlying), body: metadataByUnderlying.text },
  metadataByAddress: { ...strip(metadataByAddress), body: metadataByAddress.text },
  totalSupply: { ...strip(totalSupply), body: totalSupply.text },
  head: strip(head),
  conditional,
  filters,
}, null, 1)}\n`);
console.log(`list ${list.bytes} bytes (${listBody?.tokens?.length} tokens), nav-feeds ${navFeeds.bytes}, metadata/${TICKER} ${metadata.bytes}, total-supply ${totalSupply.text}`);
console.log(`conditional: ${conditional.map(attempt => `${attempt.header} → ${attempt.status}`).join(", ")}; HEAD → ${head.status}; filters → ${filters.map(attempt => attempt.tokens).join(", ")} tokens`);
