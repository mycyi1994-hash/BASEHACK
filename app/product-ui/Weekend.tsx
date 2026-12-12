"use client";

import Link from "next/link";
import { useState, type KeyboardEvent, type ReactNode } from "react";
import { formatUsdMicros } from "@/lib/nav-display";
import { shortTime } from "@/lib/product-market";
import { primitive, primitiveStatus, sourceUrl, type PrimitiveId } from "@/lib/primitives";
import { DEFAULT_SETTLEMENT_CHAIN } from "@/lib/chains";
import { formatDifference, POOL_TOLERANCE } from "@/lib/stocks/pool-prices";
import { primitivesNow } from "@/lib/story/market-now";
import { newYorkStamp, utcClock, utcStamp } from "@/lib/story/time";
import {
  ALL_FEEDS_STALE_AT, FEEDS_FIRST_UPDATE, FEEDS_LAST_UPDATE, FORK_STALE_CHECK, FRIDAY_CLOSE, FRIDAY_ROUNDS, MONDAY_BASKET, MONDAY_BLOCKS, MONDAY_FEEDS_NEWEST_UPDATE, MONDAY_FEEDS_OLDEST_UPDATE,
  MONDAY_FIRST_RECORD, MONDAY_OPEN, MONDAY_READ_AT, MONDAY_REGISTRY, MONDAY_SEED_RECORD, SATURDAY_FEEDS_READ_AT, SATURDAY_INDICATIVE, SATURDAY_POOLS_READ_AT,
  SUNDAY_BLOCKS, SUNDAY_READ_AT, SUNDAY_RULE, WEEKEND_FIXTURES, WEEKEND_ROWS, span, widest,
} from "@/lib/story/weekend-record";
import { Icon } from "./Icons";
import { NowTiles, useClock, useMarketNow } from "./MarketNow";
import { useMarketSession } from "./NavDelay";

// The story page (/weekend): one recorded weekend, Friday 27 to Monday 30 November 2026, stop by stop.
// Every figure is a recording from fixtures/base-tokenized-stocks/ (lib/story/weekend-record.ts) and is
// labelled with the time it was read; a hypothetical case is marked "Example"; what a primitive does is
// linked to its source and to the test that proves it. "If this were now" is the same reading, live.
// Monday's stop was read 37 minutes after the open, on the morning the contracts went to Base Sepolia.

type StopId = "fri" | "sat" | "sun" | "mon";
const STOPS: readonly { id: StopId; tab: string; at: string }[] = [
  { id: "fri", tab: "Friday close", at: FRIDAY_CLOSE },
  { id: "sat", tab: "Saturday", at: SATURDAY_POOLS_READ_AT },
  { id: "sun", tab: "Sunday", at: SUNDAY_READ_AT },
  { id: "mon", tab: "Monday open", at: MONDAY_READ_AT },
];

const usd = (micros: string) => formatUsdMicros(micros, 2);
const fee = (pips: number) => `${(pips / 10_000).toFixed(2)}%`;
const fileName = (path: string) => path.split("/").pop() ?? path;
const COUNT = ["None", "One", "Two", "Three", "Four", "Five", "Six", "All seven"];
const howMany = (count: number) => count === WEEKEND_ROWS.length ? "All seven" : `${COUNT[count]} of the seven`;

const saturdayWidest = widest(WEEKEND_ROWS.map(row => ({ ...row, gapBps: row.saturday.gapBps })));
const sundayWidest = widest(WEEKEND_ROWS.map(row => ({ ...row, gapBps: row.sunday.gapBps })));
const saturdayBelow = WEEKEND_ROWS.filter(row => row.saturday.gapBps < 0).length;
const sundayAbove = WEEKEND_ROWS.filter(row => row.sunday.gapBps > 0).length;
const mondayWidest = widest(WEEKEND_ROWS.map(row => ({ ...row, gapBps: row.monday.gapBps })));
const mondayBelow = WEEKEND_ROWS.filter(row => row.monday.gapBps < 0).length;
/** Whether every pool was within the publisher's tolerance of its feed in Monday's read (the page says so only then). */
const mondayInside = WEEKEND_ROWS.every(row => Math.abs(row.monday.gapBps) < POOL_TOLERANCE.navBps);
const txUrl = (hash: string) => `${DEFAULT_SETTLEMENT_CHAIN.explorerUrl}/tx/${hash}`;
/** Whether the closed-market fee at Sunday's reading is more than the widest gap recorded then. */
const feeCoversGap = SUNDAY_RULE.awayFeePips / 100 > Math.abs(sundayWidest.sunday.gapBps);

function File({ path }: { path: string }) {
  return <a href={sourceUrl(path)} target="_blank" rel="noreferrer">{fileName(path)}<Icon name="external" size={12} /><span className="grb-sr-only"> on GitHub (opens in a new tab)</span></a>;
}

/** A line of recordings' sources under a table. */
function Sources({ children, paths }: { children: ReactNode; paths: readonly string[] }) {
  return <p className="grb-caption grb-weekend-sources">{children} Recorded in {paths.map((path, index) => <span key={path}>{index ? ", " : ""}<File path={path} /></span>)}.</p>;
}

/** What one primitive does at this stop, with its source and the test that proves it. */
function Does({ id, source, test, children }: { id: PrimitiveId; source: string; test: string; children: ReactNode }) {
  return <li><b>{primitive(id).name}</b><span>{children}</span><span className="grb-weekend-proof">Source <File path={source} /> · Proved by <File path={test} /></span></li>;
}

function Versus({ naive, children }: { naive: ReactNode; children: ReactNode }) {
  // The table is the stop's evidence; what each kind of protocol does with it opens on demand.
  return <details className="bg-fold bg-fold-inline"><summary>What a protocol does here, and what Basegate does</summary><div className="grb-weekend-versus">
    <section className="is-naive"><h4>A protocol that reads the feed as it is <span className="grb-example-tag">Example</span></h4><p>{naive}</p></section>
    <section className="is-grabit"><h4>What Basegate’s primitives do</h4><ul>{children}</ul></section>
  </div></details>;
}

function Friday() {
  return <>
    <p>Each of the seven Coinbase NAV feeds updated for the last time on Friday 27 November 2026, between {utcClock(FEEDS_FIRST_UPDATE)} and {utcClock(FEEDS_LAST_UPDATE)} (the last at {newYorkStamp(FEEDS_LAST_UPDATE)}). NYSE closed early that day, the day after Thanksgiving: its core session at 13:00 New York and its late trading sessions at 17:00, three hours before the usual 20:00. The feeds wrote {COUNT[FRIDAY_ROUNDS.afterCoreClose].toLowerCase()} more rounds after 13:00, the last at {FRIDAY_ROUNDS.lastNewYorkTime} New York, and none after 17:00. By Basegate’s calendar the session ended at {newYorkStamp(FRIDAY_CLOSE)}, which is {utcStamp(FRIDAY_CLOSE)}.</p>
    <div className="grb-data-table-scroll"><table className="grb-table"><caption className="grb-sr-only">The seven NAV feeds’ last answers and update times</caption><thead><tr><th>Stock</th><th>NAV feed’s answer</th><th>Feed last updated</th></tr></thead><tbody>
      {WEEKEND_ROWS.map(row => <tr key={row.symbol}><th scope="row">{row.symbol}</th><td>{usd(row.navMicros)}</td><td>{utcStamp(row.feedUpdatedAt)}</td></tr>)}
    </tbody></table></div>
    <Sources paths={[WEEKEND_FIXTURES.feeds, WEEKEND_FIXTURES.sunday, WEEKEND_FIXTURES.holidays, WEEKEND_FIXTURES.rounds]}>Read from Base on {utcStamp(SATURDAY_FEEDS_READ_AT)} and again on {utcStamp(SUNDAY_READ_AT)}: the same answers and the same update times both times. The early close is NYSE’s own calendar, and the rounds are each feed’s own history on Base.</Sources>
    <Versus naive="Nothing looks wrong yet. The feed still returns a positive answer with a recent timestamp, so the protocol carries on as if the market were open: it keeps lending, liquidating and settling on that answer for the whole weekend.">
      <Does id="session-guard" source="contracts/GrabitSessionGuard.sol" test="onchain/test/GrabitSessionGuard.test.ts">From the close, a strict read reverts MarketClosed with the time of the next open. The same contract answers “is the session open?” without reverting, for contracts that only need to know.</Does>
      <Does id="guard-adapters" source="contracts/adapters/GrabitMorphoOracle.sol" test="onchain/test/GuardAdapters.test.ts">A lending market that takes its price through the guard gets the same revert, so borrowing and liquidations wait for the next session. On a fork of Base at 17:30 New York that Friday the oracle’s price read reverted MarketClosed with Monday’s open.</Does>
      <Does id="publisher-gates" source="lib/stocks/cycle.ts" test="tests/stocks-publication.test.mjs">The NAV publisher stops recording. The fund and the lending market refuse a NAV more than an hour old, so cash orders, new loans and liquidations stop an hour after the last record.</Does>
      <Does id="weekend-pools" source="lib/stocks/closed-market.ts" test="onchain/test/ClosedMarketPools.test.ts">The pools keep trading and switch to the closed-market rule: a swap away from the last NAV pays 1%, rising to 5% over 24 hours.</Does>
    </Versus>
  </>;
}

function Saturday() {
  return <>
    <p>At {utcStamp(SATURDAY_FEEDS_READ_AT)} the feeds still returned Friday’s answers. At {utcStamp(SATURDAY_POOLS_READ_AT)} each stock’s deepest Aerodrome pool was read: {howMany(saturdayBelow).toLowerCase()} traded below their feed, the widest {saturdayWidest.symbol} at {formatDifference(saturdayWidest.gapBps)}.</p>
    <div className="grb-data-table-scroll"><table className="grb-table"><caption className="grb-sr-only">Saturday: each stock’s NAV feed and Aerodrome pool</caption><thead><tr><th>Stock</th><th>NAV feed (Friday’s answer)</th><th>Aerodrome pool, Saturday</th><th>Gap</th></tr></thead><tbody>
      {WEEKEND_ROWS.map(row => <tr key={row.symbol}><th scope="row">{row.symbol}</th><td>{usd(row.navMicros)}</td><td>{usd(row.saturday.poolMicros)}</td><td>{formatDifference(row.saturday.gapBps)}</td></tr>)}
    </tbody></table></div>
    <Sources paths={[WEEKEND_FIXTURES.feeds, WEEKEND_FIXTURES.pools]}>Feeds read {utcStamp(SATURDAY_FEEDS_READ_AT)}, pools {utcStamp(SATURDAY_POOLS_READ_AT)}. The gap is the pool’s mid price against the feed’s answer, with the pool’s dollar stablecoin counted at $1.</Sources>
    <p>The same day the basket NAV feed contract was run on a fork of Base mainnet (block {FORK_STALE_CHECK.forkBlock.toLocaleString("en-US")}) with its clock set to {utcStamp(FORK_STALE_CHECK.at)}, one second after the {FORK_STALE_CHECK.symbol} feed passed 24 h 15 min: it reported {FORK_STALE_CHECK.status} and its strict read reverted.</p>
    <Sources paths={[WEEKEND_FIXTURES.forkRun]}>A fork run: only reads of Base, nothing was sent.</Sources>
    <p>On another fork, at block {SATURDAY_INDICATIVE.forkBlock.toLocaleString("en-US")} ({utcStamp(SATURDAY_INDICATIVE.at)}), the indicative value contract valued a basket fixed at $100.00 at that block at each pool’s {SATURDAY_INDICATIVE.windowMinutes}-minute average price: {usd((BigInt(SATURDAY_INDICATIVE.value8) / 100n).toString())} against {usd((BigInt(SATURDAY_INDICATIVE.frozenNav8) / 100n).toString())} at the feeds’ frozen answers, {formatDifference(SATURDAY_INDICATIVE.gapBps)}. That figure is indicative, a pool price and not a NAV: nothing settles on it.</p>
    <Sources paths={[WEEKEND_FIXTURES.indicative]}>A fork run over the seven real pools: only reads of Base, nothing was sent.</Sources>
    <Versus naive={`A lending market that reads the feed directly still values ${saturdayWidest.symbol} at ${usd(saturdayWidest.navMicros)} while its deepest pool pays ${usd(saturdayWidest.saturday.poolMicros)}. It lends, and liquidates, at a price last set on Friday.`}>
      <Does id="session-guard" source="contracts/examples/SessionAwareConsumer.sol" test="onchain/test/GrabitSessionGuard.test.ts">A consumer that values a position through the strict read gets MarketClosed instead of Friday’s number, and passes that on to its caller.</Does>
      <Does id="feed-nav" source="contracts/GrabitFeedNav.sol" test="onchain/test/GrabitFeedNav.test.ts">The basket price is served only while every feed is within 24 h 15 min. After that it refuses, as the fork run above shows; it has no owner who could override that.</Does>
      <Does id="indicative-nav" source="contracts/GrabitIndicativeNav.sol" test="onchain/test/GrabitIndicativeNav.test.ts">Says how far the pools are from Friday’s NAV, as a figure marked indicative, and gives a reason instead of a number when a pool’s history is too short, a pool’s average is far from its last trade, or the value is more than 15% from the last NAV.</Does>
    </Versus>
  </>;
}

function Sunday() {
  return <>
    <p>At {utcStamp(SUNDAY_READ_AT)} (Base block {SUNDAY_BLOCKS.feeds.toLocaleString("en-US")}) every feed still held Friday’s answer, {span(FEEDS_LAST_UPDATE, SUNDAY_READ_AT)} after the last of them updated. {howMany(sundayAbove)} pools now traded above their feed, the widest {sundayWidest.symbol} at {formatDifference(sundayWidest.sunday.gapBps)}. {sundayWidest.symbol}’s pool had moved {formatDifference(sundayWidest.poolMoveBps)} since Saturday’s reading; its feed had not moved at all.</p>
    <div className="grb-data-table-scroll"><table className="grb-table"><caption className="grb-sr-only">Sunday: each stock’s NAV feed and its Aerodrome pool on Saturday and Sunday</caption><thead><tr><th>Stock</th><th>NAV feed (Friday’s answer)</th><th>Pool, Saturday</th><th>Pool, Sunday</th><th>Gap, Sunday</th><th>Pool moved since Saturday</th></tr></thead><tbody>
      {WEEKEND_ROWS.map(row => <tr key={row.symbol}><th scope="row">{row.symbol}</th><td>{usd(row.navMicros)}</td><td>{usd(row.saturday.poolMicros)}</td><td>{usd(row.sunday.poolMicros)}</td><td>{formatDifference(row.sunday.gapBps)}</td><td>{formatDifference(row.poolMoveBps)}</td></tr>)}
    </tbody></table></div>
    <Sources paths={[WEEKEND_FIXTURES.sunday, WEEKEND_FIXTURES.pools]}>Sunday’s feeds and pools are one answer of Basegate’s public gauge API, served {utcStamp(SUNDAY_READ_AT)}; Saturday’s pools were read {utcStamp(SATURDAY_POOLS_READ_AT)}.</Sources>
    <Versus naive={`A pool that quotes the frozen NAV for a flat 0.30% fee offers ${sundayWidest.symbol} near ${usd(sundayWidest.navMicros)} while the Aerodrome pool pays ${usd(sundayWidest.sunday.poolMicros)}. The gap is wider than the fee, so buying from that pool and selling on Aerodrome pays before costs, and the pool’s liquidity providers are the ones who pay for it.`}>
      <Does id="weekend-pools" source="contracts/GrabitRwaLiquidityHook.sol" test="onchain/test/ClosedMarketPools.test.ts">A swap that moves the price away from the last NAV pays the closed-market fee. For a NAV record taken at Friday’s close, {span(FRIDAY_CLOSE, SUNDAY_READ_AT)} old at this reading, that fee is {fee(SUNDAY_RULE.awayFeePips)}{feeCoversGap ? `, more than the ${formatDifference(Math.abs(sundayWidest.sunday.gapBps)).replace("+", "")} gap, so the trade in the example does not pay` : ""}. A swap back toward the NAV pays {fee(SUNDAY_RULE.towardFeePips)} and cannot go past it. The pools were not deployed that Sunday (they went to Base Sepolia on Monday morning), so this is the hooks’ rule applied to the recorded times, not a fee anyone paid.</Does>
      <Does id="feed-nav" source="contracts/GrabitIndexFactory.sol" test="onchain/test/GrabitIndexFactory.test.ts">Since {utcStamp(ALL_FEEDS_STALE_AT)} every one of the seven feeds has been past 24 h 15 min, so the basket NAV feed refuses to answer and the index factory refuses to create an index until the feeds update again.</Does>
      <Does id="session-options" source="contracts/GrabitCallDesk.sol" test="onchain/test/GrabitCallDesk.test.ts">An option epoch that expires on a Sunday is not settled at Friday’s NAV. It waits for the first NAV record at or after expiry, which is the first record of Monday’s session.</Does>
    </Versus>
  </>;
}

function Monday() {
  return <>
    <p>By the calendar the session opened at {newYorkStamp(MONDAY_OPEN)}, which is {utcStamp(MONDAY_OPEN)}. At {utcStamp(MONDAY_READ_AT)} (Base block {MONDAY_BLOCKS.feeds.toLocaleString("en-US")}), {span(MONDAY_OPEN, MONDAY_READ_AT)} later, every feed had updated again: the oldest of the seven latest updates was at {newYorkStamp(MONDAY_FEEDS_OLDEST_UPDATE)}, the evening the feeds’ week begins, and the newest at {utcClock(MONDAY_FEEDS_NEWEST_UPDATE)}. {howMany(mondayBelow)} pools traded below their feed, the widest {mondayWidest.symbol} at {formatDifference(mondayWidest.monday.gapBps)}{mondayInside ? ": every one back inside 1%" : ""}. On Sunday the widest had been {sundayWidest.symbol} at {formatDifference(sundayWidest.sunday.gapBps)}.</p>
    <div className="grb-data-table-scroll"><table className="grb-table"><caption className="grb-sr-only">Monday: each stock’s NAV feed on Friday and on Monday, and its Aerodrome pool</caption><thead><tr><th>Stock</th><th>NAV feed, Friday</th><th>NAV feed, Monday</th><th>Feed last updated</th><th>Pool, Monday</th><th>Gap, Monday</th></tr></thead><tbody>
      {WEEKEND_ROWS.map(row => <tr key={row.symbol}><th scope="row">{row.symbol}</th><td>{usd(row.navMicros)}</td><td>{usd(row.monday.navMicros)}</td><td>{utcStamp(row.monday.feedUpdatedAt)}</td><td>{usd(row.monday.poolMicros)}</td><td>{formatDifference(row.monday.gapBps)}</td></tr>)}
    </tbody></table></div>
    <Sources paths={[WEEKEND_FIXTURES.monday]}>One answer of Basegate’s public gauge API, served {utcStamp(MONDAY_READ_AT)}. The basket’s units of that morning’s fixing came to {usd(MONDAY_BASKET.dexMicros)} at the pools against {usd(MONDAY_BASKET.navMicros)} at the feeds, {formatDifference(MONDAY_BASKET.gapBps)}.</Sources>
    <p>Basegate’s contracts went to Base Sepolia that morning (the NAV registry in block {MONDAY_REGISTRY.deployedBlock.toLocaleString("en-US")}), so the first record there came after the open, not at it. The deploy published one record to seed the pools, {formatUsdMicros(MONDAY_SEED_RECORD.navMicros, 6)} a share at {utcClock(MONDAY_SEED_RECORD.effectiveAt)}. The publisher’s own first record is dated {utcStamp(MONDAY_FIRST_RECORD.effectiveAt)}: MAG7 at {formatUsdMicros(MONDAY_FIRST_RECORD.navMicros, 6)} a share, taken with every gate passing, <a className="grb-inline-link" href={txUrl(MONDAY_FIRST_RECORD.transactionHash)} target="_blank" rel="noreferrer">transaction {MONDAY_FIRST_RECORD.transactionHash.slice(0, 10)}…{MONDAY_FIRST_RECORD.transactionHash.slice(-4)}<Icon name="external" size={12} /><span className="grb-sr-only"> on Basescan (opens in a new tab)</span></a> in block {MONDAY_FIRST_RECORD.blockNumber.toLocaleString("en-US")}.</p>
    <Sources paths={[WEEKEND_FIXTURES.records]}>The registry’s own events, read from Base Sepolia, and what the status API served two minutes later. Demo records on a test network: MAG7 there has no value.</Sources>
    <Versus naive="A protocol that treats “the market is open” as “the price is fresh” settles at 04:00 New York on whatever the feed last said, whether or not it has updated since Friday.">
      <Does id="session-guard" source="contracts/GrabitSessionGuard.sol" test="onchain/test/GrabitSessionGuard.test.ts">From 04:00 New York the strict read answers again. Open is not the same as fresh, which is why the next two rules also look at the feeds’ own update times.</Does>
      <Does id="publisher-gates" source="lib/stocks/cycle.ts" test="tests/stocks-publication.test.mjs">A NAV record is taken only once every feed has updated within 24 h 15 min, no stock is paused and the basket at the pools is within 1% of the feeds. Otherwise the publisher records why and publishes nothing. The record above passed each of them.</Does>
      <Does id="weekend-pools" source="contracts/GrabitRangeLiquidityHook.sol" test="onchain/test/ClosedMarketPools.test.ts">The first record after the open moves the pools back to the NAV and the normal fee returns: 0.30%, rising to 1.00% over the record’s hour.</Does>
      <Does id="session-options" source="contracts/GrabitPutDesk.sol" test="onchain/test/GrabitPutDesk.test.ts">A weekend expiry settles on that first record of the new session, never on Friday’s frozen NAV.</Does>
    </Versus>
  </>;
}

const TITLES: Record<StopId, string> = {
  fri: "Friday: the feeds’ last word",
  sat: "Saturday: the feeds say Friday, the pools have moved on",
  sun: "Sunday: the gap has changed sign",
  mon: "Monday: open is not the same as fresh",
};
const BODY: Record<StopId, () => ReactNode> = { fri: Friday, sat: Saturday, sun: Sunday, mon: Monday };

/** The weekend as a line: where the feeds stop, and the four stops along it. Decoration; the tabs carry the meaning. */
function Track({ selected }: { selected: StopId }) {
  const start = Date.parse(FEEDS_FIRST_UPDATE);
  const length = Date.parse(MONDAY_OPEN) - start;
  const at = (iso: string) => `${Math.max(0, Math.min(100, (Date.parse(iso) - start) / length * 100))}%`;
  return <div className="grb-weekend-track" aria-hidden="true">
    <span className="grb-weekend-frozen" style={{ left: at(FEEDS_LAST_UPDATE) }} />
    {STOPS.map(stop => <i key={stop.id} className={stop.id === selected ? "is-selected" : undefined} style={{ left: at(stop.at) }} />)}
    <div className="grb-weekend-track-labels"><span>Feeds updating</span><span>Feeds frozen, pools trading</span></div>
  </div>;
}

function LiveNow() {
  const { market, retry } = useMarketNow();
  const session = useMarketSession();
  const now = useClock();
  const read = market && market.state !== "unavailable" ? market : null;
  const rules = session && now ? primitivesNow(session, now, read?.oldestFeedUpdate ?? null, shortTime) : null;
  return <section id="now" className="grb-home-block grb-weekend-now" aria-labelledby="now-title">
    <header className="grb-section-heading"><div><h2 id="now-title">If this were now</h2><p>The same three readings, live, and what each primitive’s rule gives at this moment.</p></div></header>
    <NowTiles market={market} retry={retry} />
    {rules ? <ul className="grb-weekend-rules">{rules.map(rule => {
      const status = primitiveStatus(rule.id);
      return <li key={rule.id}><b>{rule.name}</b><span>{rule.text}</span><small>{status.state === "live" ? status.text : `${status.text.split(". ")[0]}. This is its rule applied to the live reading.`}</small></li>;
    })}</ul> : <p className="grb-caption" role="status">Checking the session…</p>}
  </section>;
}

export function WeekendScreen() {
  const [selected, setSelected] = useState<StopId>("fri");
  const index = STOPS.findIndex(stop => stop.id === selected);
  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const next = STOPS[(index + step + STOPS.length) % STOPS.length].id;
    setSelected(next);
    document.getElementById(`weekend-tab-${next}`)?.focus();
  };
  return <>
    <div className="grb-page-heading"><div><h1>What happens when the market closes</h1><p>One recorded weekend on Base, from Friday’s close to Monday’s open: what the NAV feeds said, what the pools said, and what each primitive does about the difference.</p></div><div className="grb-page-actions"><Link prefetch={false} className="grb-pill is-start" href="/start"><Icon name="flag" size={15} />Try it in 3 minutes</Link><Link prefetch={false} className="grb-pill" href="/primitives"><Icon name="layers" size={15} />All primitives</Link></div></div>

    <section className="grb-home-block grb-weekend" aria-labelledby="weekend-title">
      <header className="grb-section-heading"><div><h2 id="weekend-title">27 to 30 November 2026, as recorded</h2><p>Every figure below was read from Base at the time shown beside it. Anything hypothetical is marked Example. Nothing here is a forecast.</p></div></header>
      <Track selected={selected} />
      <div className="grb-weekend-tabs" role="tablist" aria-label="The weekend, stop by stop" onKeyDown={move}>
        {STOPS.map(stop => <button key={stop.id} type="button" role="tab" id={`weekend-tab-${stop.id}`} aria-selected={stop.id === selected} aria-controls={`weekend-stop-${stop.id}`} tabIndex={stop.id === selected ? 0 : -1} onClick={() => setSelected(stop.id)}><b>{stop.tab}</b><span>{utcStamp(stop.at)}</span></button>)}
      </div>
      {STOPS.map((stop, position) => {
        const Body = BODY[stop.id];
        const previous = STOPS[position - 1];
        const next = STOPS[position + 1];
        return <section key={stop.id} className="grb-weekend-stop" role="tabpanel" id={`weekend-stop-${stop.id}`} aria-labelledby={`weekend-tab-${stop.id}`} hidden={stop.id !== selected}>
          <header><h3>{TITLES[stop.id]}</h3><span className="grb-state is-recorded">RECORDED</span></header>
          <Body />
          <div className="grb-weekend-steps">
            {previous ? <button type="button" className="grb-pill" onClick={() => setSelected(previous.id)}><Icon name="back" size={15} />{previous.tab}</button> : <span />}
            {next ? <button type="button" className="grb-pill is-start" onClick={() => setSelected(next.id)}>{next.tab}<Icon name="arrow" size={15} /></button> : <a className="grb-pill is-start" href="#now">If this were now<Icon name="arrow" size={15} /></a>}
          </div>
        </section>;
      })}
    </section>

    <LiveNow />

    <section className="grb-home-block" aria-labelledby="check-title">
      <header className="grb-section-heading"><div><h2 id="check-title">Check it yourself</h2><p>The recordings are files in the repository, and each rule has a test.</p></div></header>
      <ul className="grb-weekend-check">
        <li><b>The recordings</b><span>{Object.values(WEEKEND_FIXTURES).map((path, position) => <span key={path}>{position ? ", " : ""}<File path={path} /></span>)}</span></li>
        <li><b>The same reading, now</b><span><Link prefetch={false} className="grb-inline-link" href="/products/mag7#dex-gauge">Base pools against the NAV feeds <Icon name="arrow" size={14} /></Link></span></li>
        <li><b>Each primitive, its source and its tests</b><span><Link prefetch={false} className="grb-inline-link" href="/primitives">Primitives <Icon name="arrow" size={14} /></Link></span></li>
        <li><b>The closed-market fee schedule</b><span><Link prefetch={false} className="grb-inline-link" href="/pools#closed-market">Pools <Icon name="arrow" size={14} /></Link></span></li>
      </ul>
    </section>
  </>;
}
