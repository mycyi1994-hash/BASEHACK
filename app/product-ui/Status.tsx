"use client";

import { useEffect, useState, type ReactNode } from "react";
import { DEFAULT_SETTLEMENT_CHAIN } from "@/lib/chains";
import { BASE_MAINNET } from "@/lib/stocks/constituents";
import type { GateReport, State, StatusReport } from "@/lib/status";
import { span, utc } from "@/lib/status-format";
import Link from "next/link";
import { ProductShell } from "./ProductShell";

// /status: whether the system is alive right now. The page arrives rendered from the server's own
// read (lib/status.ts) and reads GET /api/v1/status again every 30 seconds. Every part is LIVE, STALE
// with the time it is from, or UNAVAILABLE with the reason; while nothing is deployed it says so.

const LABEL: Record<State, string> = { live: "LIVE", stale: "STALE", unavailable: "UNAVAILABLE" };
const GATE_LABEL: Record<GateReport["state"], string> = { pass: "PASS", block: "BLOCK", warn: "WARNING", not_checked: "NOT CHECKED" };
const REFRESH_MS = 30_000;

const dollars = (micros: string | null) => micros === null ? "—" : `$${(Number(BigInt(micros) / 100n) / 10_000).toFixed(4)}`;
const short = (hash: string) => `${hash.slice(0, 10)}…${hash.slice(-6)}`;
/** Server sentences carry machine timestamps; shown as the page's own date format. */
const plain = (text: string) => text.replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g, stamp => utc(stamp));

function Badge({ state }: { state: State }) {
  return <span className={`grb-badge${state === "live" ? "" : " is-muted"}`}>{LABEL[state]}</span>;
}

function Tile({ title, state, children }: { title: string; state: State; children: ReactNode }) {
  return <article className="grb-base-item" aria-label={title}><header><div><h3>{title}</h3></div><Badge state={state} /></header>{children}</article>;
}

export function StatusPanels({ report, refreshFailedAt }: { report: StatusReport; refreshFailedAt: string | null }) {
  const { nav, cycle, session, version, settlement, deployment } = report;
  const passed = report.gates.filter(gate => gate.state === "pass").length;
  const liveJobs = report.crons.filter(cron => cron.state === "live").length;
  const pins = deployment.baseSepolia.filled + deployment.baseMainnet.filled, pinTotal = deployment.baseSepolia.total + deployment.baseMainnet.total;
  const explorer = (chain: "sepolia" | "mainnet", path: string) => `${chain === "sepolia" ? DEFAULT_SETTLEMENT_CHAIN.explorerUrl : BASE_MAINNET.explorerUrl}/${path}`;
  return <>
    <p className="grb-base-state" role="status">{refreshFailedAt
      ? <>STALE: this page could not be read again at {utc(refreshFailedAt)}. What follows is as of {utc(report.generatedAt)}.</>
      : <>As of {utc(report.generatedAt)}. Read again every {REFRESH_MS / 1000} seconds.</>}</p>

    <section id="now" aria-labelledby="status-now"><h2 id="status-now">Now</h2>
      <div className="grb-base-grid">
        <Tile title="Last NAV record" state={nav.state}>
          {nav.effectiveAt
            ? <><p className="grb-base-state">MAG7 {dollars(nav.perShareMicros)} a share, recorded for {utc(nav.effectiveAt)}, {span(nav.ageSeconds)} ago. {nav.usableForOrders ? "The fund and the lending market accept it." : "Too old for orders at the fund or new loans."}</p>
              <p>{nav.source === "registry-snapshot" ? <>Read from the registry on Base Sepolia at {utc(nav.readAt)}.</> : <>From this server’s log of confirmed records.</>} {nav.transactionHash && <a className="grb-inline-link" href={explorer("sepolia", `tx/${nav.transactionHash}`)} target="_blank" rel="noreferrer">Transaction {short(nav.transactionHash)}</a>}</p></>
            : null}
          {nav.reason && <p className="grb-base-state">{nav.reason}</p>}
        </Tile>
        <Tile title="Last record attempt" state={cycle.state}>
          {cycle.evaluatedAt
            ? <><p className="grb-base-state">{cycle.outcomeText} Attempted at {utc(cycle.evaluatedAt)}, {span(cycle.ageSeconds)} ago.</p>
              {cycle.blockers.length > 0 && <ul>{cycle.blockers.map(text => <li key={text}>{plain(text)}</li>)}</ul>}
              {cycle.warnings.length > 0 && <p>Warnings: {plain(cycle.warnings.join(" "))}</p>}
              {cycle.retryAt && <p>Pricing is paused until {utc(cycle.retryAt)}.</p>}
              {cycle.publication && <p>Record for {utc(cycle.publication.asOf)}: {cycle.publication.status}{cycle.publication.error ? ` (${cycle.publication.error})` : ""}.</p>}
              {cycle.coinbaseApi && <p>Coinbase API payload of this attempt: {cycle.coinbaseApi.bytes.toLocaleString("en-US")} bytes; token list {cycle.coinbaseApi.tokenList === "cache" ? `reused from the read at ${utc(cycle.coinbaseApi.tokenListReadAt)}` : cycle.coinbaseApi.tokenList === "api" ? "read from the API" : "not read"}.</p>}</>
            : null}
          {cycle.reason && <p className="grb-base-state">{cycle.reason}</p>}
        </Tile>
        <Tile title="US market session" state="live">
          <p className="grb-base-state">{session.open ? <>Open{session.closesAt ? <> until {utc(session.closesAt)}</> : null}.</> : <>Closed{session.reason === "holiday" && session.holiday ? ` (${session.holiday})` : session.reason === "weekend" ? " (weekend)" : ""}. {session.nextOpenAt ? <>Next open: {utc(session.nextOpenAt)}.</> : "No reopening time is known."}</>}</p>
          <p>By the app’s calendar: Monday to Friday, 04:00 to 20:00 New York time, except NYSE holidays. A NAV is recorded only while it is open.</p>
        </Tile>
        <Tile title="App version" state={version.state}>
          <p className="grb-base-state">{version.commit ? <>Commit <code>{version.commit.slice(0, 12)}</code>{version.dirty ? " with uncommitted changes" : ""}{version.builtAt ? <>, built {utc(version.builtAt)}</> : null}.</> : version.reason}</p>
          {version.commit && version.reason && <p>{version.reason}</p>}
        </Tile>
      </div>
    </section>

    <details id="gates" className="bg-fold bg-ops"><summary><h2 id="status-gates">Pricing gates</h2><span className="bg-fold-tag">{session.open ? `${passed} of ${report.gates.length} pass` : "Paused · market closed"}</span></summary>
      <p>A NAV is recorded only when every gate passes. The session is computed now; the others are as the last record attempt found them.</p>
      <div className="grb-data-table-scroll"><table className="grb-table grb-status-table" aria-label="Pricing gates"><thead><tr><th>Gate</th><th>State</th><th>Detail</th><th>As of</th></tr></thead><tbody>
        {report.gates.map(gate => <tr key={gate.id}><td><b>{gate.name}</b><br /><small>{gate.what}</small></td><td><span className={`grb-badge${gate.state === "pass" ? "" : " is-muted"}`}>{GATE_LABEL[gate.state]}</span></td><td>{gate.detail ?? "—"}</td><td>{utc(gate.asOf)}{gate.current ? "" : gate.asOf ? " (stale)" : ""}</td></tr>)}
      </tbody></table></div>
    </details>

    <details id="jobs" className="bg-fold bg-ops"><summary><h2 id="status-jobs">Scheduled jobs</h2><span className="bg-fold-tag">{liveJobs} of {report.crons.length} live</span></summary>
      <p>Each scheduled run leaves a heartbeat: when it finished and what it did.</p>
      <div className="grb-data-table-scroll"><table className="grb-table grb-status-table" aria-label="Scheduled jobs"><thead><tr><th>Job</th><th>State</th><th>Last run</th><th>What it did</th></tr></thead><tbody>
        {report.crons.map(cron => <tr key={cron.job}><td><b>{cron.job}</b> <code>{cron.cron}</code><br /><small>{cron.what}</small></td><td><Badge state={cron.state} /></td><td>{cron.lastRunAt ? <>{utc(cron.lastRunAt)}, {span(cron.ageSeconds)} ago</> : "—"}</td><td>{cron.outcome ?? cron.reason}{cron.outcome && cron.reason ? ` ${cron.reason}` : ""}</td></tr>)}
      </tbody></table></div>
    </details>

    <details id="settlement" className="bg-fold bg-ops"><summary><h2 id="status-settlement">Settlement on {settlement.chain.name}</h2><span className="bg-fold-tag">{LABEL[settlement.rpc.state]}</span></summary>
      <div className="grb-data-table-scroll"><table className="grb-table grb-status-table" aria-label="Settlement connectivity"><thead><tr><th>Part</th><th>State</th><th>Detail</th></tr></thead><tbody>
        <tr><td><b>{settlement.chain.name} RPC</b><br /><small>Chain {settlement.chain.chainId}; {settlement.rpc.custom ? "a configured private RPC first, then public RPCs" : "public RPCs"}.</small></td><td><Badge state={settlement.rpc.state} /></td><td>{settlement.rpc.state === "live" ? <>Block {Number(settlement.rpc.blockNumber).toLocaleString("en-US")}{settlement.rpc.host ? <>, answered by {settlement.rpc.host}</> : null}, checked {utc(settlement.rpc.checkedAt)}.</> : settlement.rpc.reason}</td></tr>
        <tr><td><b>Settlement relayer</b><br /><small>The only component that signs NAV records.</small></td><td><Badge state={settlement.relayer.state} /></td><td>{settlement.relayer.state === "live" ? <>Ready{settlement.relayer.signerConfigured === false ? ", but it reports no signing key" : ""}, checked {utc(settlement.relayer.checkedAt)}.</> : settlement.relayer.reason}</td></tr>
        <tr><td><b>Settlements sent</b><br /><small>This server’s log of what it sent to the relayer.</small></td><td><Badge state={settlement.log.state} /></td><td>{settlement.log.last ? <>Last: {settlement.log.last.action} {settlement.log.last.status} at {utc(settlement.log.last.at)}{settlement.log.last.error ? ` (${settlement.log.last.error})` : ""}. {settlement.log.pending} awaiting the relayer.</> : settlement.log.reason}</td></tr>
        <tr><td><b>Engine database</b></td><td><Badge state={report.database.state} /></td><td>{report.database.reason ?? "Read for this page."}</td></tr>
      </tbody></table></div>
      <p>Prices are read from {report.pricing.chain.name} (chain {report.pricing.chain.chainId}) over {report.pricing.rpc}.{report.pricing.feedSource ? <> The last attempt’s feeds were served by {report.pricing.feedSource.hosts.join(" and ")}{report.pricing.feedSource.fallback ? " (a fallback)" : ""}{report.pricing.feedSource.crossCheck ? `, read again from ${report.pricing.feedSource.crossCheck.host}: ${report.pricing.feedSource.crossCheck.agrees ? "the same" : "different"}` : ""}.</> : null}</p>
    </details>

    <details id="deployment" className="bg-fold bg-ops"><summary><h2 id="status-deployment">Deployed contracts</h2><span className="bg-fold-tag">{pins} of {pinTotal} pinned</span></summary>
      {([["Base Sepolia", "sepolia", deployment.baseSepolia], ["Base mainnet (read-only price contracts)", "mainnet", deployment.baseMainnet]] as const).map(([title, chain, set]) => <div key={chain}>
        <h3>{title}: {set.filled} of {set.total} pinned <Badge state={set.state} /></h3>
        {set.reason && <p className="grb-base-state">{set.reason}</p>}
        <div className="grb-data-table-scroll"><table className="grb-table grb-status-table" aria-label={`${title} pins`}><thead><tr><th>Pin</th><th>Contract</th><th>Address</th></tr></thead><tbody>
          {set.pins.map(pin => <tr key={pin.name}><td><code>{pin.name}</code></td><td>{pin.contract}</td><td>{pin.address ? <a className="grb-inline-link" href={explorer(chain, `address/${pin.address}`)} target="_blank" rel="noreferrer">{pin.address}</a> : "Not deployed"}</td></tr>)}
        </tbody></table></div>
      </div>)}
      <p>Switches of this build: one-click basket buy {report.features.oneClickBuy ? "enabled" : "not enabled"}; gas sponsorship {report.features.gasSponsorship ? "configured" : "not configured"}; Builder Code {report.features.builderCode ? "set" : "not set"}.</p>
    </details>

    <section id="api" aria-labelledby="status-api"><h2 id="status-api">The same as JSON</h2>
      <p><a className="grb-inline-link" href="/api/v1/status" target="_blank" rel="noreferrer">GET /api/v1/status</a> serves everything on this page: no key, no cookies, CORS open to every origin. It names no key, token or RPC address.</p>
    </section>
  </>;
}

type Tone = "live" | "stale" | "off" | "block";
const TONE: Record<State, Tone> = { live: "live", stale: "stale", unavailable: "off" };
const ago = (seconds: number | null) => seconds === null ? "" : seconds < 90 ? `${seconds}s ago` : seconds < 5400 ? `${Math.round(seconds / 60)}m ago` : seconds < 172_800 ? `${Math.round(seconds / 3600)}h ago` : `${Math.round(seconds / 86_400)}d ago`;
const shortUtc = (iso: string | null) => utc(iso).replace(/ \d{4},/, ",");

/** Each part of the system as one light: green live, amber stale or warned, red blocked, grey unavailable. */
function Signals({ report }: { report: StatusReport }) {
  const { nav, cycle, session, settlement, deployment, database, gates, crons } = report;
  const passed = gates.filter(gate => gate.state === "pass").length;
  const blocked = gates.some(gate => gate.state === "block");
  const liveJobs = crons.filter(cron => cron.state === "live").length;
  const pins = deployment.baseSepolia.filled + deployment.baseMainnet.filled, total = deployment.baseSepolia.total + deployment.baseMainnet.total;
  const lights: { id: string; name: string; tone: Tone; value: string; href: string }[] = [
    { id: "nav", name: "NAV record", tone: TONE[nav.state], value: nav.effectiveAt ? `${dollars(nav.perShareMicros)} · ${ago(nav.ageSeconds)}` : "None", href: "#now" },
    { id: "session", name: "US session", tone: session.open ? "live" : "stale", value: session.open ? "Open" : session.nextOpenAt ? `Opens ${shortUtc(session.nextOpenAt)}` : "Closed", href: "#now" },
    // While the market is closed the session gate holds every record back by design: paused, not broken.
    { id: "gates", name: "Pricing gates", tone: !session.open ? "stale" : blocked ? "block" : passed === gates.length ? "live" : "stale", value: !session.open ? "Paused · market closed" : `${passed} of ${gates.length} pass`, href: "#gates" },
    { id: "cycle", name: "Record job", tone: TONE[cycle.state], value: cycle.evaluatedAt ? ago(cycle.ageSeconds) : "Not run", href: "#now" },
    { id: "jobs", name: "Scheduled jobs", tone: liveJobs === crons.length ? "live" : liveJobs === 0 ? "off" : "stale", value: `${liveJobs} of ${crons.length} live`, href: "#jobs" },
    { id: "rpc", name: `${settlement.chain.name} RPC`, tone: TONE[settlement.rpc.state], value: settlement.rpc.blockNumber ? `Block ${Number(settlement.rpc.blockNumber).toLocaleString("en-US")}` : "No answer", href: "#settlement" },
    { id: "relayer", name: "Relayer", tone: TONE[settlement.relayer.state], value: settlement.relayer.state === "live" ? "Ready" : settlement.relayer.configured ? "Not ready" : "Not configured", href: "#settlement" },
    { id: "database", name: "Database", tone: TONE[database.state], value: database.state === "live" ? "Read" : "Unread", href: "#settlement" },
    { id: "contracts", name: "Contracts", tone: pins === total ? "live" : "stale", value: `${pins} of ${total} pinned`, href: "#deployment" },
  ];
  const word: Record<Tone, string> = { live: "Live", stale: "Stale", off: "Unavailable", block: "Blocked" };
  // One line says whether anything needs attention; the nine signals sit under it as a quiet strip.
  const down = lights.filter(light => light.tone === "off" || light.tone === "block").length;
  const waiting = lights.filter(light => light.tone === "stale").length;
  const headline = down ? `${down} of ${lights.length} need attention` : waiting && session.open ? `${waiting} of ${lights.length} are stale` : "All systems working";
  return <section className="bg-signals-bar">
    <p className="bg-signals-head" role="status"><i className={`bg-signal is-${down ? "block" : waiting && session.open ? "stale" : "live"}`} aria-hidden="true" /><b>{headline}</b><span>{lights.length - down - waiting} live{waiting ? ` · ${waiting} ${session.open ? "stale" : "paused until the market opens"}` : ""}</span></p>
    <ul className="bg-signals is-compact" aria-label="Signals">{lights.map((light, index) => <li key={light.id} style={{ animationDelay: `${(0.04 * index).toFixed(2)}s` }}>
    <a href={light.href} onClick={event => {
      // Opens the details and the part this signal is about, then scrolls there without a navigation.
      for (const id of ["status-details", light.href.slice(1)]) { const details = document.getElementById(id); if (details instanceof HTMLDetailsElement) details.open = true; }
      const target = document.getElementById(light.href.slice(1));
      if (target) { event.preventDefault(); target.scrollIntoView({ behavior: "smooth", block: "start" }); }
    }} aria-label={`${light.name}: ${word[light.tone]}. ${light.value}`}><i className={`bg-signal is-${light.tone}`} aria-hidden="true" /><b>{light.name}</b><span>{light.value}</span></a>
  </li>)}</ul>
  </section>;
}

/** The pages that show the working, as tiles. */
const VERIFY = [
  { href: "/products/mag7/transparency", name: "Transparency", line: "M14 40 L32 52 L60 20 M70 36 H106", guide: "M70 22 H106 M70 50 H96" },
  { href: "/weekend", name: "Weekend record", line: "M12 44 C30 44 34 22 50 22 L74 22 C88 22 92 44 108 44", guide: "M50 8 V58 M74 8 V58" },
  { href: "/methodology", name: "Methodology", line: "M16 50 L40 30 L62 40 L104 14", guide: "M16 54 H104" },
  { href: "/limitations", name: "Risks", line: "M60 12 L104 54 H16 Z", guide: "M60 28 V40 M60 46 V48" },
  { href: "/permissions", name: "Permissions", line: "M42 30 V22 a18 18 0 0 1 36 0 V30 M34 30 H86 V56 H34 Z", guide: "M60 40 V46" },
];

export function StatusPage({ initial }: { initial: StatusReport }) {
  const [report, setReport] = useState(initial);
  const [refreshFailedAt, setRefreshFailedAt] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    const read = async () => {
      try {
        const response = await fetch("/api/v1/status", { cache: "no-store" });
        if (!response.ok) throw new Error(String(response.status));
        const next = await response.json() as StatusReport;
        if (alive) { setReport(next); setRefreshFailedAt(null); }
      } catch {
        if (alive) setRefreshFailedAt(new Date().toISOString());
      }
    };
    const timer = setInterval(read, REFRESH_MS);
    return () => { alive = false; clearInterval(timer); };
  }, []);
  return <ProductShell section="verify"><div className="bg-status">
    <header className="bg-status-head"><h1 className="bg-earn-title">Status</h1><span className={refreshFailedAt ? "is-stale" : undefined}><i aria-hidden="true" />{refreshFailedAt ? `Stale · as of ${shortUtc(report.generatedAt)}` : `As of ${shortUtc(report.generatedAt)} · every ${REFRESH_MS / 1000}s`}</span></header>
    <Signals report={report} />
    <section className="bg-products bg-verify" aria-labelledby="status-verify"><div className="bg-group"><h2 id="status-verify">Check it yourself</h2><div className="bg-tiles">{VERIFY.map((page, index) => <Link prefetch={false} key={page.href} href={page.href} className="bg-tile" style={{ animationDelay: `${(0.1 + 0.05 * index).toFixed(2)}s` }}>
      <svg viewBox="0 0 120 64" aria-hidden="true"><path className="bg-tile-guide" d={page.guide} /><path className="bg-tile-line" pathLength={1} d={page.line} /></svg>
      <span className="bg-tile-name">{page.name}</span>
    </Link>)}</div></div></section>
    <details id="status-details" className="bg-card bg-status-details"><summary>Details</summary><article className="grb-document"><StatusPanels report={report} refreshFailedAt={refreshFailedAt} /></article></details>
  </div></ProductShell>;
}
