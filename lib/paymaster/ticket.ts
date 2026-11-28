/**
 * The ticket in the paymaster URL a wallet is given (`/api/paymaster/<ticket>`). The wallet, not the
 * page, calls a paymaster URL (ERC-7677), so the page cannot add headers to those requests; the
 * ticket carries what the page established when it asked for the URL: this wallet, today, past the
 * geoblock and the attestation. It is an HMAC keyed from the CDP paymaster URL itself (a Worker
 * secret), so it needs no key of its own and dies with that URL when the URL is rotated.
 */
const encoder = new TextEncoder();

const toHex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, "0")).join("");

async function key(secret: string): Promise<CryptoKey> {
  const material = await crypto.subtle.digest("SHA-256", encoder.encode(`grabit-paymaster-ticket:${secret}`));
  return crypto.subtle.importKey("raw", material, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
}

const dayOf = (now: Date) => now.toISOString().slice(0, 10);

async function mac(secret: string, address: string, day: string) {
  return toHex(await crypto.subtle.sign("HMAC", await key(secret), encoder.encode(`${address.toLowerCase()}|${day}`))).slice(0, 40);
}

/** `<address without 0x>-<YYYYMMDD>-<mac>`: readable, URL-safe, bound to one wallet and one UTC day. */
export async function issueTicket(secret: string, address: string, now: Date = new Date()): Promise<string> {
  if (!/^0x[0-9a-f]{40}$/i.test(address)) throw new Error("Send a wallet address.");
  const day = dayOf(now);
  return `${address.slice(2).toLowerCase()}-${day.replaceAll("-", "")}-${await mac(secret, address, day)}`;
}

/** The wallet a ticket was issued to, if it is genuine and from today (UTC); null otherwise. */
export async function readTicket(secret: string, ticket: string, now: Date = new Date()): Promise<string | null> {
  const match = /^([0-9a-f]{40})-(\d{8})-([0-9a-f]{40})$/.exec(ticket);
  if (!match) return null;
  const day = `${match[2].slice(0, 4)}-${match[2].slice(4, 6)}-${match[2].slice(6)}`;
  if (day !== dayOf(now)) return null;
  const address = `0x${match[1]}`;
  const expected = await mac(secret, address, day);
  let different = 0;
  for (let index = 0; index < expected.length; index += 1) different |= expected.charCodeAt(index) ^ match[3].charCodeAt(index);
  return different === 0 ? address : null;
}
