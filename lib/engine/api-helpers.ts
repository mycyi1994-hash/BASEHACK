import { env } from "cloudflare:workers";
import { sha256Hex } from "./fixed";
import type { EngineEnv } from "./types";

export function engineEnv(): EngineEnv {
  return env as unknown as EngineEnv;
}

function authenticatedEmail(request: Request): string | null {
  const trusted = engineEnv().IDENTITY_HEADER_TRUSTED;
  if (trusted !== "true" && trusted !== "1") return null;
  return request.headers.get("oai-authenticated-user-email")?.trim().toLowerCase() || null;
}

/**
 * Whom a daily allowance counts: the visitor's IPv4 address, or the /64 network of an IPv6 one,
 * since a connection is given a whole /64 and may use any address in it. Callers store only a hash.
 */
export function visitorOf(request: Request): string {
  const address = (request.headers.get("cf-connecting-ip") ?? request.headers.get("x-forwarded-for")?.split(",")[0] ?? "unknown").trim().toLowerCase();
  if (!address.includes(":")) return address;
  if (address.includes(".")) return address.slice(address.lastIndexOf(":") + 1);
  const [head, tail = ""] = address.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  return `${groups.slice(0, 4).map((group) => group.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

export function isSameSiteRequest(request: Request): boolean {
  if (request.headers.get("sec-fetch-site") === "cross-site") return false;
  const origin = request.headers.get("origin");
  return !origin || origin === new URL(request.url).origin;
}

async function constantTimeTokenMatch(expected: string, supplied: string): Promise<boolean> {
  const [expectedHash, suppliedHash] = await Promise.all([sha256Hex(expected), sha256Hex(supplied)]);
  if (expectedHash.length !== suppliedHash.length) return false;
  let different = 0;
  for (let index = 0; index < expectedHash.length; index += 1) different |= expectedHash.charCodeAt(index) ^ suppliedHash.charCodeAt(index);
  return different === 0;
}

export async function operatorIdentity(request: Request): Promise<string | null> {
  const currentEnv = engineEnv();
  const authorization = request.headers.get("authorization");
  const suppliedToken = authorization?.startsWith("Bearer ") ? authorization.slice(7) : null;
  if (currentEnv.OPERATOR_TOKEN && suppliedToken && await constantTimeTokenMatch(currentEnv.OPERATOR_TOKEN, suppliedToken)) return "operator:token";

  const email = authenticatedEmail(request);
  const allowlist = (currentEnv.OPERATIONS_ALLOW_EMAILS ?? "").split(",").map((value) => value.trim().toLowerCase()).filter(Boolean);
  // A trusted edge's email names an operator only when it is on the allowlist.
  if (email && allowlist.includes(email)) return `operator:${email}`;
  return null;
}

export function jsonError(error: unknown, status = 500): Response {
  const message = error instanceof Error ? error.message : "Unexpected server error";
  const missingTable = /no such table|has no column|no such column/i.test(message);
  const quota = /D1.*(?:limit|quota)|(?:limit|quota).*D1|too many (?:reads|writes)|daily.*(?:read|write)/i.test(message);
  const database = /D1_ERROR/i.test(message);
  const code = missingTable ? "DATABASE_SCHEMA_MISSING" : quota ? "DATABASE_CAPACITY" : database ? "DATABASE_UNAVAILABLE" : "REQUEST_FAILED";
  const detail = missingTable ? "The database schema is unavailable. Please contact the operator."
    : quota ? "Database capacity has been reached. Please try again later."
    : database ? "The database is temporarily unavailable. Please try again."
    // Server faults keep their details in the log, not in a public response.
    : status >= 500 ? "The request could not be completed. Please try again."
    : message;
  if (status >= 500 || missingTable || quota || database) console.error("Basegate API error", error);
  return noStoreJson({ error: detail, code }, { status: quota || database ? 503 : status });
}

export async function readJson<T>(request: Request): Promise<T> {
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) throw new Error("Content-Type must be application/json");
  return await request.json() as T;
}

export function noStoreJson(value: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("Cache-Control", "no-store");
  headers.set("Content-Type", "application/json");
  return new Response(JSON.stringify(value), { ...init, headers });
}
