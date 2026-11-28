import "@nomicfoundation/hardhat-toolbox-viem";
import "dotenv/config";
import type { HardhatUserConfig } from "hardhat/config";
import { Resolver } from "hardhat/internal/solidity/resolver";
import { BASE_MAINNET, RAILS } from "./scripts/_deployment";

// Solidity imports of packages resolve from `paths.root` below, the repository root, whose
// node_modules hold the app's packages. The Uniswap v4 sources are a dependency of this package, so
// a package the root does not have is looked up in onchain/node_modules as well.
const resolver = Resolver.prototype as unknown as { _resolveNodeModulesFileFromProjectRoot(fileName: string): string };
const resolveFromRoot = resolver._resolveNodeModulesFileFromProjectRoot;
resolver._resolveNodeModulesFileFromProjectRoot = function (this: unknown, fileName: string) {
  try {
    return resolveFromRoot.call(this, fileName);
  } catch {
    return require.resolve(fileName, { paths: [__dirname] });
  }
};

/**
 * Two independent keys, by design (see contracts/README.md):
 *
 *   ADMIN_PRIVATE_KEY    cold  — administrator of the contracts. Role changes, pause.
 *   RELAYER_PRIVATE_KEY  hot   — publisher on the NAV registry. Publish only.
 *
 * A leaked relayer key can publish records. It cannot pause or re-assign roles. That separation is the whole point — never merge them.
 */
const ADMIN_PRIVATE_KEY = process.env.ADMIN_PRIVATE_KEY ?? "";
const RELAYER_PRIVATE_KEY = process.env.RELAYER_PRIVATE_KEY ?? "";

const accounts = [ADMIN_PRIVATE_KEY, RELAYER_PRIVATE_KEY].filter(
  (key): key is string => /^0x[0-9a-fA-F]{64}$/.test(key),
);
/**
 * Base mainnet, for the read-only set only (scripts/deploy-mainnet-readonly.ts): a deployer key of
 * its own, holding a few dollars of ETH and no role on anything it deploys. Never the testnet keys.
 */
const DEPLOYER_PRIVATE_KEY = process.env.DEPLOYER_PRIVATE_KEY ?? "";
const mainnetAccounts = /^0x[0-9a-fA-F]{64}$/.test(DEPLOYER_PRIVATE_KEY) ? [DEPLOYER_PRIVATE_KEY] : [];

const SOLC_SETTINGS = {
  optimizer: { enabled: true, runs: 200 },
  // Verification needs the exact metadata the deployed bytecode carries.
  metadata: { bytecodeHash: "ipfs" },
};

const config: HardhatUserConfig = {
  solidity: {
    compilers: [{ version: "0.8.28", settings: SOLC_SETTINGS }],
    // The two Uniswap v4 hooks keep a value from beforeSwap to afterSwap in transient storage
    // (EIP-1153), which needs Cancun; Base runs it, as does the PoolManager they live in.
    overrides: Object.fromEntries(["GrabitRwaLiquidityHook", "GrabitRangeLiquidityHook"].map(name => [
      `contracts/${name}.sol`,
      { version: "0.8.28", settings: { ...SOLC_SETTINGS, evmVersion: "cancun" } },
    ])),
  },
  // The project root is the repository root so the contracts stay where
  // contracts/README.md already points to them. Build output stays in onchain/.
  paths: {
    root: "..",
    sources: "contracts",
    tests: "onchain/test",
    cache: "onchain/cache",
    artifacts: "onchain/artifacts",
  },
  networks: {
    // A forked node can report Base Sepolia's chain id, so the app and wallets accept it (HARDHAT_CHAIN_ID=84532).
    // HARDHAT_INITIAL_DATE (ISO) starts the in-process chain at another date, to check that the
    // time-travel tests still pass later in the calendar (onchain/README.md, "Date-robust tests").
    hardhat: {
      ...(process.env.HARDHAT_CHAIN_ID ? { chainId: Number(process.env.HARDHAT_CHAIN_ID) } : {}),
      ...(process.env.HARDHAT_INITIAL_DATE ? { initialDate: process.env.HARDHAT_INITIAL_DATE } : {}),
    },
    baseSepolia: {
      url: process.env.BASE_SEPOLIA_RPC_URL || RAILS.baseSepolia.rpcUrl,
      chainId: RAILS.baseSepolia.chainId,
      accounts,
    },
    base: {
      url: process.env.BASE_MAINNET_RPC_URL || BASE_MAINNET.rpcUrl,
      chainId: BASE_MAINNET.chainId,
      accounts: mainnetAccounts,
    },
  },
  // Basescan verifies sources through the Etherscan v2 API, one key for every chain
  // (hardhat-verify knows baseSepolia and base). Without a key use `npm run verify:export`
  // and Basescan's manual Standard JSON upload.
  etherscan: {
    apiKey: process.env.ETHERSCAN_API_KEY ?? "",
  },
  sourcify: { enabled: false },
};

export default config;
