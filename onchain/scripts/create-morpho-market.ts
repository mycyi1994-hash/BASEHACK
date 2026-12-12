/**
 * Creates the Morpho Blue market that GrabitMorphoOracle prices: NVDAc (Coinbase tokenized NVIDIA)
 * as collateral against USDC, with Morpho's AdaptiveCurveIrm and a 62.5% LLTV, both enabled by
 * Morpho's governance on Base (checked on chain first). Creating a market is permissionless, moves
 * no funds and gives no one a role: it only registers the parameters, so any lender can then supply
 * USDC to it. While the US session is closed the oracle reverts MarketClosed, so borrowing and
 * liquidations in this market wait for the next session.
 *
 *   npm run morpho:market:fork   # Base mainnet fork in memory: deploys the guard and the oracle, creates the market, reads it back
 *   npm run morpho:market        # Base mainnet: needs GrabitMorphoOracle in deployments/base-mainnet.json
 *                                #   (deploy:mainnet-readonly --with-adapters) and DEPLOYER_PRIVATE_KEY; asks for a typed confirmation
 */
import hre from "hardhat";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { encodeAbiParameters, getAddress, keccak256, parseAbi, type Address, type Hex, type PublicClient, type WalletClient } from "viem";
import { BASE_MAINNET } from "../../lib/stocks/constituents";
import { USDC } from "../../lib/stocks/pool-prices";
import { ADAPTER_STOCK, adapterGuardArguments, morphoOracleArguments } from "./_adapters";
import { MAINNET_RECORD_PATH, type MainnetRecord } from "./_pins";
import { addressOfKey, confirmTyped } from "./_operator";

/** Morpho Blue and its AdaptiveCurveIrm on Base (docs.morpho.org, "Addresses"); the code is checked before anything is sent. */
export const MORPHO_BLUE = getAddress("0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb");
export const ADAPTIVE_CURVE_IRM = getAddress("0x46415998764C29aB2a25CbeA6254146D50D22687");
/** 62.5%: among the LLTVs Morpho's governance has enabled, the most conservative above 50% for a single stock. */
export const MARKET_LLTV = 625_000_000_000_000_000n;

const MORPHO_ABI = parseAbi([
  "function isIrmEnabled(address irm) view returns (bool)",
  "function isLltvEnabled(uint256 lltv) view returns (bool)",
  "function createMarket((address loanToken, address collateralToken, address oracle, address irm, uint256 lltv) marketParams)",
  "function market(bytes32 id) view returns (uint128 totalSupplyAssets, uint128 totalSupplyShares, uint128 totalBorrowAssets, uint128 totalBorrowShares, uint128 lastUpdate, uint128 fee)",
  "function idToMarketParams(bytes32 id) view returns (address loanToken, address collateralToken, address oracle, address irm, uint256 lltv)",
  "event CreateMarket(bytes32 indexed id, (address loanToken, address collateralToken, address oracle, address irm, uint256 lltv) marketParams)",
]);
const PARAMS_TYPE = [{ type: "tuple", components: [{ name: "loanToken", type: "address" }, { name: "collateralToken", type: "address" }, { name: "oracle", type: "address" }, { name: "irm", type: "address" }, { name: "lltv", type: "uint256" }] }] as const;

export type MarketParams = { loanToken: Address; collateralToken: Address; oracle: Address; irm: Address; lltv: bigint };
export const marketParams = (oracle: Address): MarketParams => ({ loanToken: getAddress(USDC.address), collateralToken: getAddress(ADAPTER_STOCK.token), oracle: getAddress(oracle), irm: ADAPTIVE_CURVE_IRM, lltv: MARKET_LLTV });
/** Morpho's market id: keccak256(abi.encode(marketParams)), as MarketParamsLib.id computes it. */
export const marketId = (params: MarketParams): Hex => keccak256(encodeAbiParameters(PARAMS_TYPE, [params]));

async function createMarket(publicClient: PublicClient, wallet: WalletClient, oracle: Address, confirm: (summary: string) => Promise<void>) {
  for (const [what, address] of [["Morpho Blue", MORPHO_BLUE], ["AdaptiveCurveIrm", ADAPTIVE_CURVE_IRM], ["GrabitMorphoOracle", oracle]] as const) {
    if (!(await publicClient.getCode({ address }))?.length) throw new Error(`${what} has no code at ${address} on this chain.`);
  }
  if (!(await publicClient.readContract({ address: MORPHO_BLUE, abi: MORPHO_ABI, functionName: "isIrmEnabled", args: [ADAPTIVE_CURVE_IRM] }))) throw new Error("Morpho Blue has not enabled the AdaptiveCurveIrm.");
  if (!(await publicClient.readContract({ address: MORPHO_BLUE, abi: MORPHO_ABI, functionName: "isLltvEnabled", args: [MARKET_LLTV] }))) throw new Error("Morpho Blue has not enabled a 62.5% LLTV.");
  const params = marketParams(oracle);
  const id = marketId(params);
  const existing = await publicClient.readContract({ address: MORPHO_BLUE, abi: MORPHO_ABI, functionName: "market", args: [id] });
  if (existing[4] !== 0n) {
    console.log(`The market already exists: ${id} (created at ${new Date(Number(existing[4]) * 1000).toISOString()}). Nothing sent.`);
    return { id, params, hash: null, block: null };
  }
  const gas = await publicClient.estimateContractGas({ address: MORPHO_BLUE, abi: MORPHO_ABI, functionName: "createMarket", args: [params], account: wallet.account! });
  const price = await publicClient.getGasPrice();
  await confirm(`Morpho Blue createMarket on ${BASE_MAINNET.name}:\n  loan       USDC   ${params.loanToken}\n  collateral NVDAc  ${params.collateralToken}\n  oracle     GrabitMorphoOracle ${params.oracle}\n  irm        AdaptiveCurveIrm ${params.irm}\n  lltv       62.5%\n  id         ${id}\n  gas        ${gas} at ${price} wei (about ${(Number(gas * price) / 1e18).toFixed(8)} ETH)`);
  const hash = await wallet.writeContract({ address: MORPHO_BLUE, abi: MORPHO_ABI, functionName: "createMarket", args: [params], account: wallet.account!, chain: wallet.chain });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`createMarket reverted: ${hash}`);
  // Read at the receipt's block: a load-balanced public RPC can answer "latest" from a node a block behind.
  const stored = await publicClient.readContract({ address: MORPHO_BLUE, abi: MORPHO_ABI, functionName: "idToMarketParams", args: [id], blockNumber: receipt.blockNumber });
  if (getAddress(stored[2]) !== params.oracle || stored[4] !== MARKET_LLTV) throw new Error("Morpho stored other parameters than the ones sent.");
  console.log(`created ${id} in block ${receipt.blockNumber} (${hash}), gas ${receipt.gasUsed}; Morpho reads it back with GrabitMorphoOracle ${params.oracle}.`);
  return { id, params, hash, block: Number(receipt.blockNumber) };
}

async function main() {
  const publicClient = (await hre.viem.getPublicClient()) as unknown as PublicClient;
  if (hre.network.name === "hardhat") {
    if (hre.network.config.chainId !== BASE_MAINNET.chainId) throw new Error("Run it with HARDHAT_CHAIN_ID=8453 (npm run morpho:market:fork sets it).");
    const rpc = process.env.FORK_RPC_URL || BASE_MAINNET.rpcUrl;
    await hre.network.provider.request({ method: "hardhat_reset", params: [{ forking: { jsonRpcUrl: rpc } }] });
    const [wallet] = (await hre.viem.getWalletClients()) as unknown as WalletClient[];
    const guard = await hre.viem.deployContract("GrabitSessionGuard", [...adapterGuardArguments()]);
    const oracle = await hre.viem.deployContract("GrabitMorphoOracle", [...morphoOracleArguments(guard.address)] as never);
    console.log(`fork of ${BASE_MAINNET.name} at block ${await publicClient.getBlockNumber()}, in memory only: guard ${guard.address}, oracle ${oracle.address}`);
    const { id } = await createMarket(publicClient, wallet, oracle.address, async summary => console.log(summary));
    const market = await publicClient.readContract({ address: MORPHO_BLUE, abi: MORPHO_ABI, functionName: "market", args: [id] });
    console.log(`market(${id}): lastUpdate ${market[4]}, supply ${market[0]}, borrow ${market[2]}: it exists and holds nothing.`);
    return;
  }
  if (hre.network.name !== "base") throw new Error("Run with --network base (npm run morpho:market does), or on the fork (npm run morpho:market:fork).");
  if (!existsSync(MAINNET_RECORD_PATH)) throw new Error("No deployments/base-mainnet.json: run npm run deploy:mainnet-readonly -- --with-adapters first.");
  const record = JSON.parse(readFileSync(MAINNET_RECORD_PATH, "utf8")) as MainnetRecord;
  const oracle = record.contracts.GrabitMorphoOracle?.address;
  if (!oracle) throw new Error("GrabitMorphoOracle is not in deployments/base-mainnet.json: run npm run deploy:mainnet-readonly -- --with-adapters first.");
  const deployerAddress = addressOfKey("DEPLOYER_PRIVATE_KEY");
  if (!deployerAddress) throw new Error("Set DEPLOYER_PRIVATE_KEY in onchain/.env (the Base mainnet deployer).");
  const wallet = (await hre.viem.getWalletClient(deployerAddress)) as unknown as WalletClient;
  const result = await createMarket(publicClient, wallet, getAddress(oracle), async summary => { console.log(summary); await confirmTyped("create market", "create the market"); });
  let hash: Hex | null = result.hash, block: number | null = result.block;
  if (!hash && !record.morphoMarket) {
    // Created by an earlier run that stopped before recording it: find the CreateMarket event from the oracle's deploy on.
    const [log] = await publicClient.getContractEvents({ address: MORPHO_BLUE, abi: MORPHO_ABI, eventName: "CreateMarket", args: { id: result.id }, fromBlock: BigInt(record.contracts.GrabitMorphoOracle!.block) });
    if (!log) throw new Error(`The market ${result.id} exists but its CreateMarket event was not found from block ${record.contracts.GrabitMorphoOracle!.block}.`);
    hash = log.transactionHash; block = Number(log.blockNumber);
  }
  if (hash && block !== null) {
    record.morphoMarket = { id: result.id, morpho: MORPHO_BLUE, loanToken: result.params.loanToken, collateralToken: result.params.collateralToken, oracle: result.params.oracle, irm: result.params.irm, lltv: MARKET_LLTV.toString(), transaction: hash, block };
    writeFileSync(MAINNET_RECORD_PATH, `${JSON.stringify(record, null, 2)}\n`);
    console.log(`recorded in ${MAINNET_RECORD_PATH} (morphoMarket). Morpho's app lists it at https://app.morpho.org/base/market/${result.id}`);
  }
}

main().catch(error => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; });
