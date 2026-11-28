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
  /** Wallets that attested on this page (also kept in localStorage). */
  attested: ReadonlySet<string>;
  attest: (address: string) => void;
};

const Context = createContext<ClientConfig>({ eligibility: null, builderDataSuffix: null, attested: new Set(), attest: () => {} });
const storage = () => { try { return window.localStorage; } catch { return null; } };

/**
 * What sendFromWallet checks right before a wallet is asked to sign: the same rule as the panels, so a
 * control that slipped past a gate still cannot send.
 */
let current: { eligibility: Eligibility | null; attested: ReadonlySet<string>; suffix: `0x${string}` | null } = { eligibility: null, attested: new Set(), suffix: null };
/** The Builder Code suffix sendFromWallet appends; null until read or when none is configured. */
export const currentBuilderSuffix = () => current.suffix;
export function walletMayTransact(address: string): TransactState {
  return transactState(current.eligibility, current.attested.has(address.toLowerCase()) || readAttestation(storage(), address));
}

const suffixOf = (value: unknown): `0x${string}` | null => typeof value === "string" && /^0x([0-9a-f]{2})+$/i.test(value) ? value as `0x${string}` : null;

export function ClientConfigProvider({ children }: { children: ReactNode }) {
  const [eligibility, setEligibility] = useState<Eligibility | null>(null);
  const [builderDataSuffix, setSuffix] = useState<`0x${string}` | null>(null);
  const [attested, setAttested] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    let alive = true;
    fetch("/api/eligibility", { cache: "no-store" })
      .then(response => response.ok ? response.json() : Promise.reject(new Error(String(response.status))))
      .then((body: Eligibility & { builderDataSuffix?: unknown }) => {
        if (!alive) return;
        setEligibility(["allowed", "blocked", "unknown"].includes(body.status) ? body : eligibilityOf(null));
        setSuffix(suffixOf(body.builderDataSuffix));
      })
      // Unread, the visitor counts as of unknown country; the Worker still enforces the geoblock.
      .catch(() => { if (alive) setEligibility(eligibilityOf(null)); });
    return () => { alive = false; };
  }, []);
  const attest = useCallback((address: string) => {
    writeAttestation(storage(), address);
    setAttested(previous => new Set([...previous, address.toLowerCase()]));
  }, []);
  useEffect(() => { current = { eligibility, attested, suffix: builderDataSuffix }; }, [eligibility, attested, builderDataSuffix]);
  return <Context.Provider value={{ eligibility, builderDataSuffix, attested, attest }}>{children}</Context.Provider>;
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
