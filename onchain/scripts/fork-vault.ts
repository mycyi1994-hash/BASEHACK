/**
 * In-kind creation and redemption against the real Coinbase tokenized stocks on Base mainnet,
 * without touching the chain. It forks Base mainnet (8453) into Hardhat's in-process network and,
 * with local test accounts:
 *
 *   0. checks that the fork can execute the c-tokens at all;
 *   1. reads each token's Coinbase NAV feed on the fork and fixes units per share for $100 a share,
 *      equal weight;
 *   2. takes AAPLc, MSFTc and NVDAc from their Aerodrome Slipstream pools by impersonating each pool
 *      (the same pools the second price source reads, lib/xstocks/pool-prices.ts), and deploys
 *      GanymedeBasketVault with those units;
 *   3. creates 10 shares by delivering those units, rounded up plus the allowance;
 *   4. moves 4 shares to a second account, which redeems them for 4/10 of the holdings;
 *   5. redeems the other 6 and checks nothing but rounding allowances is left.
 *
 * What it does not do on Hardhat. The c-tokens are B20 tokens, which Base implements as native
 * precompiles: `eth_getCode` answers the single byte 0xef and the behaviour lives in the Base node,
 * not in EVM bytecode. Hardhat's EVM has no B20 implementation, so on a Hardhat fork every call to a
 * c-token fails (checked 28 Nov 2026: `decimals()`, `balanceOf()` and an impersonated `transfer()`
 * all error). Step 0 detects that, says so and stops with exit code 2 before anything else runs.
 * `hardhat_setStorageAt` cannot help, since there is no contract code to read the storage, and
 * replacing the tokens' code would no longer test the real tokens. Steps 1–5 run as written against
 * a fork whose EVM executes B20 tokens (FORK_RPC_URL, defaulting to the public Base RPC).
 *
 * No key is used and nothing is broadcast. Run: npm run fork:vault
 */
import hre from "hardhat";
import { formatUnits, maxUint256, parseAbi, type Address } from "viem";
import { BASE_MAINNET } from "./_deployment";

const FORK_RPC = process.env.FORK_RPC_URL || BASE_MAINNET.rpcUrl;
/** Pinned in lib/xstocks/constituents.ts and lib/xstocks/pool-prices.ts; repeated here for the Hardhat build. */
const BASKET: { symbol: string; token: Address; feed: Address; pool: Address }[] = [
  { symbol: "AAPLc", token: "0xb200000000000000000000c2e324d24d7eecd1fb", feed: "0x787f13dea48db0897cbcdd985de77809d837f988", pool: "0xf5fcb9cdafce67d50afef298f88e709d2b946ba6" },
  { symbol: "MSFTc", token: "0xb200000000000000000000ab99cfa739e253872b", feed: "0xeb10a6c9aa7e537aed766c08c35dae35b321b18c", pool: "0x2740c0faab738f6e346e545fde02aef9b1a01ee7" },
  { symbol: "NVDAc", token: "0xb20000000000000000000078ee7ce2fe4908108c", feed: "0x04689a41629776563e6822f76f2e57d148d28513", pool: "0xf668e21993f0acd7ab00bb1cfbaed0df28a3c8ec" },
];
const DECIMALS = 8;
const NAV_PER_SHARE = 100n * 10n ** 8n; // $100 a share, in the feeds' 8 decimals
const SHARES = 10_000_000n; // 10 shares (6 decimals)
const erc20 = parseAbi(["function balanceOf(address) view returns (uint256)", "function decimals() view returns (uint8)", "function transfer(address, uint256) returns (bool)", "function approve(address, uint256) returns (bool)"]);
const feedAbi = parseAbi(["function latestRoundData() view returns (uint80, int256, uint256, uint256, uint80)"]);
const tokens = (amount: bigint) => Number(formatUnits(amount, DECIMALS)).toFixed(8);

async function main() {
  if (hre.network.name !== "hardhat") throw new Error("This runs on a local fork only: npm run fork:vault");
  await hre.network.provider.request({ method: "hardhat_reset", params: [{ forking: { jsonRpcUrl: FORK_RPC } }] });
  const publicClient = await hre.viem.getPublicClient();
  const block = await publicClient.getBlock();
  console.log(`forked Base mainnet at block ${block.number} (${new Date(Number(block.timestamp) * 1000).toISOString()}), in memory only\n`);
  const balance = (token: Address, owner: Address) => publicClient.readContract({ address: token, abi: erc20, functionName: "balanceOf", args: [owner] });

  // 0. Can this EVM run the B20 tokens?
  for (const row of BASKET) {
    const code = await publicClient.getBytecode({ address: row.token });
    try {
      const decimals = await publicClient.readContract({ address: row.token, abi: erc20, functionName: "decimals" });
      if (decimals !== DECIMALS) throw new Error(`${row.symbol} has ${decimals} decimals, not ${DECIMALS}.`);
    } catch (error) {
      console.log(`0. ${row.symbol} (${row.token}) has code ${code ?? "0x"} and cannot be called on this fork: ${(error instanceof Error ? error.message : String(error)).split("\n")[0]}`);
      console.log("\nThe c-tokens are B20 precompiles that Base's node implements natively; this EVM does not, so the in-kind run against real c-tokens stops here. See this script's header.");
      process.exitCode = 2;
      return;
    }
  }
  console.log("0. the fork executes the c-tokens");

  // 1. Units per share from the feeds, $100 a share, equal weight.
  const units: bigint[] = [];
  for (const row of BASKET) {
    const [, answer] = await publicClient.readContract({ address: row.feed, abi: feedAbi, functionName: "latestRoundData" });
    if (answer <= 0n) throw new Error(`The ${row.symbol} feed returned no price.`);
    units.push((NAV_PER_SHARE * 10n ** BigInt(DECIMALS)) / (BigInt(BASKET.length) * answer));
  }

  // 2. Take each c-token from its pool, enough for the creation with room to spare, and deploy the vault.
  const [creator, holder] = await hre.viem.getWalletClients();
  console.log("1–2. took the c-tokens from their Slipstream pools on the fork");
  for (const [index, row] of BASKET.entries()) {
    const needed = ((units[index] * SHARES) / 1_000_000n) * 2n + 100n;
    await hre.network.provider.request({ method: "hardhat_impersonateAccount", params: [row.pool] });
    await hre.network.provider.request({ method: "hardhat_setBalance", params: [row.pool, "0x56bc75e2d63100000"] });
    const pool = await hre.viem.getWalletClient(row.pool);
    await pool.writeContract({ address: row.token, abi: erc20, functionName: "transfer", args: [creator.account.address, needed] });
    console.log(`   ${row.symbol.padEnd(6)} ${tokens(await balance(row.token, creator.account.address))} from ${row.pool}; ${tokens(units[index])} per share`);
  }
  const addresses = BASKET.map((row) => row.token);
  const vault = await hre.viem.deployContract("GanymedeBasketVault", ["Ganymede in kind (fork)", "GIK", addresses, units]);

  const report = async (label: string) => {
    const supply = await vault.read.totalSupply();
    const perShare = await vault.read.holdingsPerShare();
    console.log(`   ${label}: ${formatUnits(supply, 6)} shares outstanding`);
    for (const [index, row] of BASKET.entries()) {
      const held = await balance(row.token, vault.address);
      console.log(`     ${row.symbol.padEnd(6)} held ${tokens(held)}, per share ${tokens(perShare[index])} (initial units ${tokens(units[index])})`);
      if (supply > 0n && held * 1_000_000n < units[index] * supply) throw new Error(`${row.symbol} holds less than the initial units for every share.`);
    }
  };

  // 3. Create 10 shares by delivering the units, rounded up, plus the allowance.
  for (const token of addresses) await creator.writeContract({ address: token, abi: erc20, functionName: "approve", args: [vault.address, maxUint256] });
  const [, createIn] = await vault.read.amountsFor([SHARES]);
  const before = await Promise.all(addresses.map((token) => balance(token, creator.account.address)));
  await vault.write.create([SHARES, createIn]);
  const after = await Promise.all(addresses.map((token) => balance(token, creator.account.address)));
  console.log(`\n3. created ${formatUnits(SHARES, 6)} shares by delivering the units × shares, rounded up, plus ${await vault.read.ROUNDING_ALLOWANCE()} base units:`);
  for (const [index, row] of BASKET.entries()) {
    const paid = before[index] - after[index];
    if (paid + 1n < createIn[index] || paid > createIn[index] + 1n) throw new Error(`Creation took ${paid} ${row.symbol}, not ${createIn[index]}.`);
    console.log(`     ${row.symbol.padEnd(6)} ${tokens(paid)} (${paid} base units)`);
  }
  await report("after creation");

  // 4. A second account receives 4 shares and redeems them for its share of the holdings.
  const moved = 4_000_000n;
  await vault.write.transfer([holder.account.address, moved]);
  const [, , redeemOut] = await vault.read.amountsFor([moved]);
  await vault.write.redeem([moved], { account: holder.account });
  console.log(`\n4. a second account received ${formatUnits(moved, 6)} shares and redeemed them for 4/10 of the holdings:`);
  for (const [index, row] of BASKET.entries()) {
    const received = await balance(row.token, holder.account.address);
    if (received > redeemOut[index] || redeemOut[index] - received > 2n) throw new Error(`Redemption paid ${received} ${row.symbol}, not ${redeemOut[index]}.`);
    console.log(`     ${row.symbol.padEnd(6)} ${tokens(received)} (${received} base units; the vault sent ${redeemOut[index]})`);
  }
  await report("after that redemption");

  // 5. The creator redeems the rest.
  await vault.write.redeem([SHARES - moved]);
  console.log(`\n5. the creator redeemed the other ${formatUnits(SHARES - moved, 6)} shares`);
  await report("at the end");
  for (const row of BASKET) {
    const dust = await balance(row.token, vault.address);
    if (dust > 30n) throw new Error(`${row.symbol}: ${dust} base units left, more than the rounding allowances.`);
    console.log(`     ${row.symbol.padEnd(6)} ${dust} base units of rounding allowance stay in the vault`);
  }
  console.log("\nevery step matched: shares were created only against the c-tokens and redeemed for their share of them.");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
