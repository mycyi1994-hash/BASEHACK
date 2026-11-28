/**
 * Base Builder Codes: attribution of onchain activity to the app, as an ERC-8021 data suffix appended
 * to the end of a transaction's calldata (docs/BASE_PLAN.md §1 has the sources).
 *
 * ERC-8021 schema 0 (canonical code registry), read backwards from the end of the calldata:
 *
 *   codes (ASCII, comma-separated) ∥ codesLength (1 byte) ∥ schemaId 0x00 (1 byte) ∥ ercMarker
 *
 * where ercMarker is 0x8021 repeated eight times (16 bytes). ox's `Attribution.toDataSuffix({ codes })`
 * encodes the same bytes (tests/builder-code.test.mjs checks it). A code (for example `bc_b7k3p9da`)
 * comes from registering the project on the Base Dashboard (Settings → Project Settings → Builder
 * Code); the dashboard can also show it as the encoded suffix, which this accepts as well.
 *
 * `BASE_BUILDER_CODE` (a Worker var, not a secret) holds either; empty means no suffix at all.
 */
import type { TransactionCall } from "./stocks/fund";

export const ERC8021_MARKER = "80218021802180218021802180218021";
const SCHEMA_CANONICAL = "00";

const hexOfAscii = (text: string) => [...text].map(char => char.charCodeAt(0).toString(16).padStart(2, "0")).join("");

/** A code the canonical registry can hold: printable ASCII, no comma (the codes' separator). */
const validCode = (code: string) => /^[\x21-\x2b\x2d-\x7e]+$/.test(code);

/** The schema-0 suffix for one or more codes, or null when a code is unusable or the codes exceed 255 bytes. */
export function encodeBuilderCodes(codes: readonly string[]): `0x${string}` | null {
  if (!codes.length || !codes.every(validCode)) return null;
  const joined = codes.join(",");
  if (joined.length > 255) return null;
  return `0x${hexOfAscii(joined)}${joined.length.toString(16).padStart(2, "0")}${SCHEMA_CANONICAL}${ERC8021_MARKER}`;
}

/** The codes in a schema-0 suffix at the end of `data`, or null when there is none. */
export function decodeBuilderCodes(data: string): string[] | null {
  const hex = data.toLowerCase().replace(/^0x/, "");
  if (!hex.endsWith(ERC8021_MARKER) || hex.length < ERC8021_MARKER.length + 4) return null;
  const end = hex.length - ERC8021_MARKER.length;
  if (hex.slice(end - 2, end) !== SCHEMA_CANONICAL) return null;
  const length = parseInt(hex.slice(end - 4, end - 2), 16);
  const start = end - 4 - length * 2;
  if (start < 0) return null;
  const text = (hex.slice(start, end - 4).match(/../g) ?? []).map(byte => String.fromCharCode(parseInt(byte, 16))).join("");
  return text ? text.split(",") : [];
}

/**
 * The suffix for a configured value: a code ("bc_b7k3p9da"), several separated by commas, or the
 * encoded suffix itself ("0x…80218021…"). Null when empty or unusable, so nothing is appended.
 */
export function builderCodeSuffix(value: string | null | undefined): `0x${string}` | null {
  const text = (value ?? "").trim();
  if (!text) return null;
  if (/^0x[0-9a-f]+$/i.test(text)) {
    const codes = decodeBuilderCodes(text);
    // Only a suffix that is exactly one schema-0 attribution, re-encoded byte for byte.
    const encoded = codes?.length ? encodeBuilderCodes(codes) : null;
    return encoded && encoded === text.toLowerCase() ? encoded : null;
  }
  return encodeBuilderCodes(text.split(",").map(code => code.trim()).filter(Boolean));
}

/** `data` with the suffix appended; unchanged with no suffix, or when it already ends with it. */
export function withDataSuffix(data: string, suffix: `0x${string}` | null): string {
  if (!suffix) return data;
  const tail = suffix.slice(2).toLowerCase();
  return data.toLowerCase().endsWith(tail) ? data : `${data}${tail}`;
}

/** A call with the Builder Code suffix appended to its calldata. */
export function attributed<T extends TransactionCall>(call: T, suffix: `0x${string}` | null): T {
  return suffix ? { ...call, data: withDataSuffix(call.data, suffix) } : call;
}
