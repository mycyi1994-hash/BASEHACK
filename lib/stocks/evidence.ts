/**
 * A portable evidence file for one published MAG7 record: the exact document bytes, the
 * record the browser read from Base Sepolia and the transaction that published it. Anyone can
 * re-run the checks with `npm run verify:evidence -- <file>`, including after the record
 * is no longer the latest, because the transaction receipt carries the NavPublished event.
 */
import { PRICE_CLOCK_TOLERANCE_MS, PROOF_DEPLOYMENT, type Check } from "./proof";
import { layeredChecks } from "./proof-experiment";
import { NOT_DEPLOYED, deployedAddress } from "../deployment";
import { rpcFetch } from "../rpc/transport";
import { STOCKS_PRODUCT } from "./basket";
import { decodeNavPublished, readLatestNav, STOCKS_PRODUCT_KEY, type NavPublishedEvent, type OnchainNav } from "./onchain";

// The registry's event decoder lives with its other reads (lib/stocks/onchain.ts).
export { decodeNavPublished, NAV_PUBLISHED_TOPIC, type NavPublishedEvent } from "./onchain";

export const EVIDENCE_KIND = "grabit-nav-evidence";

export type EvidenceBundle = {
  kind: typeof EVIDENCE_KIND;
  version: 1;
  generatedAt: string;
  product: { id: string; ticker: string; key: string };
  network: { name: string; chainId: number; registry: string; rpcUrl: string; explorerUrl: string };
  record: { navPerShareMicros: string; holdingsHash: string; effectiveAt: string; transactionHash: string | null };
  document: string;
  browserChecks: { chainRead: Check["state"]; fingerprint: Check["state"]; recalculatedNav: Check["state"] };
  verify: string[];
  scope: string;
};

export function buildEvidence(input: { record: OnchainNav; document: string; transactionHash: string | null; checks: { chain: Check; hash: Check; nav: Check }; now: Date }): EvidenceBundle {
  if (!input.record.effectiveAt) throw new Error("The record has no effective time.");
  return {
    kind: EVIDENCE_KIND,
    version: 1,
    generatedAt: input.now.toISOString(),
    product: { id: STOCKS_PRODUCT.id, ticker: STOCKS_PRODUCT.ticker, key: STOCKS_PRODUCT_KEY },
    network: { name: "Base Sepolia", chainId: PROOF_DEPLOYMENT.chainId, registry: PROOF_DEPLOYMENT.registry, rpcUrl: PROOF_DEPLOYMENT.rpcUrl, explorerUrl: PROOF_DEPLOYMENT.explorerUrl },
    record: { navPerShareMicros: input.record.navPerShareMicros, holdingsHash: input.record.holdingsHash, effectiveAt: input.record.effectiveAt, transactionHash: input.transactionHash && /^0x[0-9a-f]{64}$/i.test(input.transactionHash) ? input.transactionHash : null },
    document: input.document,
    browserChecks: { chainRead: input.checks.chain.state, fingerprint: input.checks.hash.state, recalculatedNav: input.checks.nav.state },
    verify: [
      "npm run verify:evidence -- <this file>   (from a checkout of the repository)",
      "SHA-256 of the UTF-8 bytes of `document` must equal record.holdingsHash.",
      "For each holding, floor(unitsWad × priceMicros / 10^18) must equal valueMicros, and the values must sum to navPerShareMicros.",
      "The transaction receipt on Base Sepolia must contain a NavPublished event from the registry with this product key, fingerprint, NAV and time.",
    ],
    scope: "Consistency of one published document, its arithmetic and its Base Sepolia record. It does not show that the prices match the stock market, that any asset is held, or that the NAV could be realised in real money.",
  };
}

const text = (value: unknown): value is string => typeof value === "string";
const hex32 = (value: unknown): value is string => text(value) && /^0x[0-9a-f]{64}$/i.test(value);

export function parseEvidence(value: unknown): EvidenceBundle {
  const bundle = value as EvidenceBundle;
  if (!bundle || typeof bundle !== "object" || bundle.kind !== EVIDENCE_KIND || bundle.version !== 1) throw new Error("This is not a Basegate evidence file.");
  if (!bundle.record || !text(bundle.record.navPerShareMicros) || !/^\d+$/.test(bundle.record.navPerShareMicros) || !hex32(bundle.record.holdingsHash) || !text(bundle.record.effectiveAt) || !Number.isFinite(Date.parse(bundle.record.effectiveAt))) throw new Error("The evidence file has an incomplete record.");
  if (bundle.record.transactionHash !== null && !hex32(bundle.record.transactionHash)) throw new Error("The evidence file has an invalid transaction hash.");
  if (!text(bundle.document) || !bundle.network || !bundle.product) throw new Error("The evidence file is missing its document, network or product.");
  return bundle;
}


export type EvidenceResult = { label: string; state: "pass" | "fail" | "skip"; detail: string };
type Rpc = (method: string, params: unknown[]) => Promise<unknown>;

function rpcClient(url: string, fetcher: typeof fetch): Rpc {
  return async (method, params) => {
    const response = await fetcher(url, { method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(15_000), body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
    if (!response.ok) throw new Error(`RPC ${response.status}`);
    const payload = await response.json() as { result?: unknown; error?: unknown };
    if (payload.error !== undefined) throw new Error(`RPC error for ${method}`);
    return payload.result;
  };
}

const sameSecond = (a: string, b: string) => Math.floor(Date.parse(a) / 1000) === Math.floor(Date.parse(b) / 1000);

/** Checks an evidence file against the verifier's own pinned deployment, never against values the file supplies. */
export async function verifyEvidence(bundle: EvidenceBundle, options: { offline?: boolean; rpcUrl?: string; fetcher?: typeof fetch } = {}): Promise<EvidenceResult[]> {
  const results: EvidenceResult[] = [];
  const registry = deployedAddress("registry");
  const pinned = registry !== null && bundle.network.chainId === PROOF_DEPLOYMENT.chainId && bundle.network.registry.toLowerCase() === registry && bundle.product.key.toLowerCase() === STOCKS_PRODUCT_KEY;
  results.push(pinned
    ? { label: "Deployment", state: "pass", detail: `The file names the pinned MAG7 registry ${registry} on chain ${PROOF_DEPLOYMENT.chainId}.` }
    : { label: "Deployment", state: "fail", detail: registry === null ? `This verifier pins no registry: ${NOT_DEPLOYED}.` : "The file names a different network, registry or product than this verifier pins." });
  const record: OnchainNav = { navPerShareMicros: bundle.record.navPerShareMicros, sharesOutstandingMicros: "0", holdingsHash: bundle.record.holdingsHash, effectiveAt: bundle.record.effectiveAt, publishedAt: null };
  const layers = await layeredChecks(bundle.document, record);
  const asResult = (label: string, check: Check): EvidenceResult => ({ label, state: check.state === "pass" ? "pass" : "fail", detail: check.detail });
  results.push(asResult("Fingerprint", layers.fingerprint), asResult("Row arithmetic", layers.arithmetic), asResult("Record NAV and time", layers.record));
  if (options.offline) {
    results.push({ label: "Base Sepolia record", state: "skip", detail: "Skipped (--offline). The file's record was not compared with the chain." });
    return results;
  }
  if (registry === null) {
    results.push({ label: "Base Sepolia record", state: "fail", detail: `${NOT_DEPLOYED}: there is no registry to compare the file's record with.` });
    return results;
  }
  const rpc = rpcClient(options.rpcUrl ?? PROOF_DEPLOYMENT.rpcUrl, options.fetcher ?? rpcFetch);
  try {
    const chainId = await rpc("eth_chainId", []);
    if (typeof chainId !== "string" || BigInt(chainId) !== BigInt(PROOF_DEPLOYMENT.chainId)) {
      results.push({ label: "Base Sepolia record", state: "fail", detail: "The RPC is not Base Sepolia (84532)." });
      return results;
    }
    if (bundle.record.transactionHash) {
      const receipt = await rpc("eth_getTransactionReceipt", [bundle.record.transactionHash]) as { status?: string; blockNumber?: string; logs?: { address: string; topics: string[]; data: string }[] } | null;
      if (!receipt || receipt.status !== "0x1") {
        results.push({ label: "Base Sepolia record", state: "fail", detail: "The transaction was not found or did not succeed." });
        return results;
      }
      const events = (receipt.logs ?? []).filter(log => log.address.toLowerCase() === registry).map(decodeNavPublished).filter((event): event is NavPublishedEvent => event !== null && event.productKey === STOCKS_PRODUCT_KEY);
      const match = events.find(event => event.holdingsHash === bundle.record.holdingsHash.toLowerCase());
      // The registry only requires times to increase, so the block that wrote the record bounds the time it claims.
      let blockTimeMs: number | null = null;
      if (match && receipt.blockNumber) {
        try {
          const block = await rpc("eth_getBlockByNumber", [receipt.blockNumber, false]) as { timestamp?: string } | null;
          if (block?.timestamp) blockTimeMs = Number(BigInt(block.timestamp)) * 1000;
        } catch { /* The time bound is checked when the block can be read. */ }
      }
      const inTime = blockTimeMs === null || Date.parse(bundle.record.effectiveAt) <= blockTimeMs + PRICE_CLOCK_TOLERANCE_MS;
      results.push(match && match.navPerShareMicros === bundle.record.navPerShareMicros && sameSecond(match.effectiveAt, bundle.record.effectiveAt) && inTime
        ? { label: "Base Sepolia record", state: "pass", detail: `Transaction ${bundle.record.transactionHash.slice(0, 10)}… emitted NavPublished from the pinned registry with this fingerprint, NAV and time${blockTimeMs === null ? "" : ", no later than its block"}.` }
        : { label: "Base Sepolia record", state: "fail", detail: match && !inTime ? "The record claims a time later than the block that wrote it." : "The transaction has no NavPublished event from the pinned registry that matches this fingerprint, NAV and time." });
      return results;
    }
    const latest = await readLatestNav(options.rpcUrl ?? PROOF_DEPLOYMENT.rpcUrl, registry, { chainId: PROOF_DEPLOYMENT.chainId, fetcher: options.fetcher });
    const lateClaim = Boolean(latest.publishedAt) && Date.parse(bundle.record.effectiveAt) > Date.parse(latest.publishedAt!) + PRICE_CLOCK_TOLERANCE_MS;
    if (lateClaim && latest.holdingsHash.toLowerCase() === bundle.record.holdingsHash.toLowerCase()) {
      results.push({ label: "Base Sepolia record", state: "fail", detail: "The record claims a time later than the block that wrote it." });
      return results;
    }
    const same = latest.holdingsHash.toLowerCase() === bundle.record.holdingsHash.toLowerCase() && latest.navPerShareMicros === bundle.record.navPerShareMicros && Boolean(latest.effectiveAt) && sameSecond(latest.effectiveAt!, bundle.record.effectiveAt);
    results.push(same
      ? { label: "Base Sepolia record", state: "pass", detail: "The registry's latest record equals the file's record." }
      : { label: "Base Sepolia record", state: "skip", detail: "The file has no transaction hash and its record is no longer the latest, so it could not be compared with the chain." });
  } catch (error) {
    results.push({ label: "Base Sepolia record", state: "fail", detail: error instanceof Error ? `The chain could not be read: ${error.message}` : "The chain could not be read." });
  }
  return results;
}
