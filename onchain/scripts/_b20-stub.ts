/**
 * Coinbase's tokenized stocks are B20 precompiles: on Base their code reads as the single byte 0xef,
 * and Hardhat's EVM cannot run them on a fork (docs/BASE_PLAN.md §1). Coinbase's OracleRegistry
 * calls each token's `multiplier()`, so on a fork it cannot answer either. For fork runs only, this
 * puts a stand-in at each token's address that answers `multiplier()` (0x1b3ed722) with the value
 * the live token returned at the fork block and reverts anything else, leaving the registry's own
 * code and storage (its pause flags) as they are on Base.
 */
import { concatHex, createPublicClient, getAddress, http, numberToHex, parseAbi, type Address, type Hex } from "viem";
import { base } from "viem/chains";

const TOKEN_ABI = parseAbi(["function multiplier() view returns (uint256)"]);

/**
 * Runtime code: if the selector is multiplier(), return `multiplierWad`; otherwise revert.
 *   PUSH1 0 CALLDATALOAD PUSH1 0xe0 SHR PUSH4 0x1b3ed722 EQ PUSH1 0x13 JUMPI PUSH1 0 DUP1 REVERT
 *   JUMPDEST PUSH32 <multiplier> PUSH1 0 MSTORE PUSH1 0x20 PUSH1 0 RETURN
 */
export function multiplierStubCode(multiplierWad: bigint): Hex {
  return concatHex(["0x60003560e01c631b3ed72214601357600080fd5b7f", numberToHex(multiplierWad, { size: 32 }), "0x60005260206000f3"]);
}

/** Each token's multiplier() read from the live chain at `blockNumber` (the fork block). */
export async function liveMultipliers(rpcUrl: string, blockNumber: bigint, tokens: readonly string[]): Promise<Map<Address, bigint>> {
  const client = createPublicClient({ chain: base, transport: http(rpcUrl) });
  const values = new Map<Address, bigint>();
  for (const token of tokens) {
    const address = getAddress(token);
    values.set(address, await client.readContract({ address, abi: TOKEN_ABI, functionName: "multiplier", blockNumber }));
  }
  return values;
}

/** Installs the stand-ins on the in-process fork. */
export async function stubB20Multipliers(provider: { request(args: { method: string; params?: unknown[] }): Promise<unknown> }, multipliers: Map<Address, bigint>) {
  for (const [token, multiplierWad] of multipliers) {
    await provider.request({ method: "hardhat_setCode", params: [token, multiplierStubCode(multiplierWad)] });
  }
}
