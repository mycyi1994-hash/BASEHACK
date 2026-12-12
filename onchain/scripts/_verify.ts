/**
 * Source verification for a deployment record, two ways:
 *
 *   exportVerification  writes what Basescan's manual "Verify and publish" form asks for (the exact
 *                       solc Standard JSON input, compiler version and ABI-encoded constructor
 *                       arguments) to deployments/verification/<network>/, so no API key is needed;
 *   verifyOnExplorer    submits each contract through hardhat-verify (Etherscan v2 API, one key for
 *                       Base and Base Sepolia) when ETHERSCAN_API_KEY is set, and says "already
 *                       verified" instead of failing.
 *
 * Uniswap's PoolManager is Uniswap's own, already verified, and skipped.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HardhatRuntimeEnvironment } from "hardhat/types";
import { encodeAbiParameters, type AbiParameter } from "viem";

export const VERIFIABLE = {
  GrabitNavRegistry: "contracts/GrabitNavRegistry.sol:GrabitNavRegistry",
  GrabitDemoDollar: "contracts/GrabitDemoDollar.sol:GrabitDemoDollar",
  GrabitBasketFund: "contracts/GrabitBasketFund.sol:GrabitBasketFund",
  GrabitNavFeed: "contracts/GrabitNavFeed.sol:GrabitNavFeed",
  GrabitSessionGuard: "contracts/GrabitSessionGuard.sol:GrabitSessionGuard",
  GrabitMag7Pool: "contracts/GrabitMag7Pool.sol:GrabitMag7Pool",
  GrabitNavArbitrage: "contracts/GrabitNavArbitrage.sol:GrabitNavArbitrage",
  GrabitLendingMarket: "contracts/GrabitLendingMarket.sol:GrabitLendingMarket",
  GrabitCallDesk: "contracts/GrabitCallDesk.sol:GrabitCallDesk",
  GrabitPutDesk: "contracts/GrabitPutDesk.sol:GrabitPutDesk",
  GrabitRwaLiquidityHook: "contracts/GrabitRwaLiquidityHook.sol:GrabitRwaLiquidityHook",
  GrabitV4Router: "contracts/GrabitV4Router.sol:GrabitV4Router",
  GrabitRangeLiquidityHook: "contracts/GrabitRangeLiquidityHook.sol:GrabitRangeLiquidityHook",
  GrabitRangeArbitrage: "contracts/GrabitRangeArbitrage.sol:GrabitRangeArbitrage",
  GrabitFeedNav: "contracts/GrabitFeedNav.sol:GrabitFeedNav",
  GrabitIndexFactory: "contracts/GrabitIndexFactory.sol:GrabitIndexFactory",
  // The Base mainnet set's second guard (SessionMode.FeedHours) and its optional indicative value.
  GrabitSessionGuardFeedHours: "contracts/GrabitSessionGuard.sol:GrabitSessionGuard",
  GrabitIndicativeNav: "contracts/GrabitIndicativeNav.sol:GrabitIndicativeNav",
  // The optional reference integrations (deploy:mainnet-readonly --with-adapters).
  GrabitSessionGuardNvda: "contracts/GrabitSessionGuard.sol:GrabitSessionGuard",
  GrabitMorphoOracle: "contracts/adapters/GrabitMorphoOracle.sol:GrabitMorphoOracle",
  GrabitGuardedAggregator: "contracts/adapters/GrabitGuardedAggregator.sol:GrabitGuardedAggregator",
  SessionAwareConsumer: "contracts/examples/SessionAwareConsumer.sol:SessionAwareConsumer",
} as const;

type Contracts = Record<string, { address: string; constructorArgs: unknown[] } | undefined>;
export interface VerificationTarget {
  key: string;
  name: string;
  chainId: number;
  explorer: string;
}

/** Recorded arguments (numbers kept as decimal strings in JSON) in the types the ABI encoder takes. */
export function typedArgs(inputs: readonly AbiParameter[], args: readonly unknown[]): unknown[] {
  const convert = (type: string, value: unknown): unknown => {
    if (type.endsWith("[]")) return (value as unknown[]).map(item => convert(type.slice(0, -2), item));
    if (/^u?int\d*$/.test(type)) return BigInt(value as string | number | bigint);
    // The adapters' `strict` flag is recorded as text, like every other argument.
    if (type === "bool") return value === true || value === "true";
    return value;
  };
  return inputs.map((input, index) => convert(input.type, args[index]));
}

/** Writes the manual-upload files for every verifiable contract in `contracts`. Returns the directory. */
export async function exportVerification(hre: HardhatRuntimeEnvironment, contracts: Contracts, target: VerificationTarget, log: (line: string) => void = console.log, outDir = join(__dirname, "..", "deployments", "verification", target.key)): Promise<string> {
  mkdirSync(outDir, { recursive: true });
  for (const [name, fullyQualifiedName] of Object.entries(VERIFIABLE)) {
    const record = contracts[name];
    if (!record) continue;
    const buildInfo = await hre.artifacts.getBuildInfo(fullyQualifiedName);
    if (!buildInfo) throw new Error(`No build info for ${fullyQualifiedName}. Run \`npm run build\` first.`);
    const artifact = await hre.artifacts.readArtifact(fullyQualifiedName);
    const constructor = artifact.abi.find((item: { type: string }) => item.type === "constructor") as { inputs: AbiParameter[] } | undefined;
    const encodedArgs = constructor ? encodeAbiParameters(constructor.inputs, typedArgs(constructor.inputs, record.constructorArgs) as never[]).slice(2) : "";
    writeFileSync(join(outDir, `${name}.standard-input.json`), `${JSON.stringify(buildInfo.input, null, 2)}\n`);
    writeFileSync(join(outDir, `${name}.txt`), [
      `network               ${target.name} (chain ${target.chainId})`,
      `address               ${record.address}`,
      `explorer              ${target.explorer}/address/${record.address}`,
      `contract name         ${fullyQualifiedName}`,
      `compiler              v${buildInfo.solcLongVersion}`,
      `optimizer             ${buildInfo.input.settings.optimizer?.enabled ? `enabled, ${buildInfo.input.settings.optimizer?.runs} runs` : "disabled"}`,
      `evm version           ${buildInfo.input.settings.evmVersion ?? "compiler default"}`,
      "license               MIT",
      `constructor args      ${encodedArgs || "(none)"}`,
      "",
    ].join("\n"));
    log(`  ${name.padEnd(26)} ${record.address}`);
  }
  return outDir;
}

/** Verifies every contract in `contracts` on Basescan through hardhat-verify; needs ETHERSCAN_API_KEY. */
export async function verifyOnExplorer(hre: HardhatRuntimeEnvironment, contracts: Contracts, log: (line: string) => void = console.log): Promise<{ verified: string[]; failed: string[] }> {
  const verified: string[] = [];
  const failed: string[] = [];
  for (const [name, contract] of Object.entries(VERIFIABLE)) {
    const record = contracts[name];
    if (!record) continue;
    const artifact = await hre.artifacts.readArtifact(contract);
    const constructor = artifact.abi.find((item: { type: string }) => item.type === "constructor") as { inputs: AbiParameter[] } | undefined;
    const constructorArguments = constructor ? typedArgs(constructor.inputs, record.constructorArgs).map(value => (typeof value === "bigint" ? value.toString() : Array.isArray(value) ? value.map(item => (typeof item === "bigint" ? item.toString() : item)) : value)) : [];
    try {
      await hre.run("verify:verify", { address: record.address, constructorArguments, contract });
      verified.push(name);
      log(`  verified  ${name.padEnd(26)} ${record.address}`);
    } catch (error) {
      const message = String((error as Error).message ?? error);
      if (/already verified/i.test(message)) {
        verified.push(name);
        log(`  verified  ${name.padEnd(26)} ${record.address} (already)`);
      } else {
        failed.push(name);
        log(`  FAILED    ${name.padEnd(26)} ${record.address}: ${message.split("\n")[0]}`);
      }
    }
  }
  return { verified, failed };
}
