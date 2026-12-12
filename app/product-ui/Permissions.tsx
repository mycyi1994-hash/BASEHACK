"use client";

import { DocFolds } from "./DocFolds";
import Link from "next/link";
import { useEffect, useState } from "react";
import { fundRpc } from "@/lib/stocks/fund";
import { knownAddresses, permissionStates, readPermissions, type PermissionState } from "@/lib/stocks/permissions";
import { PageGuide, ProductShell } from "./ProductShell";
import { DocumentBar, DocumentMenu } from "./DocumentMenu";
import { Icon } from "./Icons";

// Who can do what to each contract. The statements are fixed text from the contracts' source; the
// administrator, publisher, minter and pause flag of each deployed contract are read by this browser
// from Base Sepolia, so a visitor does not have to take the page's word for who holds a key now.

const REPOSITORY = "https://github.com/mycyi1994-hash/BASEHACK";
const short = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`;

function Contract({ state }: { state: PermissionState }) {
  const names = knownAddresses();
  const base = state.explorerUrl?.replace(/\/address\/.*$/, "");
  return <li className="grb-permission" id={`permission-${state.id}`}>
    <h3>{state.name} <small><code>{state.contract}</code> · {state.chain}</small></h3>
    <p className="grb-permission-status">
      {state.status === "not_deployed" ? <b>{state.statusText}.</b> : <>{state.explorerUrl && <a className="grb-inline-tx" href={state.explorerUrl} target="_blank" rel="noreferrer">{short(state.address!)}<Icon name="external" size={12} /><span className="grb-sr-only"> (opens in a new tab)</span></a>} <b>{state.statusText}.</b></>}
      {" "}{state.keys}
    </p>
    {state.status !== "not_deployed" && state.holders.length > 0 && <p className="grb-permission-roles">
      {state.holders.map(role => <span key={role.label}>{role.label}: {role.holder && base
        ? <a className="grb-inline-tx" href={`${base}/address/${role.holder}`} target="_blank" rel="noreferrer">{names[role.holder] ?? short(role.holder)}<Icon name="external" size={12} /><span className="grb-sr-only"> (opens in a new tab)</span></a>
        : "not read"}. </span>)}
    </p>}
    <ul>{state.can.map(line => <li key={line}>{line}</li>)}</ul>
    <p><b>Cannot</b></p>
    <ul>{state.cannot.map(limit => <li key={limit.statement}>{limit.statement} <small>Shown by <a href={`${REPOSITORY}/blob/main/${limit.evidence.file}`} target="_blank" rel="noreferrer"><code>{limit.evidence.file}</code></a>: “{limit.evidence.contains}”.</small></li>)}</ul>
    {state.dependsOn && <p><b>Relies on</b> {state.dependsOn}</p>}
  </li>;
}

export default function PermissionsPage() {
  const [states, setStates] = useState<PermissionState[]>(() => permissionStates());
  const [failed, setFailed] = useState(false);
  const anyDeployed = states.some(state => state.chain === "Base Sepolia" && state.status !== "not_deployed");
  useEffect(() => {
    if (!anyDeployed) return;
    const controller = new AbortController();
    void readPermissions(fundRpc({ signal: controller.signal })).then(setStates).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
    // The pins are compiled in: whether anything is deployed never changes while the page is open.
  }, [anyDeployed]);
  const sepolia = states.filter(state => state.chain === "Base Sepolia");
  const mainnet = states.filter(state => state.chain === "Base");
  const keyless = [...new Set(states.filter(state => state.roles.length === 0).map(state => state.contract))];
  const paused = states.filter(state => state.paused).map(state => state.name);
  return <ProductShell><DocumentBar current="permissions" parent={{ href: "/limitations", label: "Risks & limitations" }} /><PageGuide />
    <div className="grb-document-layout"><DocumentMenu current="permissions" />
      <article className="grb-document grb-permissions"><DocFolds /><header><h1>Who can do what.</h1><p>Every contract, the keys that exist for it, and what each key can and cannot do. Where a contract is deployed, the holders of its keys and its pause state are read from the chain by your browser.</p></header>
        <section><h2>In short</h2>
          <p>The project holds two keys on Base Sepolia. The <b>administrator</b> can pause the fund, the lending market and the NAV registry, name the registry’s publisher and name the demo dollar’s minter. The <b>publisher</b>, the settlement relayer, records the NAV that the fund, the lending market, the options desks and the Uniswap v4 pools price from. The demo dollar’s minter is the MAG7 fund contract, not a key, and Uniswap’s PoolManager has an owner of Uniswap’s own. No key can move anyone’s MAG7 or dUSD, and MAG7 is issued only by investing at the recorded NAV. A wrong NAV record would still be used by every contract that reads it until the registry was paused: these are unaudited demo contracts with demo funds.</p>
          <p>No key exists for {keyless.map((contract, index) => <span key={contract}>{index > 0 && (index === keyless.length - 1 ? " or " : ", ")}<code>{contract}</code></span>)}: no owner, administrator, pause or setter.</p>
          <p>{anyDeployed ? failed ? "Base Sepolia could not be read. Reload the page in a moment, or read each contract on Basescan." : paused.length ? `Paused now: ${paused.join(", ")}.` : "Roles and pause flags below are read from Base Sepolia by your browser." : "Not deployed on Base Sepolia yet: there are no holders or pause flags to read. The statements below are what each key will be able to do, from the contracts’ source."}</p>
        </section>
        <section><h2>On Base Sepolia (demo funds)</h2><ul className="grb-permission-list">{sepolia.map(state => <Contract key={state.id} state={state} />)}</ul></section>
        <section><h2>On Base (read-only price contracts)</h2><p>These hold no funds and have no key. They read NAV feeds and a registry that their own operators control.</p><ul className="grb-permission-list">{mainnet.map(state => <Contract key={state.id} state={state} />)}</ul></section>
        <footer><p>The contracts are unaudited. The same list as data: <a href="/api/v1/permissions"><code>GET /api/v1/permissions</code></a>. The review behind it is <a href={`${REPOSITORY}/blob/main/docs/SECURITY_REVIEW.md`} target="_blank" rel="noreferrer">docs/SECURITY_REVIEW.md</a>.</p><Link prefetch={false} className="grb-button" href="/limitations">Risks &amp; limitations <Icon name="arrow" size={16} /></Link></footer>
      </article></div></ProductShell>;
}
