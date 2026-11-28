import { INDEXES_CORS, indexListResponse } from "@/lib/stocks/indexes-api";

export const dynamic = "force-dynamic";

/** The newest indexes users created with GrabitIndexFactory on Base mainnet, with each one's NAV now. Reads only. */
export function GET() {
  return indexListResponse();
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: INDEXES_CORS });
}
