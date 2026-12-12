/**
 * A made-up Base Sepolia deployment for tests that read the pinned contracts: nothing is deployed on
 * Base Sepolia yet, so lib/deployment.ts pins every address to null. Importing this module, first,
 * points the app's modules at these addresses (setTestDeployment); none of them exists on any chain.
 * The fund's address is below the demo dollar's, so MAG7 is currency0 in both v4 pools, and each
 * hook ends in its permission bits (…28c0).
 */
import { encodeAbiParameters, keccak256 } from "viem";
import { UNDEPLOYED_MAINNET, setTestDeployment, setTestMainnetBaseline } from "../../lib/deployment.ts";

const at = (n) => `0x${n.toString(16).padStart(40, "0")}`;
const stateSlot = (poolId) => keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "uint256" }], [poolId, 6n]));

const fund = at(0xf0a1);
const dollar = at(0xf0d2);
const V4_POOL_ID = `0x${"4".repeat(64)}`;
const RANGE_POOL_ID = `0x${"6".repeat(64)}`;

export const TEST_DEPLOYMENT = {
  registry: at(0xf001),
  fund,
  dollar,
  feed: at(0xf0f3),
  pool: at(0xf0b4),
  arbitrage: at(0xf0a5),
  lending: at(0xf0e6),
  sessionGuard: at(0xf05e),
  administrator: at(0xad01),
  relayer: at(0xad02),
  keeper: at(0xad03),
  faucet: at(0xad04),
  blocks: { fund: 41_844_113, pool: 41_854_080, v4Hook: 42_411_426 },
  poolLaunchedAt: "2026-09-25T05:08:37.000Z",
  v4Pool: {
    poolManager: at(0xf0c0), hook: at(0xa28c0), router: at(0xf0c1), asset: fund, dollar, assetIsCurrency0: true,
    poolId: V4_POOL_ID, stateSlot: stateSlot(V4_POOL_ID),
  },
  rangePool: {
    poolManager: at(0xf0c0), hook: at(0xb28c0), router: at(0xf0c1), asset: fund, dollar, assetIsCurrency0: true,
    poolId: RANGE_POOL_ID, stateSlot: stateSlot(RANGE_POOL_ID), arbitrage: at(0xf0a7),
  },
};

setTestDeployment(TEST_DEPLOYMENT);
// Base mainnet starts undeployed in every unit test, whatever lib/deployment-generated.ts pins.
setTestMainnetBaseline(UNDEPLOYED_MAINNET);

/** The names tests used for the pins before they moved to lib/deployment.ts. */
export const V4_POOL_DEPLOYMENT = TEST_DEPLOYMENT.v4Pool;
export const RANGE_POOL_DEPLOYMENT = TEST_DEPLOYMENT.rangePool;
export const RANGE_ARBITRAGES = [TEST_DEPLOYMENT.rangePool.arbitrage];
export const ACTIVITY_FIRST_BLOCK = TEST_DEPLOYMENT.blocks.fund;
export const POOL_LAUNCH_BLOCK = TEST_DEPLOYMENT.blocks.pool;
export const POOL_LAUNCHED_AT = TEST_DEPLOYMENT.poolLaunchedAt;
export const MARKOUT_FIRST_BLOCK = TEST_DEPLOYMENT.blocks.v4Hook;
export const MARKOUT_REGISTRY = TEST_DEPLOYMENT.registry;
