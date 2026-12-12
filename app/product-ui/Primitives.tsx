import Link from "next/link";
import { CORE_PRIMITIVES, DEMONSTRATIONS, PRIMITIVES, primitive, primitiveStatus, sourceUrl, type PrimitiveId } from "@/lib/primitives";
import { Icon } from "./Icons";

// The primitives as cards (lib/primitives.ts): what each does in one sentence, its state now from the
// pins in lib/deployment.ts, and where to try it. The Primitives page adds what goes wrong without
// it, the source and the tests that prove it.

const fileName = (path: string) => path.split("/").pop() ?? path;

function Files({ label, paths }: { label: string; paths: readonly string[] }) {
  return <div><dt>{label}</dt><dd>{paths.map(path => <a key={path} href={sourceUrl(path)} target="_blank" rel="noreferrer">{fileName(path)}<Icon name="external" size={12} /><span className="grb-sr-only"> on GitHub (opens in a new tab)</span></a>)}</dd></div>;
}

export function PrimitiveCard({ id, detailed = false }: { id: PrimitiveId; detailed?: boolean }) {
  const item = primitive(id);
  const status = primitiveStatus(id);
  return <article className="grb-primitive" id={detailed ? id : undefined} aria-labelledby={`primitive-${id}`}>
    <header><div><h3 id={`primitive-${id}`}>{item.name}</h3><span className="grb-base-chain">{item.contract} · {item.chain}</span></div><span className={`grb-state is-${status.state}`}>{status.state === "live" ? "LIVE" : "UNAVAILABLE"}</span></header>
    <p>{item.summary}</p>
    {detailed ? <details className="bg-fold bg-fold-inline grb-primitive-more"><summary>Contracts and tests</summary><p className="grb-primitive-without"><b>Without it:</b> {item.without}</p>
    <p className="grb-primitive-status">{status.text}{status.links.map(link => <a key={link.href} className="grb-inline-link" href={link.href} target="_blank" rel="noreferrer">{link.label} <Icon name="external" size={12} /><span className="grb-sr-only"> on Basescan (opens in a new tab)</span></a>)}</p>
    <dl className="grb-primitive-files"><Files label="Source" paths={item.source} /><Files label="Proved by" paths={item.tests} /></dl></details>
    : <p className="grb-primitive-status">{status.text}{status.links.map(link => <a key={link.href} className="grb-inline-link" href={link.href} target="_blank" rel="noreferrer">{link.label} <Icon name="external" size={12} /><span className="grb-sr-only"> on Basescan (opens in a new tab)</span></a>)}</p>}
    <Link prefetch={false} className="grb-inline-link" href={item.tryIt.href}>{item.tryIt.label} <Icon name="arrow" size={14} /></Link>
  </article>;
}

/** The four primitives the home page leads with. */
export function CorePrimitives() {
  return <div className="grb-primitive-grid">{CORE_PRIMITIVES.map(id => <PrimitiveCard key={id} id={id} />)}</div>;
}

/** "Built with them": the product pages, each naming the primitives it demonstrates. */
export function Demonstrations() {
  return <ul className="grb-built-grid">{DEMONSTRATIONS.map(item => <li key={item.href}>
    <Link prefetch={false} href={item.href}><b>{item.name}</b><Icon name="arrow" size={15} /></Link>
    <p>{item.summary}</p>
    <span>Uses {item.uses.map(id => primitive(id).name).join(" and ")}</span>
  </li>)}</ul>;
}

/** /primitives: every primitive with its state, its source and its tests. */
export function PrimitivesScreen() {
  return <>
    <div className="grb-page-heading"><div><h1>Primitives</h1><p>The contracts and rules built for the hours the NAV feeds are frozen, each with its state now, its source and the tests that prove it.</p></div><div className="grb-page-actions"><Link prefetch={false} className="grb-pill" href="/weekend"><Icon name="moon" size={15} />See them over one weekend</Link><Link prefetch={false} className="grb-pill" href="/developers#base"><Icon name="code" size={15} />Read them from a contract</Link></div></div>
    <section aria-labelledby="primitives-all-title"><h2 id="primitives-all-title" className="grb-sr-only">All primitives</h2><div className="grb-primitive-grid is-detailed">{PRIMITIVES.map(item => <PrimitiveCard key={item.id} id={item.id} detailed />)}</div></section>
    <section className="grb-home-block" aria-labelledby="built-title">
      <header className="grb-section-heading"><div><h2 id="built-title">Built with them</h2><p>The product pages are demonstrations of these primitives, on Base Sepolia with demo funds that have no value.</p></div></header>
      <Demonstrations />
    </section>
  </>;
}
