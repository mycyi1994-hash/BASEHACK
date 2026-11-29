"use client";

import { shortTime } from "@/lib/product-market";
import { CLOSED_MARKET_RULE, OPEN_MIN_FEE_PIPS, closedMarketFeePips } from "@/lib/stocks/closed-market";
import { closedSessionText, type MarketSession } from "@/lib/stocks/market-session";
import { formatFeePips, type PoolSession, type SideFees } from "@/lib/stocks/v4-liquidity";
import { useMarketSession } from "./NavDelay";

// The closed-market rule of the two Uniswap v4 pools (lib/stocks/closed-market.ts), in plain words,
// with the US session now. Once a pool is deployed, its line says what its own hook's session guard
// says and the fee each side pays now, read from the hook; until then, the session comes from the
// app's calendar and the fees from the rule's schedule, which the hooks carry as constants.

const HOUR = 3_600;
/** The closed-market fee at these ages of the last NAV record. */
const SCHEDULE = [0, 6, 12, 24].map(hours => ({ hours, pips: closedMarketFeePips(hours * HOUR) }));

const GUARD_STATE_TEXT = {
  open: "open", weekend: "closed for the weekend", holiday: "closed for an NYSE holiday", before_open: "closed until 04:00 New York time",
  after_close: "closed since 20:00 New York time", calendar_expired: "closed: its calendar ends with 2028",
  early_close: "closed since 17:00 New York time (an NYSE early close)",
} as const;

export type PoolSessionLine = {
  /** "Uniswap v4 pool held at the NAV" or "Range pool". */
  name: string;
  /** Null until the pool has been read. */
  session: PoolSession | null;
  sideFees: SideFees | null;
};

/** One pool's session and fees now, from its hook. */
function poolLine({ session, sideFees }: PoolSessionLine): string {
  if (!session) return "Reading the pool…";
  if (session.guard === null) return "Has no session guard: it trades only on a NAV record under an hour old, so it stops after the close until the next record.";
  if (session.open === null) return `${session.reason} Its fees are still set by the hook.`;
  const reopens = !session.open && session.nextOpenAt ? `, reopening ${shortTime(session.nextOpenAt)}` : "";
  const fees = sideFees && sideFees.buy !== null && sideFees.sell !== null
    ? `Buying MAG7 pays ${formatFeePips(sideFees.buy)} now, selling ${formatFeePips(sideFees.sell)}.`
    : "No fee now: the hook cannot use the NAV record.";
  return `Its session guard says the market is ${GUARD_STATE_TEXT[session.state]}${reopens}. ${fees}`;
}

/** The session by the app's calendar, for the pools before they are deployed. */
function calendarLine(session: MarketSession | null): string {
  if (!session) return "Checking the US session…";
  if (session.open) return `The US market is open${session.closesAt ? ` until ${shortTime(session.closesAt)}` : ""}, so the normal fee applies: 0.30% after each NAV record, rising to 1.00% over its hour.`;
  return `${closedSessionText(session, shortTime)} The closed-market rule would apply now.`;
}

/**
 * The closed-market rule, the fee schedule and the session now: for each pool given, from its own
 * hook; with none (the pools are not deployed yet), from the app's calendar.
 */
export function ClosedMarketRule({ pools }: { pools?: PoolSessionLine[] }) {
  const calendar = useMarketSession();
  return <section id="closed-market" className="grb-terms grb-closed-market" aria-labelledby="closed-market-title">
    <h2 id="closed-market-title">When the US market is closed</h2>
    <p>{CLOSED_MARKET_RULE[0]} {CLOSED_MARKET_RULE[1]}</p>
    <p className="grb-caption">MAG7’s NAV is recorded only during the US session (Monday to Friday, 04:00 to 20:00 New York time, except NYSE holidays, and to 17:00 on NYSE’s early-close days), while the pools trade around the clock. The higher fee away from the last NAV protects liquidity providers from trades on news the NAV cannot show yet, such as a Monday gap.</p>
    <dl>
      {pools?.length
        ? pools.map(pool => <div key={pool.name}><dt>{pool.name}</dt><dd aria-live="polite">{poolLine(pool)}</dd></div>)
        : <div><dt>US market now</dt><dd aria-live="polite">{calendarLine(calendar)}</dd></div>}
      <div><dt>Closed-market fee</dt><dd>
        <ul className="grb-closed-schedule">{SCHEDULE.map(step => <li key={step.hours}><b>{formatFeePips(step.pips)}</b><span>{step.hours === 0 ? "at the last record" : `${step.hours} hours after it${step.hours === 24 ? " and later" : ""}`}</span></li>)}</ul>
      </dd></div>
      <div><dt>Toward the NAV</dt><dd>{formatFeePips(OPEN_MIN_FEE_PIPS)}, for a trade that stops at the NAV or before it.</dd></div>
      <div><dt>Liquidity</dt><dd>Deposits, withdrawals and positions stay open. The pools use a record up to four days old while the market is closed; the longest closure is 83 hours.</dd></div>
    </dl>
  </section>;
}
