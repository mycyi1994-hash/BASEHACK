import { INDEXES_CORS, indexDetailResponse } from "@/lib/stocks/indexes-api";

export const dynamic = "force-dynamic";

/** One index: its constituents, units and weights, its on-chain NAV, the feeds read at the same block and the NAV recomputed from them. */
export async function GET(_request: Request, { params }: { params: Promise<{ address: string }> }) {
  return indexDetailResponse((await params).address);
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: INDEXES_CORS });
}
