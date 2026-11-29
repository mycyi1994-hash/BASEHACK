/**
 * /status asks the Base Sepolia RPC for its chain id and head when it renders. Importing this module
 * answers those two calls in place of the network, so rendering the page in a test reaches nothing;
 * every other request goes to the fetch that was there.
 */
import { DEFAULT_SETTLEMENT_CHAIN } from "../../lib/chains.ts";

export const SEPOLIA_HEAD = 42_000_000;
const before = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  if (String(input) !== DEFAULT_SETTLEMENT_CHAIN.rpcUrl) return before(input, init);
  const { id, method } = JSON.parse(init.body);
  return Response.json({ jsonrpc: "2.0", id, result: method === "eth_chainId" ? `0x${DEFAULT_SETTLEMENT_CHAIN.chainId.toString(16)}` : `0x${SEPOLIA_HEAD.toString(16)}` });
};
