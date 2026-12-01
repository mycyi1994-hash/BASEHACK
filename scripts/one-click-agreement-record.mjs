/**
 * Records one two-network read of the one-click quote, for tests/one-click-agreement.test.mjs:
 *
 *   node --disable-warning=ExperimentalWarning --experimental-loader ./tests/cloudflare-loader.mjs scripts/one-click-agreement-record.mjs
 *
 * It runs the server's own reader (readBasketQuote) for a $25 MAG7 order through the agreement fetch
 * (lib/rpc/agreement.ts) with bloXroute's public Base endpoint as the first side and a Pocket gateway
 * as the second, and writes every JSON-RPC request with both networks' answers to
 * fixtures/base-tokenized-stocks/one-click-agreement.json. Reads only; no key; nothing is sent.
 */
import { writeFileSync } from "node:fs";
import { agreeingFetch } from "../lib/rpc/agreement.ts";
import { RPC_HOST_HEADER } from "../lib/rpc/failover.ts";
import { PUBLIC_RPC_FALLBACKS, RPC_FALLBACK_NETWORKS } from "../lib/rpc/server.ts";
import { BASE_MAINNET } from "../lib/stocks/constituents.ts";
import { readBasketQuote } from "../lib/oneclick/quote.ts";
import { basketLegs, legJson } from "../lib/oneclick/route.ts";

const [FIRST, SECOND] = [PUBLIC_RPC_FALLBACKS[BASE_MAINNET.chainId][0], PUBLIC_RPC_FALLBACKS[BASE_MAINNET.chainId][1]];
const exchanges = [];
const side = url => {
  const host = new URL(url).host;
  return {
    network: RPC_FALLBACK_NETWORKS[host],
    fetch: async (_input, init) => {
      const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: init.body, signal: AbortSignal.timeout(15_000) });
      const text = await response.text();
      exchanges.push({ host, status: response.status, request: JSON.parse(init.body), response: JSON.parse(text) });
      return new Response(text, { status: response.status, headers: { "Content-Type": "application/json", [RPC_HOST_HEADER]: host } });
    },
  };
};
const legs = basketLegs({ kind: "mag7" });
if ("problem" in legs) throw new Error(legs.problem);
const now = Date.now();
const agreement = agreeingFetch(side(FIRST), side(SECOND));
const quote = await readBasketQuote({ legs: legs.legs, totalMicros: 25_000_000n, slippageBps: 50, fetcher: agreement.fetch, now, listingBlockers: [] });
const record = {
  recordedAt: new Date(now).toISOString(),
  what: "Every JSON-RPC request of one one-click server quote ($25 of MAG7, 0.5% slippage) with the answers of two public Base endpoints on different networks, which agreed on every compared read.",
  sides: [{ host: new URL(FIRST).host, network: RPC_FALLBACK_NETWORKS[new URL(FIRST).host] }, { host: new URL(SECOND).host, network: RPC_FALLBACK_NETWORKS[new URL(SECOND).host] }],
  nowMs: now, totalMicros: "25000000", slippageBps: 50,
  quote: { blockNumber: quote.blockNumber, blockTime: quote.blockTime, sessionOpen: quote.session.open, routerChecked: quote.routerChecked, blockers: quote.blockers, legs: quote.legs.map(legJson) },
  agreedBlocks: Object.fromEntries(agreement.blocks), compared: agreement.compared(),
  exchanges,
};
writeFileSync(new URL("../fixtures/base-tokenized-stocks/one-click-agreement.json", import.meta.url), `${JSON.stringify(record, null, 1)}\n`);
console.log(`block ${quote.blockNumber} (${quote.blockTime}); ${agreement.compared()} reads agreed between ${record.sides.map(entry => entry.network).join(" and ")}; blockers: ${quote.blockers.length ? quote.blockers.join("; ") : "none"}; ${exchanges.length} exchanges recorded`);
