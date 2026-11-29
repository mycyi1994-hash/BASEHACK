/**
 * Records when the Coinbase NAV feeds on Base mainnet actually updated, round by round, so the
 * session calendar (lib/stocks/market-session.ts, contracts/GrabitSessionGuard.sol) rests on what the
 * feeds did and not only on NYSE's published hours. Read-only: `latestRoundData()` at one pinned
 * block, then `getRoundData(roundId − k)` walking back to the first round before FROM, for each of
 * the seven MAG7 feeds. Nothing is signed or sent.
 *
 * Writes fixtures/base-tokenized-stocks/feed-rounds-history.json: every round (id, answer,
 * updatedAt, the New York date and clock time), and for each New York date the number of updates of
 * each feed with the first and the last. Friday 27 Nov 2026 was an NYSE early close (13:00, late
 * sessions 17:00) and Thursday 26 Nov a full-day holiday; the days before are ordinary sessions.
 *
 * Run: node --experimental-loader ./tests/cloudflare-loader.mjs scripts/feed-rounds-record.mjs [fromISO]
 */
import { writeFileSync } from "node:fs";
import { COINBASE_STOCKS } from "../lib/stocks/constituents.ts";
import { newYorkTime } from "../lib/stocks/market-session.ts";

const RPC = "https://mainnet.base.org";
const FROM = Math.floor(Date.parse(process.argv[2] ?? "2026-11-16T05:00:00Z") / 1000);
const LATEST_ROUND_DATA = "0xfeaf968c";
const GET_ROUND_DATA = "0x9a6fc8f5";
const BATCH = 10;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** One JSON-RPC batch; the public RPC allows 25 calls a second and answers -32007 past it. */
async function batch(calls) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const response = await fetch(RPC, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(calls.map((call, id) => ({ jsonrpc: "2.0", id, ...call }))) });
    const body = await response.json();
    if (Array.isArray(body) && !body.some(entry => entry.error?.code === -32007)) return calls.map((_, id) => body.find(entry => entry.id === id));
    await sleep(1_300 * (attempt + 1));
  }
  throw new Error("The Base RPC kept refusing the batch (rate limit).");
}

const words = data => data.slice(2).match(/.{64}/g).map(word => BigInt(`0x${word}`));
const clock = minute => `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;

const [head] = await batch([{ method: "eth_getBlockByNumber", params: ["latest", false] }]);
const tag = head.result.number;
const pinned = { blockNumber: Number(BigInt(tag)), blockTime: new Date(Number(BigInt(head.result.timestamp)) * 1000).toISOString() };
console.log(`pinned block ${pinned.blockNumber} (${pinned.blockTime}); walking back to ${new Date(FROM * 1000).toISOString()}`);

const feeds = [];
for (const stock of COINBASE_STOCKS) {
  const [latest] = await batch([{ method: "eth_call", params: [{ to: stock.feed, data: LATEST_ROUND_DATA }, tag] }]);
  const [latestRoundId] = words(latest.result);
  const rounds = [];
  let stopped = null;
  for (let next = latestRoundId; stopped === null;) {
    const ids = Array.from({ length: BATCH }, (_, index) => next - BigInt(index)).filter(id => (id & 0xffffffffffffffffn) > 0n);
    if (!ids.length) { stopped = "the phase's first round"; break; }
    const answers = await batch(ids.map(id => ({ method: "eth_call", params: [{ to: stock.feed, data: `${GET_ROUND_DATA}${id.toString(16).padStart(64, "0")}` }, tag] })));
    for (const [index, answer] of answers.entries()) {
      if (answer.error || !answer.result || answer.result.length < 2 + 5 * 64) { stopped = `round ${ids[index]} is not readable (${answer.error?.message ?? "empty"})`; break; }
      const [roundId, value, , updatedAt, answeredInRound] = words(answer.result);
      if (updatedAt === 0n) { stopped = `round ${ids[index]} has no update time`; break; }
      const local = newYorkTime(new Date(Number(updatedAt) * 1000));
      rounds.push({ roundId: roundId.toString(), aggregatorRound: Number(roundId & 0xffffffffffffffffn), answer: value.toString(), updatedAt: new Date(Number(updatedAt) * 1000).toISOString(), answeredInRound: answeredInRound.toString(), newYorkDate: local.date, newYorkTime: clock(local.minute) });
      // Keep the first round before FROM too: it is the value the feed held when the window began.
      if (Number(updatedAt) < FROM) { stopped = "the window's start"; break; }
    }
    next -= BigInt(BATCH);
    await sleep(450);
  }
  rounds.reverse();
  console.log(`${stock.symbol.padEnd(7)} ${rounds.length} rounds from ${rounds[0]?.updatedAt} to ${rounds.at(-1)?.updatedAt} (stopped at ${stopped})`);
  feeds.push({ symbol: stock.symbol, feed: stock.feed, latestRoundId: latestRoundId.toString(), stoppedAt: stopped, rounds });
}

// Per New York date: each feed's number of updates with the first and last clock time.
const dates = [...new Set(feeds.flatMap(feed => feed.rounds.map(round => round.newYorkDate)))].sort();
const byDate = dates.map(date => {
  const perFeed = Object.fromEntries(feeds.map(feed => {
    const day = feed.rounds.filter(round => round.newYorkDate === date);
    return [feed.symbol, day.length ? { updates: day.length, first: day[0].newYorkTime, last: day.at(-1).newYorkTime } : { updates: 0 }];
  }));
  const all = feeds.flatMap(feed => feed.rounds.filter(round => round.newYorkDate === date).map(round => round.newYorkTime)).sort();
  return { newYorkDate: date, weekday: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][new Date(`${date}T12:00:00Z`).getUTCDay()], updates: all.length, firstUpdate: all[0], lastUpdate: all.at(-1), feeds: perFeed };
});
for (const day of byDate) console.log(`${day.newYorkDate} ${day.weekday} ${String(day.updates).padStart(4)} updates, ${day.firstUpdate}–${day.lastUpdate} New York`);

const out = new URL("../fixtures/base-tokenized-stocks/feed-rounds-history.json", import.meta.url);
writeFileSync(out, `${JSON.stringify({ rpc: RPC, method: "latestRoundData() at the pinned block, then getRoundData(roundId - k) back to the first round before `from`", pinned, from: new Date(FROM * 1000).toISOString(), timeZone: "America/New_York", byDate, feeds }, null, 1)}\n`);
console.log(`wrote ${out.pathname}`);
