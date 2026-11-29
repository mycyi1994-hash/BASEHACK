"use client";

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { eligibilityOf, type Eligibility } from "@/lib/geoblock";
import { readAttestation, transactState, writeAttestation, type TransactState } from "@/lib/attestation";

/** What the server tells the page about this visitor and this deployment (GET /api/eligibility). */
export type ClientConfig = {
  /** Null while it is read. */
  eligibility: Eligibility | null;
  /** The ERC-8021 Builder Code suffix the wallet flows append, or null when none is configured. */
  builderDataSuffix: `0x${string}` | null;
  /** Whether gas on Base Sepolia can be sponsored (the Worker has a paymaster configured); false until read. */
  paymaster: boolean;
  /** The one-click basket buy on Base mainnet and its caps: on only when the Worker's var says so. */
  oneClick: OneClickConfig;
  /** Wallets that attested on this page (also kept in localStorage). */
  attested: ReadonlySet<string>;
  attest: (address: string) => void;
};

export type OneClickConfig = { enabled: boolean; maxOrderUsd: number; dailyUsd: number; maxSlippageBps: number };
export const ONE_CLICK_OFF: OneClickConfig = { enabled: false, maxOrderUsd: 25, dailyUsd: 50, maxSlippageBps: 50 };

/**
 * The one-click settings the server rendered the page with (app/layout.tsx reads the Worker's vars),
 * so the first paint already says whether buying is on instead of showing "not enabled" until
 * GET /api/eligibility answers. Outside the layout (a test, a story) it is off.
 */
const ServerOneClick = createContext<OneClickConfig>(ONE_CLICK_OFF);

/**
 * Pages that exist only in some builds (/status and /permissions): the layout says which route files
 * this build has, and the navigation links to those only. Outside the layout, none.
 */
export type OptionalRoutes = { status: boolean; permissions: boolean };
const NO_OPTIONAL_ROUTES: OptionalRoutes = { status: false, permissions: false };
const ServerRoutes = createContext<OptionalRoutes>(NO_OPTIONAL_ROUTES);
export const useOptionalRoutes = () => useContext(ServerRoutes);

export function ServerConfigProvider({ oneClick, routes = NO_OPTIONAL_ROUTES, children }: { oneClick: OneClickConfig; routes?: OptionalRoutes; children: ReactNode }) {
  return <ServerOneClick.Provider value={oneClick}><ServerRoutes.Provider value={routes}>{children}</ServerRoutes.Provider></ServerOneClick.Provider>;
}

const Context = createContext<ClientConfig>({ eligibility: null, builderDataSuffix: null, paymaster: false, oneClick: ONE_CLICK_OFF, attested: new Set(), attest: () => {} });
const storage = () => { try { return window.localStorage; } catch { return null; } };

/**
 * What sendFromWallet checks right before a wallet is asked to sign: the same rule as the panels, so a
 * control that slipped past a gate still cannot send.
 */
let current: { eligibility: Eligibility | null; attested: ReadonlySet<string>; suffix: `0x${string}` | null; paymaster: boolean } = { eligibility: null, attested: new Set(), suffix: null, paymaster: false };
/** The Builder Code suffix sendFromWallet appends; null until read or when none is configured. */
export const currentBuilderSuffix = () => current.suffix;
/** Whether the Worker offers gas sponsorship on Base Sepolia (a paymaster is configured). */
export const currentPaymasterOffered = () => current.paymaster;

const tickets = new Map<string, Promise<string | null>>();
/**
 * The paymaster URL a wallet is given for `address` (POST /api/paymaster-ticket: the Worker checks the
 * geoblock and the attestation, and signs a ticket for this wallet and day into the URL), or null when
 * no paymaster is offered or the ticket is refused. The CDP paymaster URL itself never reaches the page.
 */
export function currentPaymasterUrl(address: string): Promise<string | null> {
  if (!current.paymaster || walletMayTransact(address) !== "ready") return Promise.resolve(null);
  const key = `${address.toLowerCase()}:${new Date().toISOString().slice(0, 10)}`;
  let ticket = tickets.get(key);
  if (!ticket) {
    ticket = fetch("/api/paymaster-ticket", { method: "POST", headers: { "Content-Type": "application/json", "x-grabit-attested": "1" }, body: JSON.stringify({ address, attested: true }) })
      .then(response => response.ok ? response.json() as Promise<{ url?: unknown }> : null)
      .then(body => typeof body?.url === "string" && body.url.startsWith(`${window.location.origin}/api/paymaster/`) ? body.url : null)
      .catch(() => null);
    ticket.then(url => { if (!url) tickets.delete(key); });
    tickets.set(key, ticket);
  }
  return ticket;
}
export function walletMayTransact(address: string): TransactState {
  return transactState(current.eligibility, current.attested.has(address.toLowerCase()) || readAttestation(storage(), address));
}

/** The one-click settings from the eligibility answer; anything malformed reads as off. */
function oneClickOf(value: unknown): OneClickConfig {
  const record = (value ?? {}) as Partial<Record<keyof OneClickConfig, unknown>>;
  const positive = (entry: unknown, fallback: number) => typeof entry === "number" && Number.isFinite(entry) && entry > 0 ? entry : fallback;
  return { enabled: record.enabled === true, maxOrderUsd: positive(record.maxOrderUsd, ONE_CLICK_OFF.maxOrderUsd), dailyUsd: positive(record.dailyUsd, ONE_CLICK_OFF.dailyUsd), maxSlippageBps: positive(record.maxSlippageBps, ONE_CLICK_OFF.maxSlippageBps) };
}

const suffixOf = (value: unknown): `0x${string}` | null => typeof value === "string" && /^0x([0-9a-f]{2})+$/i.test(value) ? value as `0x${string}` : null;

export function ClientConfigProvider({ children }: { children: ReactNode }) {
  const [eligibility, setEligibility] = useState<Eligibility | null>(null);
  const [builderDataSuffix, setSuffix] = useState<`0x${string}` | null>(null);
  const [paymaster, setPaymaster] = useState(false);
  const [oneClick, setOneClick] = useState<OneClickConfig>(useContext(ServerOneClick));
  const [attested, setAttested] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    let alive = true;
    fetch("/api/eligibility", { cache: "no-store" })
      .then(response => response.ok ? response.json() : Promise.reject(new Error(String(response.status))))
      .then((body: Eligibility & { builderDataSuffix?: unknown; paymaster?: unknown; oneClick?: unknown }) => {
        if (!alive) return;
        setEligibility(["allowed", "blocked", "unknown"].includes(body.status) ? body : eligibilityOf(null));
        setSuffix(suffixOf(body.builderDataSuffix));
        setPaymaster(body.paymaster === true);
        setOneClick(oneClickOf(body.oneClick));
      })
      // Unread, the visitor counts as of unknown country; the Worker still enforces the geoblock.
      .catch(() => { if (alive) setEligibility(eligibilityOf(null)); });
    return () => { alive = false; };
  }, []);
  const attest = useCallback((address: string) => {
    writeAttestation(storage(), address);
    setAttested(previous => new Set([...previous, address.toLowerCase()]));
  }, []);
  useEffect(() => { current = { eligibility, attested, suffix: builderDataSuffix, paymaster }; }, [eligibility, attested, builderDataSuffix, paymaster]);
  return <Context.Provider value={{ eligibility, builderDataSuffix, paymaster, oneClick, attested, attest }}>{children}</Context.Provider>;
}

export function useClientConfig(): ClientConfig {
  return useContext(Context);
}

/** What the connected wallet may do now; "attest" until it has given the attestation. */
export function useTransactState(address: string): TransactState {
  const { eligibility, attested } = useClientConfig();
  const [stored, setStored] = useState<{ address: string; value: boolean } | null>(null);
  useEffect(() => {
    let alive = true;
    queueMicrotask(() => { if (alive) setStored({ address, value: readAttestation(storage(), address) }); });
    return () => { alive = false; };
  }, [address]);
  const remembered = stored?.address === address && stored.value;
  return transactState(eligibility, Boolean(address) && (attested.has(address.toLowerCase()) || remembered));
}
