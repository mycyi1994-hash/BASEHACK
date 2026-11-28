/**
 * What a deployment costs on an OP-stack chain (Base, Base Sepolia): the L2 execution gas at the
 * network's fee, plus the L1 data fee the GasPriceOracle predeploy charges for each transaction's
 * bytes. Read-only: every function here only calls views.
 */
import { formatEther, parseAbi, type Address, type PublicClient } from "viem";

/** OP-stack GasPriceOracle predeploy, the same address on every OP-stack chain. */
export const GAS_PRICE_ORACLE: Address = "0x420000000000000000000000000000000000000F";
const ORACLE_ABI = parseAbi(["function getL1FeeUpperBound(uint256 unsignedTxSize) view returns (uint256)"]);

/**
 * Chainlink ETH / USD on Base mainnet (docs.chain.link, "Price Feed Addresses", Base; 8 decimals).
 * Read on 28 Nov 2026: a plain eth_call of description() over mainnet.base.org reverted every time
 * (its aggregator reports "DualAggregator 1.0.0"), while viem's readContract through the same RPC and
 * a Hardhat fork answered "ETH / USD". So readEthUsd insists on "ETH / USD" whenever description()
 * answers, and otherwise checks decimals, the aggregator's type and a plausible, fresh answer.
 */
export const BASE_ETH_USD_FEED: Address = "0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70";
const FEED_ABI = parseAbi([
  "function description() view returns (string)",
  "function decimals() view returns (uint8)",
  "function version() view returns (uint256)",
  "function aggregator() view returns (address)",
  "function typeAndVersion() view returns (string)",
  "function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
]);

/** Bytes an unsigned EIP-1559 transaction adds around its input (type, chain id, nonce, fees, gas, to, value, access list). */
const TX_OVERHEAD_BYTES = 120;

export interface PlannedTx {
  id: string;
  label: string;
  /** The gas limit the script sends with. */
  gasLimit: bigint;
  /** The gas a rehearsal measured, when known; the estimate uses it, else the limit. */
  gasUsed?: bigint;
  inputBytes: number;
}

export interface CostEstimate {
  transactions: number;
  gas: bigint;
  maxFeePerGas: bigint;
  /** L2 execution: gas × maxFeePerGas. */
  l2Wei: bigint;
  /** L1 data: the oracle's upper bound per transaction, or null where the chain has no oracle (a local Hardhat chain). */
  l1Wei: bigint | null;
  totalWei: bigint;
  /** totalWei with the margin applied: what the deployer should hold. */
  requiredWei: bigint;
  margin: number;
}

/** The oracle's L1 fee upper bound for a transaction of `inputBytes`, or null without an oracle. */
export async function l1FeeUpperBound(client: PublicClient, inputBytes: number): Promise<bigint | null> {
  const code = await client.getCode({ address: GAS_PRICE_ORACLE });
  if (!code || code === "0x") return null;
  return client.readContract({ address: GAS_PRICE_ORACLE, abi: ORACLE_ABI, functionName: "getL1FeeUpperBound", args: [BigInt(inputBytes + TX_OVERHEAD_BYTES)] });
}

/** The fee a transaction sent now would pay at most per gas: viem's EIP-1559 estimate, else the gas price. */
export async function maxFeePerGas(client: PublicClient): Promise<bigint> {
  try {
    const fees = await client.estimateFeesPerGas();
    if (fees.maxFeePerGas) return fees.maxFeePerGas;
  } catch {
    // fall through to the legacy price
  }
  return client.getGasPrice();
}

/** What `plan` costs at the network's fees now, with `margin` (1.5 = 50% more) for fee moves and retries. */
export async function estimateCost(client: PublicClient, plan: PlannedTx[], margin = 1.5): Promise<CostEstimate> {
  const fee = await maxFeePerGas(client);
  let gas = 0n;
  let l1: bigint | null = 0n;
  for (const tx of plan) {
    gas += tx.gasUsed ?? tx.gasLimit;
    const bound: bigint | null = l1 === null ? null : await l1FeeUpperBound(client, tx.inputBytes);
    l1 = bound === null || l1 === null ? null : l1 + bound;
  }
  const l2Wei = gas * fee;
  const totalWei = l2Wei + (l1 ?? 0n);
  const requiredWei = (totalWei * BigInt(Math.round(margin * 100))) / 100n;
  return { transactions: plan.length, gas, maxFeePerGas: fee, l2Wei, l1Wei: l1, totalWei, requiredWei, margin };
}

export const eth = (wei: bigint, digits = 6) => `${Number(formatEther(wei)).toFixed(digits)} ETH`;

export interface EthUsd {
  feed: Address;
  /** USD per ETH, 8 decimals. */
  answer: bigint;
  updatedAt: number;
  description: string | null;
  checks: string[];
}

/**
 * ETH/USD from Chainlink on Base mainnet, checked on chain before it is used: "ETH / USD" when
 * description() answers; otherwise 8 decimals, an aggregator that names itself one, and an answer
 * between $100 and $100,000 updated within the last day.
 */
export async function readEthUsd(client: PublicClient, feed: Address = BASE_ETH_USD_FEED): Promise<EthUsd> {
  const checks: string[] = [];
  const read = <T>(functionName: string, address: Address = feed) =>
    client.readContract({ address, abi: FEED_ABI, functionName: functionName as never }) as Promise<T>;
  let description: string | null = null;
  try {
    description = await read<string>("description");
  } catch {
    description = null;
  }
  if (description !== null && description !== "ETH / USD") throw new Error(`${feed} describes itself as "${description}", not "ETH / USD".`);
  checks.push(description === null ? "description() reverts (none on this aggregator)" : `description() = "${description}"`);
  const decimals = await read<number>("decimals");
  if (decimals !== 8) throw new Error(`${feed} has ${decimals} decimals, not 8.`);
  checks.push("decimals() = 8");
  const aggregator = await read<Address>("aggregator");
  const type = await read<string>("typeAndVersion", aggregator).catch(() => "");
  if (description === null && !/Aggregator/.test(type)) throw new Error(`${feed}'s aggregator ${aggregator} does not name itself an aggregator ("${type}").`);
  checks.push(`aggregator() ${aggregator} is "${type || "unnamed"}"`);
  const [, answer, , updatedAt] = await read<readonly [bigint, bigint, bigint, bigint, bigint]>("latestRoundData");
  const block = await client.getBlock();
  if (answer < 100n * 10n ** 8n || answer > 100_000n * 10n ** 8n) throw new Error(`${feed} answers ${answer}, outside $100–$100,000 a share of ETH.`);
  if (block.timestamp - updatedAt > 86_400n) throw new Error(`${feed} was last updated ${block.timestamp - updatedAt} s ago.`);
  checks.push(`answer $${(Number(answer) / 1e8).toFixed(2)}, updated ${block.timestamp - updatedAt} s before block ${block.number}`);
  return { feed, answer, updatedAt: Number(updatedAt), description, checks };
}

/** Dollars for `wei` at an 8-decimal ETH/USD answer. */
export const usdOf = (wei: bigint, ethUsd: bigint): number => Number((wei * ethUsd) / 10n ** 8n) / 1e18;
