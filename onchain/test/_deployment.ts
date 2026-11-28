/**
 * A made-up Base Sepolia deployment for the app-client tests: nothing is deployed on Base Sepolia
 * yet, so lib/deployment.ts pins every address to null. Importing this module first points the app's
 * modules at these addresses; none of them exists on any chain. The tests put the code of locally
 * deployed contracts at them where the app's calldata names them (hardhat_setCode). The fund's
 * address is below the demo dollar's, as on a v4 pool with MAG7 as currency0, and each hook ends in
 * its permission bits (…28c0).
 */
import { encodeAbiParameters, keccak256 } from "viem";
import { setTestDeployment, type Deployment } from "../../lib/deployment";

const at = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;
const stateSlot = (poolId: `0x${string}`) => keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "uint256" }], [poolId, 6n]));
const fund = at(0xf0a1);
const dollar = at(0xf0d2);
const V4_POOL_ID = `0x${"4".repeat(64)}` as const;
const RANGE_POOL_ID = `0x${"6".repeat(64)}` as const;

export const TEST_DEPLOYMENT: Deployment = {
  registry: at(0xf001), fund, dollar, feed: at(0xf0f3), pool: at(0xf0b4), arbitrage: at(0xf0a5), lending: at(0xf0e6), callDesk: at(0xf0c7), putDesk: at(0xf0c8), sessionGuard: at(0xf05e), fundShare: at(0xf057),
  administrator: at(0xad01), relayer: at(0xad02), keeper: at(0xad03), faucet: at(0xad04),
  blocks: { fund: 1, pool: 1, v4Hook: 1, callDesk: 1, putDesk: 1 },
  poolLaunchedAt: "2026-09-25T05:08:37.000Z",
  v4Pool: { poolManager: at(0xf0c0), hook: at(0xa28c0), router: at(0xf0c1), asset: fund, dollar, assetIsCurrency0: true, poolId: V4_POOL_ID, stateSlot: stateSlot(V4_POOL_ID) },
  rangePool: { poolManager: at(0xf0c0), hook: at(0xb28c0), router: at(0xf0c1), asset: fund, dollar, assetIsCurrency0: true, poolId: RANGE_POOL_ID, stateSlot: stateSlot(RANGE_POOL_ID), arbitrage: at(0xf0a7) },
};

setTestDeployment(TEST_DEPLOYMENT);
