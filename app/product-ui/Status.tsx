"use client";

import { useEffect, useState, type ReactNode } from "react";
import { DEFAULT_SETTLEMENT_CHAIN } from "@/lib/chains";
import { BASE_MAINNET } from "@/lib/stocks/constituents";
import type { GateReport, State, StatusReport } from "@/lib/status";
import { span, utc } from "@/lib/status-format";
import { DocumentBar, DocumentMenu } from "./DocumentMenu";
import { ProductShell } from "./ProductShell";

// /status: whether the system is alive right now. The page arrives rendered from the server's own
// read (lib/status.ts) and reads GET /api/v1/status again every 30 seconds. Every part is LIVE, STALE
// with the time it is from, or UNAVAILABLE with the reason; while nothing is deployed it says so.

const LABEL: Record<State, string> = { live: "LIVE", stale: "STALE", unavailable: "UNAVAILABLE" };
const GATE_LABEL: Record<GateReport["state"], string> = { pass: "PASS", block: "BLOCK", warn: "WARNING", not_checked: "NOT CHECKED" };
const REFRESH_MS = 30_000;

const dollars = (micros: string | null) => micros === null ? "—" : `$${(Number(BigInt(micros) / 100n) / 10_000).toFixed(4)}`;
const short = (hash: string) => `${hash.slice(0, 10)}…${hash.slice(-6)}`;

function Badge({ state }: { state: State }) {
  return <span className={`grb-badge${state === "live" ? "" : " is-muted"}`}>{LABEL[state]}</span>;
}

function Tile({ title, state, children }: { title: string; state: State; children: ReactNode }) {
  return <article className="grb-base-item" aria-label={title}><header><div><h3>{title}</h3></div><Badge state={state} /></header>{children}</article>;
}

export function StatusPanels({ report, refreshFailedAt }: { report: StatusReport; refreshFailedAt: string | null }) {
  const { nav, cycle, session, version, settlement, deployment } = report;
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
              {cycle.blockers.length > 0 && <ul>{cycle.blockers.map(text => <li key={text}>{text}</li>)}</ul>}
              {cycle.warnings.length > 0 && <p>Warnings: {cycle.warnings.join(" ")}</p>}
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

    <section id="gates" aria-labelledby="status-gates"><h2 id="status-gates">Pricing gates</h2>
      <p>A NAV is recorded only when every gate passes. The session is computed now; the others are as the last record attempt found them.</p>
      <div className="grb-data-table-scroll"><table className="grb-table grb-status-table" aria-label="Pricing gates"><thead><tr><th>Gate</th><th>State</th><th>Detail</th><th>As of</th></tr></thead><tbody>
        {report.gates.map(gate => <tr key={gate.id}><td><b>{gate.name}</b><br /><small>{gate.what}</small></td><td><span className={`grb-badge${gate.state === "pass" ? "" : " is-muted"}`}>{GATE_LABEL[gate.state]}</span></td><td>{gate.detail ?? "—"}</td><td>{utc(gate.asOf)}{gate.current ? "" : gate.asOf ? " (stale)" : ""}</td></tr>)}
      </tbody></table></div>
    </section>

    <section id="jobs" aria-labelledby="status-jobs"><h2 id="status-jobs">Scheduled jobs</h2>
      <p>Each scheduled run leaves a heartbeat: when it finished and what it did.</p>
      <div className="grb-data-table-scroll"><table className="grb-table grb-status-table" aria-label="Scheduled jobs"><thead><tr><th>Job</th><th>State</th><th>Last run</th><th>What it did</th></tr></thead><tbody>
        {report.crons.map(cron => <tr key={cron.job}><td><b>{cron.job}</b> <code>{cron.cron}</code><br /><small>{cron.what}</small></td><td><Badge state={cron.state} /></td><td>{cron.lastRunAt ? <>{utc(cron.lastRunAt)}, {span(cron.ageSeconds)} ago</> : "—"}</td><td>{cron.outcome ?? cron.reason}{cron.outcome && cron.reason ? ` ${cron.reason}` : ""}</td></tr>)}
      </tbody></table></div>
    </section>

    <section id="settlement" aria-labelledby="status-settlement"><h2 id="status-settlement">Settlement on {settlement.chain.name}</h2>
      <div className="grb-data-table-scroll"><table className="grb-table grb-status-table" aria-label="Settlement connectivity"><thead><tr><th>Part</th><th>State</th><th>Detail</th></tr></thead><tbody>
        <tr><td><b>{settlement.chain.name} RPC</b><br /><small>Chain {settlement.chain.chainId}; {settlement.rpc.custom ? "a configured private RPC first, then public RPCs" : "public RPCs"}.</small></td><td><Badge state={settlement.rpc.state} /></td><td>{settlement.rpc.state === "live" ? <>Block {Number(settlement.rpc.blockNumber).toLocaleString("en-US")}{settlement.rpc.host ? <>, answered by {settlement.rpc.host}</> : null}, checked {utc(settlement.rpc.checkedAt)}.</> : settlement.rpc.reason}</td></tr>
        <tr><td><b>Settlement relayer</b><br /><small>The only component that signs NAV records.</small></td><td><Badge state={settlement.relayer.state} /></td><td>{settlement.relayer.state === "live" ? <>Ready{settlement.relayer.signerConfigured === false ? ", but it reports no signing key" : ""}, checked {utc(settlement.relayer.checkedAt)}.</> : settlement.relayer.reason}</td></tr>
        <tr><td><b>Settlements sent</b><br /><small>This server’s log of what it sent to the relayer.</small></td><td><Badge state={settlement.log.state} /></td><td>{settlement.log.last ? <>Last: {settlement.log.last.action} {settlement.log.last.status} at {utc(settlement.log.last.at)}{settlement.log.last.error ? ` (${settlement.log.last.error})` : ""}. {settlement.log.pending} awaiting the relayer.</> : settlement.log.reason}</td></tr>
        <tr><td><b>Engine database</b></td><td><Badge state={report.database.state} /></td><td>{report.database.reason ?? "Read for this page."}</td></tr>
      </tbody></table></div>
      <p>Prices are read from {report.pricing.chain.name} (chain {report.pricing.chain.chainId}) over {report.pricing.rpc}.{report.pricing.feedSource ? <> The last attempt’s feeds were served by {report.pricing.feedSource.hosts.join(" and ")}{report.pricing.feedSource.fallback ? " (a fallback)" : ""}{report.pricing.feedSource.crossCheck ? `, read again from ${report.pricing.feedSource.crossCheck.host}: ${report.pricing.feedSource.crossCheck.agrees ? "the same" : "different"}` : ""}.</> : null}</p>
    </section>

    <section id="deployment" aria-labelledby="status-deployment"><h2 id="status-deployment">Deployed contracts</h2>
      {([["Base Sepolia", "sepolia", deployment.baseSepolia], ["Base mainnet (read-only price contracts)", "mainnet", deployment.baseMainnet]] as const).map(([title, chain, set]) => <div key={chain}>
        <h3>{title}: {set.filled} of {set.total} pinned <Badge state={set.state} /></h3>
        {set.reason && <p className="grb-base-state">{set.reason}</p>}
        <div className="grb-data-table-scroll"><table className="grb-table grb-status-table" aria-label={`${title} pins`}><thead><tr><th>Pin</th><th>Contract</th><th>Address</th></tr></thead><tbody>
          {set.pins.map(pin => <tr key={pin.name}><td><code>{pin.name}</code></td><td>{pin.contract}</td><td>{pin.address ? <a className="grb-inline-link" href={explorer(chain, `address/${pin.address}`)} target="_blank" rel="noreferrer">{pin.address}</a> : "Not deployed"}</td></tr>)}
        </tbody></table></div>
      </div>)}
      <p>Switches of this build: one-click basket buy {report.features.oneClickBuy ? "enabled" : "not enabled"}; gas sponsorship {report.features.gasSponsorship ? "configured" : "not configured"}; Builder Code {report.features.builderCode ? "set" : "not set"}.</p>
    </section>

    <section id="api" aria-labelledby="status-api"><h2 id="status-api">The same as JSON</h2>
      <p><a className="grb-inline-link" href="/api/v1/status" target="_blank" rel="noreferrer">GET /api/v1/status</a> serves everything on this page: no key, no cookies, CORS open to every origin. It names no key, token or RPC address.</p>
    </section>
  </>;
}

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
  return <ProductShell><DocumentBar current="status" parent={{ href: "/", label: "Markets" }} />
    <div className="grb-document-layout"><DocumentMenu current="status" />
      <article className="grb-document"><header><h1>Status</h1><p>Whether Basegate is alive right now: the last NAV record, the last attempt and what stopped it, each pricing gate, the scheduled jobs, the connection to Base Sepolia and which contracts are deployed.</p></header>
        <StatusPanels report={report} refreshFailedAt={refreshFailedAt} />
      </article>
    </div>
  </ProductShell>;
}
