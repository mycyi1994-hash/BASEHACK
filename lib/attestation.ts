/**
 * The one-time attestation a wallet gives before its first transaction here ("I am not a U.S. person
 * and I am not in the United States"), kept in localStorage per wallet address. A convenience that
 * keeps an honest visitor from transacting by mistake, not a security control: the Worker's US
 * geoblock (lib/geoblock.ts) is what closes the transacting paths.
 */
import type { Eligibility } from "./geoblock";

export const ATTESTATION_KEY_PREFIX = "grabit-attestation:";
const keyOf = (address: string) => `${ATTESTATION_KEY_PREFIX}${address.toLowerCase()}`;

export function readAttestation(storage: Pick<Storage, "getItem"> | null | undefined, address: string): boolean {
  if (!address) return false;
  try { return storage?.getItem(keyOf(address)) === "1"; } catch { return false; }
}

/** Remembers the attestation; returns false when storage refuses (it then lasts for this page only). */
export function writeAttestation(storage: Pick<Storage, "setItem"> | null | undefined, address: string): boolean {
  try { storage?.setItem(keyOf(address), "1"); return Boolean(storage); } catch { return false; }
}

export type TransactState = "checking" | "blocked" | "attest" | "ready";

/** What a wallet may do now: wait for the eligibility read, nothing, attest first, or transact. */
export function transactState(eligibility: Eligibility | null, attested: boolean): TransactState {
  if (!eligibility) return "checking";
  if (!eligibility.canTransact) return "blocked";
  return eligibility.attestationRequired && !attested ? "attest" : "ready";
}
