/**
 * Readiness check for the GMD US TECH x basket on Base mainnet. Reads only, no key:
 *
 *   npm run xstocks:check              # verify + listing + prices + pools + session
 *   npm run xstocks:check -- verify    # each pinned c-token's code, symbol and 8 decimals
 *   npm run xstocks:check -- listing   # the Coinbase Tokenized Stocks API gate (pauses, multipliers, feed mapping)
 *   npm run xstocks:check -- prices    # the NAV feeds, read exactly as the engine reads them
 *   npm run xstocks:check -- pools     # the Base pools and their gap to the feeds
 *   npm run xstocks:check -- session   # whether the US equity session is open now
 */
import { formatMicros, XSTOCKS_CHAIN, XSTOCKS_CONSTITUENTS } from "../lib/xstocks/basket.ts";
import { coinbaseListingGate } from "../lib/xstocks/coinbase-api.ts";
import { FEED_MAX_AGE_MS, readChainlinkPrices } from "../lib/xstocks/chainlink-prices.ts";
import { readTokenFacts } from "../lib/xstocks/mainnet.ts";
import { formatDifference, readPoolPrices } from "../lib/xstocks/pool-prices.ts";
import { closedSessionText, marketSession } from "../lib/xstocks/market-session.ts";

const command = process.argv[2] ?? "all";

async function verify() {
  console.log(`\n── verify: pinned c-tokens on ${XSTOCKS_CHAIN.name} (${XSTOCKS_CHAIN.rpcUrl}) ──`);
  for (const fact of await readTokenFacts()) {
    console.log(`  ${fact.matches ? "ok      " : "MISMATCH"} ${fact.symbol.padEnd(7)} ${fact.address} symbol=${fact.chainSymbol} decimals=${fact.decimals} code=${fact.hasCode ? "yes" : "none"}`);
  }
}

async function listing() {
  console.log("\n── listing: Coinbase Tokenized Stocks API gate ──");
  const gate = await coinbaseListingGate();
  for (const blocker of gate.blockers) console.log(`  BLOCK ${blocker}`);
  for (const warning of gate.warnings) console.log(`  WARN  ${warning}`);
  if (!gate.blockers.length) console.log(`  ok    all ${XSTOCKS_CONSTITUENTS.length} constituents listed, unpaused, with their pinned multipliers and feeds`);
}

async function prices() {
  console.log("\n── prices: Coinbase Chainlink NAV feeds (as the engine reads them) ──");
  const read = await readChainlinkPrices();
  for (const price of read.prices) {
    const ageMs = Date.parse(read.blockTime) - Date.parse(price.updatedAt);
    console.log(`  ${ageMs > FEED_MAX_AGE_MS ? "STALE " : "ok    "} ${price.symbol.padEnd(7)} $${formatMicros(BigInt(price.priceMicros), 4).padStart(12)}  updated ${price.updatedAt} (${(ageMs / 3_600_000).toFixed(1)} h before block ${read.blockNumber})`);
  }
}

async function pools() {
  console.log("\n── pools: Base c-token/USDC pools against the feeds ──");
  const [feeds, read] = await Promise.all([readChainlinkPrices(), readPoolPrices()]);
  for (const pool of read.prices) {
    const feed = feeds.prices.find((price) => price.symbol === pool.symbol);
    const gap = feed ? Number(((BigInt(pool.priceMicros) - BigInt(feed.priceMicros)) * 1_000_000n) / BigInt(feed.priceMicros)) / 100 : null;
    console.log(`  ${pool.symbol.padEnd(7)} pool $${formatMicros(BigInt(pool.priceMicros), 4).padStart(12)}  ${gap === null ? "" : `${formatDifference(gap)} from the feed`}  ${pool.pool}`);
  }
}

async function session() {
  const now = marketSession(Date.now());
  console.log(`\n── session ──\n  ${now.open ? `open until ${now.closesAt}` : closedSessionText(now)}`);
}

const steps = { verify, listing, prices, pools, session };
for (const step of command === "all" ? Object.values(steps) : [steps[command]]) {
  if (!step) {
    console.error(`unknown command "${command}" — use verify | listing | prices | pools | session`);
    process.exit(1);
  }
  await step();
}
