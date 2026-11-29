/**
 * A local stand-in for the deployed Base Sepolia stack, served over JSON-RPC, for proving the
 * end-to-end harness (scripts/e2e-sepolia.mjs at the repository root) before anything is deployed:
 *
 *   1. the in-process Hardhat chain reports Base Sepolia's chain id (84532) and its clock is moved to
 *      Monday 09:00 New York of the next whole trading week, so the US session is open on chain;
 *   2. the whole stack is deployed with the live deploy's own orchestration (scripts/_stack.ts), with
 *      Uniswap's PoolManager from v4-core's artifact, as `npm run rehearse` does;
 *   3. the relayer's test account publishes a fresh $100 NAV record;
 *   4. the app's pins for that deployment are written to rehearsal/e2e-local/pins.json, and the chain
 *      is served at http://127.0.0.1:<port> until the process is stopped.
 *
 * Keys are Hardhat's public test accounts; nothing leaves this machine. Started by
 * `npm run e2e:local` at the root (scripts/e2e-local.mjs), which then runs the harness against it.
 */
import hre from "hardhat";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { JsonRpcServer } from "hardhat/internal/hardhat-network/jsonrpc/server";
import type { PublicClient, WalletClient } from "viem";
import { marketSession } from "../../lib/stocks/market-session";
import type { Deployment } from "./_deployment";
import { nextTradingWeeks } from "./_calendar";
import { CREATE2_PROXY, CREATE2_PROXY_CODE } from "./_v4";
import { newRecord, runSepoliaStack, type StackOptions } from "./_stack";
import { publishNavAsRelayer, rehearsalHoldingsHash } from "./_nav";
import { pinsFromSepolia } from "./_pins";
import { REHEARSAL_DIR } from "./_rehearsal";

const PORT = Number(process.env.E2E_LOCAL_PORT ?? 8547);
const USD = 1_000_000n;

async function main() {
  if (hre.network.name !== "hardhat") throw new Error("This runs on the in-process Hardhat network only.");
  if (hre.network.config.chainId !== 84532) throw new Error("Run it with HARDHAT_CHAIN_ID=84532 (scripts/e2e-local.mjs sets it).");
  await hre.network.provider.request({ method: "hardhat_reset", params: [] });
  const publicClient = (await hre.viem.getPublicClient()) as unknown as PublicClient;
  const [admin, relayer, keeper, faucet, , , uniswap] = (await hre.viem.getWalletClients()) as unknown as WalletClient[];
  const addr = (wallet: WalletClient) => wallet.account!.address;
  const chainNow = async () => (await publicClient.getBlock()).timestamp;

  const weeks = nextTradingWeeks(Number(await chainNow()) + 3_600, 1);
  await hre.network.provider.request({ method: "evm_setNextBlockTimestamp", params: [weeks.at(0, "09:00")] });
  await hre.network.provider.request({ method: "evm_mine", params: [] });
  await hre.network.provider.request({ method: "hardhat_setCode", params: [CREATE2_PROXY, CREATE2_PROXY_CODE] });

  const dir = join(REHEARSAL_DIR, "e2e-local");
  mkdirSync(dir, { recursive: true });
  const record = newRecord({ chainId: 84532, network: "base-sepolia (local, for the e2e harness)", explorer: "local", admin: addr(admin), relayer: addr(relayer), keeper: addr(keeper), faucet: addr(faucet) });
  const save = (value: Deployment) => writeFileSync(join(dir, "base-sepolia.local.json"), `${JSON.stringify(value, null, 2)}\n`);
  let records = 0;
  const publish = async (registry: `0x${string}`) => {
    const now = await chainNow();
    if (!marketSession(Number(now) * 1000).open) throw new Error("The local chain's clock is outside the US session.");
    await publishNavAsRelayer({ relayer, publicClient, registry, record: { navPerShareMicros: 100n * USD, holdingsHash: rehearsalHoldingsHash(++records), effectiveAt: now + 1n } });
  };
  const options: StackOptions = {
    hre, publicClient, admin, record, save, live: false,
    freshNav: ({ registry }) => publish(registry),
    poolManager: { mode: "deploy", owner: addr(uniswap) },
    log: () => {},
  };
  await runSepoliaStack(options);
  const pins = pinsFromSepolia(record);
  // A record as new as the chain, so the fund accepts orders for the next hour of chain time.
  await publish(pins.registry as `0x${string}`);
  writeFileSync(join(dir, "pins.json"), `${JSON.stringify(pins, null, 2)}\n`);

  const server = new JsonRpcServer({ hostname: "127.0.0.1", port: PORT, provider: hre.network.provider });
  await server.listen();
  console.log(`READY http://127.0.0.1:${PORT} pins=${join(dir, "pins.json")} chainTime=${new Date(Number(await chainNow()) * 1000).toISOString()}`);
  await server.waitUntilClosed();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
