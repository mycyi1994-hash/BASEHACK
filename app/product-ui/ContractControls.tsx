"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { FUND_DEPLOYMENT, fundRpc } from "@/lib/stocks/fund";
import { knownAddresses, readControls, type ContractControl } from "@/lib/stocks/permissions";
import { Icon } from "./Icons";
import { useNavDelay } from "./NavDelay";

// Who can do what to each MAG7 contract, read by this browser from Base Sepolia, so a customer
// does not have to take the page's word for it.

const short = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`;
const addressUrl = (address: string) => `${FUND_DEPLOYMENT.explorerUrl}/address/${address}`;

function Holder({ holder }: { holder: string | null }) {
  if (!holder) return <>None</>;
  return <a className="grb-inline-tx" href={addressUrl(holder)} target="_blank" rel="noreferrer">{knownAddresses()[holder] ?? short(holder)}<Icon name="external" size={12} /><span className="grb-sr-only"> (opens in a new tab)</span></a>;
}

export default function ContractControls() {
  const delay = useNavDelay();
  const [controls, setControls] = useState<ContractControl[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void readControls(fundRpc({ signal: controller.signal })).then(setControls).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, []);
  const paused = controls?.filter(control => control.paused).map(control => control.name) ?? [];
  return <section className="grb-proof-history grb-controls" id="proof-controls" aria-labelledby="controls-title">
    <header className="grb-section-heading"><h2 id="controls-title">Who controls the contracts</h2><span>{failed ? "Base Sepolia could not be read" : controls ? "Read from Base Sepolia by your browser" : "Reading Base Sepolia…"}</span></header>
    <p className="grb-caption">No one can issue MAG7 except by investing at the recorded NAV, and no one can move a holder’s MAG7. {controls && (paused.length ? `Paused now: ${paused.join(", ")}.` : delay ? "No contract is paused; orders and new loans wait only for the next NAV record." : "Nothing is paused now.")} Every contract, deployed or not, with what backs each line: <Link prefetch={false} href="/permissions">Who can do what</Link>.</p>
    <div className="grb-data-table-scroll"><table className="grb-table"><thead><tr><th>Contract</th><th>Roles</th><th>Status</th><th>What the roles can and cannot do</th></tr></thead><tbody>
      {(controls ?? []).map(control => <tr key={control.address}>
        <th scope="row"><a className="grb-inline-tx" href={addressUrl(control.address)} target="_blank" rel="noreferrer">{control.name}<Icon name="external" size={12} /><span className="grb-sr-only"> (opens in a new tab)</span></a></th>
        <td>{control.roles.length ? control.roles.map(role => <div key={role.label}>{role.label}: <Holder holder={role.holder} /></div>) : "No administrator"}</td>
        <td>{!control.pausable ? "Cannot be paused" : control.paused === null ? "Not read" : control.paused ? <b>Paused</b> : "Active"}</td>
        <td><p>{control.can}</p><p><b>Cannot:</b> {control.cannot}</p></td>
      </tr>)}
    </tbody></table>{!controls && <p className="grb-caption">{failed ? "Reload the page in a moment, or read each contract on Basescan." : "Loading…"}</p>}</div>
  </section>;
}
