import Link from "next/link";
import { Icon } from "./Icons";
import { PageGuide } from "./ProductShell";
import { CoveredCallsTab } from "./CoveredCalls";
import { CashSecuredPutsTab } from "./CashSecuredPuts";

export type OptionsTab = "calls" | "puts";

const TABS: Array<{ tab: OptionsTab; href: string; label: string }> = [
  { tab: "calls", href: "/options", label: "Covered calls" },
  { tab: "puts", href: "/options/puts", label: "Cash-secured puts" },
];

/**
 * The options desk on MAG7: one page, two desks with the same weekly epochs, on-chain Black–Scholes,
 * settlement on the first NAV record at or after expiry and no administrator. Calls are written on
 * deposited MAG7 (contracts/GrabitCallDesk.sol), puts against demo-dollar collateral
 * (contracts/GrabitPutDesk.sol). Each tab is its own address, so it works without script.
 */
export function OptionsScreen({ tab, callsDeployed, putsDeployed }: { tab: OptionsTab; callsDeployed: boolean; putsDeployed: boolean }) {
  return <>
    <div className="grb-page-heading"><div><h1>Options</h1><p>{tab === "calls"
      ? "Deposit MAG7 for a week and receive the premium of a call sold on it, or buy that call with demo dollars. Neither has any value."
      : "Deposit demo dollars for a week and receive the premium of a put sold against them, or buy that put to cover a fall in MAG7. Neither has any value."}</p></div>
      <div className="grb-page-actions"><Link prefetch={false} className="grb-pill" href="/products/mag7#investment"><Icon name="wallet" size={15} />{tab === "calls" ? "Get MAG7" : "Get demo dollars"}</Link></div></div>
    <nav className="grb-options-tabs" aria-label="Options desk">
      {TABS.map(item => <Link prefetch={false} key={item.tab} href={item.href} aria-current={item.tab === tab ? "page" : undefined}>{item.label}</Link>)}
    </nav>
    <PageGuide />
    {tab === "calls" ? <CoveredCallsTab deployed={callsDeployed} /> : <CashSecuredPutsTab deployed={putsDeployed} />}
  </>;
}
