import Link from "next/link";
import { WEEKEND_ROWS, SATURDAY_POOLS_READ_AT, SUNDAY_READ_AT, MONDAY_READ_AT } from "@/lib/story/weekend-record";
import { formatDifference } from "@/lib/stocks/pool-prices";
import { Icon } from "./Icons";

// The home page's picture of the gap: one stock over the recorded weekend of 27–30 Nov 2026, its NAV
// feed flat from Friday to Monday while its pool moved. Every point is a recording in
// lib/story/weekend-record.ts (fixtures/base-tokenized-stocks/); nothing here is live or invented.

const W = 360, H = 170, PAD = { l: 8, r: 8, t: 22, b: 26 };

export function HeroRecord() {
  // The stock whose pool moved most while its feed did not.
  const row = WEEKEND_ROWS.reduce((a, b) => (Math.abs(b.poolMoveBps) > Math.abs(a.poolMoveBps) ? b : a));
  const nav = Number(row.navMicros);
  const pct = (micros: string | number) => (Number(micros) / nav - 1) * 100;
  const t0 = Date.parse(row.feedUpdatedAt), t1 = Date.parse(MONDAY_READ_AT);
  const pool = [
    { at: Date.parse(SATURDAY_POOLS_READ_AT), v: pct(row.saturday.poolMicros), gap: row.saturday.gapBps, label: "Sat" },
    { at: Date.parse(SUNDAY_READ_AT), v: pct(row.sunday.poolMicros), gap: row.sunday.gapBps, label: "Sun" },
    { at: t1, v: pct(row.monday.poolMicros), gap: row.monday.gapBps, label: "Mon" },
  ];
  const mondayNav = pct(row.monday.navMicros);
  const values = [0, mondayNav, ...pool.map(p => p.v)];
  const lo = Math.min(...values) - 0.4, hi = Math.max(...values) + 0.4;
  const x = (t: number) => PAD.l + ((t - t0) / (t1 - t0)) * (W - PAD.l - PAD.r);
  const y = (v: number) => PAD.t + (1 - (v - lo) / (hi - lo)) * (H - PAD.t - PAD.b);
  const xMon = x(t1);
  const feedPath = `M${x(t0)},${y(0)} L${xMon - 10},${y(0)} L${xMon},${y(mondayNav)}`;
  const poolPath = `M${x(t0)},${y(0)} ` + pool.map(p => `L${x(p.at).toFixed(1)},${y(p.v).toFixed(1)}`).join(" ");

  return <figure className="grb-hero-record" aria-labelledby="hero-record-caption">
    <figcaption id="hero-record-caption">
      <span className="grb-state is-recorded">RECORDED</span>
      <b>{row.symbol}, 27–30 Nov 2026</b>
    </figcaption>
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${row.symbol}: its NAV feed held Friday's value all weekend while its pool moved ${formatDifference(row.saturday.gapBps)} on Saturday and ${formatDifference(row.sunday.gapBps)} on Sunday against it.`}>
      <rect x={x(Date.parse(SATURDAY_POOLS_READ_AT)) - 40} y={PAD.t - 14} width={xMon - 10 - (x(Date.parse(SATURDAY_POOLS_READ_AT)) - 40)} height={H - PAD.t - PAD.b + 14} rx="8" className="grb-hero-closed" />
      <text x={x(Date.parse(SATURDAY_POOLS_READ_AT)) - 32} y={PAD.t - 2} className="grb-hero-closed-label">Market closed · feed frozen</text>
      <path d={feedPath} className="grb-hero-feed" />
      <path d={poolPath} className="grb-hero-pool" />
      <circle cx={xMon} cy={y(mondayNav)} r="4" className="grb-hero-dot is-feed" />
      <text x={xMon} y={y(mondayNav) + 20} textAnchor="end" className="grb-hero-note">Feed updates again</text>
      {pool.slice(0, 2).map(p => <g key={p.label}>
        <circle cx={x(p.at)} cy={y(p.v)} r="4" className="grb-hero-dot" />
        <text x={x(p.at)} y={y(p.v) + (p.v < 0 ? 18 : -10)} textAnchor="middle" className="grb-hero-gap">{formatDifference(p.gap)}</text>
      </g>)}
      {["Fri", "Sat", "Sun", "Mon"].map((label, i) => <text key={label} x={i === 0 ? x(t0) : i === 3 ? xMon : x(pool[i - 1].at)} y={H - 6} textAnchor={i === 0 ? "start" : i === 3 ? "end" : "middle"} className="grb-hero-axis">{label}</text>)}
    </svg>
    <div className="grb-hero-legend">
      <span><i className="is-feed" />NAV feed</span>
      <span><i className="is-pool" />Aerodrome pool</span>
      <Link prefetch={false} className="grb-inline-link" href="/weekend">The whole weekend <Icon name="arrow" size={14} /></Link>
    </div>
  </figure>;
}
