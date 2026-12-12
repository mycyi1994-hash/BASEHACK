"use client";

import { useId, useState, type ReactNode } from "react";
import { formatUsdMicros } from "@/lib/nav-display";
import { Icon, type IconName } from "./Icons";

// Shared visuals of the option desks: an animated flow of an epoch's steps, and a scrubber that reads
// each payoff line at a chosen settlement NAV. Every figure comes from the curve the page already computed.

const money = (micros: number) => `${micros < 0 ? "−" : "+"}${formatUsdMicros(BigInt(Math.round(Math.abs(micros))), 2)}`;

export type FlowStep = { icon: IconName; label: string; note: string };

/** Five steps of an epoch, lit one after another along a track. */
export function DeskFlow({ steps, label }: { steps: FlowStep[]; label: string }) {
  return <ol className="bg-flow" aria-label={label} style={{ ["--bg-flow-n" as string]: steps.length }}>
    {steps.map((step, index) => <li key={step.label} style={{ ["--bg-flow-i" as string]: index }}>
      <i aria-hidden="true"><Icon name={step.icon} size={20} /></i>
      <b>{step.label}</b>
      <small>{step.note}</small>
    </li>)}
  </ol>;
}

export type PayoffSeries = { key: string; className: string; label: string; values: number[] };

/** The plot of a payoff chart plus a range control for the settlement NAV and what each line is worth there. */
export function PayoffScrubber({ navs, series, strike, start, width, height, top, bottom, left, levels, ticks, tickLabel, ariaLabel, children }: {
  navs: number[]; series: PayoffSeries[]; strike: number; start: number; width: number; height: number; top: number; bottom: number; left: number;
  levels: number[]; ticks: number[]; tickLabel: (value: number) => string; ariaLabel: string; children?: ReactNode;
}) {
  const id = useId().replace(/:/g, "");
  const values = series.flatMap(line => line.values);
  const low = Math.min(...levels, ...values);
  const high = Math.max(...levels, ...values);
  const span = high - low || 1;
  const first = navs[0];
  const last = navs[navs.length - 1];
  const x = (nav: number) => left + (nav - first) / (last - first) * (width - left - 8);
  const y = (value: number) => top + (high - value) / span * (height - top - bottom);
  const [chosen, setChosen] = useState<number | null>(null);
  const nav = chosen ?? strike;
  const at = (line: number[]) => {
    const position = (nav - first) / (last - first) * (navs.length - 1);
    const index = Math.max(0, Math.min(navs.length - 2, Math.floor(position)));
    const part = Math.max(0, Math.min(1, position - index));
    return line[index] + (line[index + 1] - line[index]) * part;
  };
  const path = (line: number[]) => line.map((value, index) => `${index ? "L" : "M"}${x(navs[index]).toFixed(1)},${y(value).toFixed(1)}`).join(" ");
  const step = Math.max(1, Math.round((last - first) / 400));
  const move = ((nav - start) / start) * 100;
  return <>
    <div className="bg-scrub-read" aria-live="polite">
      <span className="bg-scrub-nav"><small>NAV at expiry</small><b>{formatUsdMicros(BigInt(Math.round(nav)), 2)}</b><em className={move < 0 ? "is-down" : "is-up"}>{move >= 0 ? "+" : "−"}{Math.abs(move).toFixed(1)}%</em></span>
      {series.map(line => { const value = at(line.values); return <span key={line.key} className={`bg-scrub-chip ${line.className}`}><small>{line.label}</small><b className={value < 0 ? "is-down" : "is-up"}>{money(value)}</b></span>; })}
    </div>
    <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={ariaLabel} className="bg-scrub-svg">
      <defs><clipPath id={`reveal-${id}`}><rect className="bg-scrub-reveal" x={0} y={0} width={width} height={height} /></clipPath></defs>
      <rect className="bg-scrub-zone is-loss" x={left} y={y(0)} width={width - left - 8} height={Math.max(0, height - bottom - y(0))} />
      <rect className="bg-scrub-zone is-gain" x={left} y={top} width={width - left - 8} height={Math.max(0, y(0) - top)} />
      {levels.map(level => <g key={level}><line className={level === 0 ? "grb-calls-zero" : "grb-lq-base"} x1={left} x2={width - 8} y1={y(level)} y2={y(level)} /><text className="grb-lq-tick" x={left - 6} y={y(level) + 4} textAnchor="end">{level === 0 ? "$0" : money(level)}</text></g>)}
      <line className="grb-income-strike" x1={x(strike)} x2={x(strike)} y1={top} y2={height - bottom} />
      <text className="grb-lq-tick" x={x(strike) + 4} y={top + 10}>Strike</text>
      <g clipPath={`url(#reveal-${id})`}>{series.map(line => <path key={line.key} className={line.className} d={path(line.values)} />)}</g>
      {children}
      <g className="bg-scrub-marker" style={{ transform: `translateX(${x(nav).toFixed(1)}px)` }}>
        <line x1={0} x2={0} y1={top} y2={height - bottom} />
      </g>
      {series.map(line => <circle key={line.key} className={`bg-scrub-dot ${line.className}`} r={5} cx={x(nav)} cy={y(at(line.values))} />)}
      {ticks.map(tick => <text key={tick} className="grb-lq-tick" x={x(tick)} y={height - 9} textAnchor="middle">{tickLabel(tick)}</text>)}
    </svg>
    <label className="bg-scrub-range">
      <span className="grb-sr-only">NAV at expiry</span>
      <input type="range" min={first} max={last} step={step} value={Math.round(nav)} onChange={event => setChosen(Number(event.target.value))} style={{ ["--bg-range" as string]: `${((nav - first) / (last - first)) * 100}%` }} />
    </label>
  </>;
}
