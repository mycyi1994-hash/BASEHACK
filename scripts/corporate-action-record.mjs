/**
 * Records a constituent's multiplier change (a corporate action: a split or a reinvested dividend)
 * as the two sources the publisher gates on see it: the token's row in Coinbase's Tokenized Stocks
 * API, and getOracleParams(token) and token.multiplier() from Coinbase's oracle registry on Base at
 * one block. Public, keyless reads only. Writes fixtures/base-tokenized-stocks/corporate-action-<symbol>-<date>.json,
 * which tests/fixtures/base-market.mjs applies on top of the 28 Nov 2026 recordings once the pin in
 * lib/stocks/constituents.ts has been updated by a person (docs/THREAT_MODEL.md, "Multiplier change").
 *
 * Run: node scripts/corporate-action-record.mjs MSFTc
 */
import { writeFileSync } from "node:fs";

const symbol = process.argv[2];
if (!symbol) throw new Error("Usage: node scripts/corporate-action-record.mjs <symbol, e.g. MSFTc>");
const API = "https://api.coinbase.com/v1/tokenized-stocks?page_size=500";
const RPC = "https://mainnet.base.org";
const REGISTRY = "0x3f3E8cf41cdd3b1D118c16471aB0113DfDDd5CaD";

const list = await (await fetch(API, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(30_000) })).json();
const row = list.tokens.find((token) => token.symbol === symbol);
if (!row) throw new Error(`${symbol} is not in the API's list.`);
const apiReadAt = new Date().toISOString();

let id = 0;
async function rpc(method, params) {
  const request = { jsonrpc: "2.0", id: ++id, method, params };
  const response = await (await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request), signal: AbortSignal.timeout(30_000) })).json();
  if (response.error) throw new Error(`${method}: ${response.error.message}`);
  return { request, response };
}
// A few blocks behind the head: the public endpoint is load balanced and a node may not have the newest.
const latest = await rpc("eth_blockNumber", []);
const head = await rpc("eth_getBlockByNumber", [`0x${(BigInt(latest.response.result) - 10n).toString(16)}`, false]);
const tag = head.response.result.number;
const token = row.contract_address.toLowerCase();
const word = (hex, index) => BigInt(`0x${hex.slice(2 + index * 64, 2 + (index + 1) * 64)}`);
const params = await rpc("eth_call", [{ to: REGISTRY, data: `0xd4197e82${token.slice(2).padStart(64, "0")}` }, tag]);
const multiplier = await rpc("eth_call", [{ to: token, data: "0x1b3ed722" }, tag]);

const record = {
  symbol,
  note: "A multiplier change recorded from Coinbase's Tokenized Stocks API and its oracle registry on Base. The NAV feed's answer already includes the multiplier, so the NAV is continuous across the change; the publisher stops recording until a person updates the pin.",
  api: { url: API, readAt: apiReadAt, row },
  registry: {
    rpc: RPC, registry: REGISTRY, block: Number(BigInt(tag)), blockTimestamp: Number(BigInt(head.response.result.timestamp)),
    calls: [
      { label: `${symbol} registry.getOracleParams(token)`, ...params, decoded: { multiplierWad: word(params.response.result, 0).toString(), paused: word(params.response.result, 1) !== 0n } },
      { label: `${symbol} token.multiplier()`, ...multiplier, decoded: { multiplierWad: word(multiplier.response.result, 0).toString() } },
    ],
  },
};
const path = new URL(`../fixtures/base-tokenized-stocks/corporate-action-${symbol}-${apiReadAt.slice(0, 10)}.json`, import.meta.url);
writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`);
console.log(`${symbol}: API multiplier ${row.multiplier}; registry ${record.registry.calls[0].decoded.multiplierWad} (paused ${record.registry.calls[0].decoded.paused}) at block ${record.registry.block}. Wrote ${path.pathname}`);
