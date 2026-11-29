/**
 * Grabit settlement relayer.
 *
 * Implements exactly the API the engine already expects (lib/engine/settlement.ts):
 *
 *   POST /v1/settlements                        Bearer + Idempotency-Key
 *
 * Signs for the chain named by SETTLEMENT_CHAIN — Base Sepolia by default.
 *
 * This is the only component in the system that holds an EVM private key. It is
 * deployed separately from the application for that reason.
 */
import { createPublicClient, http } from "viem";
import { settlementChain } from "./chain";
import type { Env } from "./env";
import { RequestError, type SettlementRequest } from "./contracts";
import { idempotencyKey } from "./ids";
import { readSettlement } from "./store";
import { settlementRpcSource, settlementRpcUrl } from "./rpc";

export { Submitter } from "./submitter";

function unauthorized() {
  return Response.json({ error: "Unauthorized" }, { status: 401 });
}

function authorize(request: Request, env: Env): boolean {
  const header = request.headers.get("authorization") ?? "";
  if (!header.startsWith("Bearer ")) return false;
  const supplied = header.slice(7);
  const expected = env.RELAYER_API_TOKEN ?? "";
  if (!expected || supplied.length !== expected.length) return false;
  // Constant-time compare — this token is the only thing gating NAV publication.
  let mismatch = 0;
  for (let index = 0; index < expected.length; index += 1) {
    mismatch |= supplied.charCodeAt(index) ^ expected.charCodeAt(index);
  }
  return mismatch === 0;
}

const REQUIRED_FIELDS: Array<keyof SettlementRequest> = ["entityType", "entityId", "action", "productId", "effectiveAt"];

const worker = {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/v1/health") {
      return handleHealth(env);
    }

    if (!authorize(request, env)) return unauthorized();

    if (url.pathname === "/v1/settlements" && request.method === "POST") {
      return handleSettlement(request, env);
    }

    return Response.json({ error: "Not found" }, { status: 404 });
  },
};

export default worker;

async function handleSettlement(request: Request, env: Env): Promise<Response> {
  let body: SettlementRequest;
  try {
    body = (await request.json()) as SettlementRequest;
  } catch {
    return Response.json({ error: "Body must be JSON", code: "invalid_json" }, { status: 400 });
  }

  const missing = REQUIRED_FIELDS.filter((field) => !body[field]);
  if (missing.length > 0) {
    return Response.json({ error: `missing fields: ${missing.join(", ")}`, code: "invalid_request" }, { status: 400 });
  }

  const key = idempotencyKey(body.entityType, body.entityId, body.action);
  const headerKey = request.headers.get("idempotency-key");
  if (headerKey && headerKey !== key) {
    // The engine derives this header from the same three fields. A mismatch
    // means the body and header disagree about which settlement this is.
    return Response.json(
      { error: "Idempotency-Key does not match the request body", code: "idempotency_mismatch" },
      { status: 400 },
    );
  }

  // Fast path: already settled, no need to wake the submitter.
  const existing = await readSettlement(env.DB, key);
  if (existing?.status === "confirmed") {
    return Response.json(toResponse(existing, env), { status: 200 });
  }

  // All submissions funnel through one Durable Object so nonces stay ordered.
  // One submitter per chain: a nonce belongs to a (signer, chain) pair.
  const id = env.SUBMITTER.idFromName(`submitter-${settlementChain(env.SETTLEMENT_CHAIN).chain.id}`);
  const stub = env.SUBMITTER.get(id);
  const response = await stub.fetch("https://submitter/submit", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  if (!response.ok) return response;
  const record = (await response.json()) as Awaited<ReturnType<typeof readSettlement>>;
  return Response.json(toResponse(record!, env), { status: 200 });
}

function toResponse(record: NonNullable<Awaited<ReturnType<typeof readSettlement>>>, env: Env) {
  const { chain } = settlementChain(env.SETTLEMENT_CHAIN);
  return {
    status: record.status,
    txHash: record.txHash,
    blockNumber: record.blockNumber,
    note: record.note,
    explorer: record.txHash && chain.blockExplorers ? `${chain.blockExplorers.default.url}/tx/${record.txHash}` : null,
  };
}

function publicClient(env: Env) {
  const { chain } = settlementChain(env.SETTLEMENT_CHAIN);
  return createPublicClient({ chain, transport: http(settlementRpcUrl(env, chain)) });
}

async function handleHealth(env: Env): Promise<Response> {
  let key: string;
  try {
    key = settlementChain(env.SETTLEMENT_CHAIN).key;
  } catch (error) {
    return Response.json({ ready: false, error: (error as Error).message }, { status: 503 });
  }
  const client = publicClient(env);
  try {
    const [blockNumber, chainId] = await Promise.all([client.getBlockNumber(), client.getChainId()]);
    // An RPC for another network would sign nothing useful; report it rather than ready.
    const expected = settlementChain(env.SETTLEMENT_CHAIN).chain.id;
    return Response.json({
      ready: chainId === expected,
      ...(chainId === expected ? {} : { error: `RPC reports chain ${chainId}, expected ${expected}` }),
      chain: key,
      chainId,
      blockNumber: blockNumber.toString(),
      // Which setting names the RPC endpoint: a secret's name or "public", never the URL.
      rpc: settlementRpcSource(env),
      contracts: {
        navRegistry: env.NAV_REGISTRY_ADDRESS ?? null,
      },
      signerConfigured: /^0x[0-9a-fA-F]{64}$/.test(env.RELAYER_PRIVATE_KEY ?? ""),
    });
  } catch (error) {
    // The error can quote the RPC URL and any key in it; this route is unauthenticated.
    console.error("Health RPC read failed", error);
    return Response.json({ ready: false, chain: key, error: "RPC unreachable" }, { status: 503 });
  }
}

export { RequestError };
