import { isDeployed, isFundDeployed, notDeployedBody } from "@/lib/deployment";

/** What GET /api/v1/mag7 reads (app/api/v1/mag7/route.ts). */
export const navApiDeployed = () => isFundDeployed() && isDeployed("feed", "pool", "arbitrage", "keeper", "lending");
/** What GET /api/v1/mag7/pools reads (lib/stocks/pools-api.ts). */
export const poolsApiDeployed = () => isFundDeployed() && isDeployed("pool");
/** What GET /api/v1/mag7/activity reads. */
export const activityApiDeployed = () => isFundDeployed() && isDeployed("pool", "arbitrage", "lending");

/**
 * fetch(), except that while the contracts a public API reads are not pinned (`deployed` false) it
 * answers what that API would, 503 not_deployed, without a request. The pins are compiled into the
 * page and the Worker alike, so the answer is the same; the browser's console stays free of a failed
 * request per poll while nothing is deployed.
 */
export function fetchWhenDeployed(deployed: boolean, input: string, init?: RequestInit): Promise<Response> {
  if (deployed) return fetch(input, init);
  return Promise.resolve(new Response(JSON.stringify(notDeployedBody()), { status: 503, headers: { "Content-Type": "application/json" } }));
}
