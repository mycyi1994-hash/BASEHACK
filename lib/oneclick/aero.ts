/**
 * The Aerodrome Slipstream contracts the one-click basket buy routes through on Base mainnet (8453).
 *
 * The pinned c-token/USDC pools (lib/stocks/pool-prices.ts) all name the factory
 * 0x9cb220581b91b0c83223012fe69688b92ad07a76 in `factory()`. That factory is not one of the three in
 * aerodrome-finance/slipstream's README (0x5e7BB104…, 0xaDe65c38…, 0xf8f2eB49…; each of their routers
 * and quoters answers `factory()` with one of those); it is the Base deployment of the Dromos Labs
 * "Metadex Slipstream" (aero.xyz) repository, dromos-labs/metadex-slipstream-public,
 * deployment-addresses/cl-base.json, read 28 Nov 2026:
 *
 * - `clFactory` 0x9CB220581b91b0C83223012FE69688b92aD07a76 (the pools' factory),
 * - `swapRouter` 0x9Ee35Bf1bd69a03c6F0393582030fCe8Bb93D418, whose constructor arguments are that
 *   factory and WETH 0x4200…0006; on chain its `factory()` answers the pools' factory and `WETH9()`
 *   0x4200…0006 (fixtures/base-tokenized-stocks/aero-router-read.json),
 * - `metaquoter` 0x1dDfeC5058180C207F55BB77D95AcDd0d8227868.
 *
 * The router is the repository's SwapRouter (contracts/periphery/SwapRouter.sol, ISwapRouter): Uniswap
 * v3's `exactInputSingle` with `int24 tickSpacing` in place of `uint24 fee`. It pulls the input with
 * `transferFrom` from the caller, so the caller approves the router.
 *
 * The metaquoter's source is not in the public repository. Its function
 * `quoteExactInputSingleV3(address pool, address tokenIn, uint256 amountIn, uint160 sqrtPriceLimitX96)
 * returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed)` is the ABI
 * another integrator uses against the same address (ldeso/hydrex-keeper src/abi.ts, "Aero's Slipstream
 * SwapRouter and Metaquoter, from Aero's security docs"). It is checked here, not trusted: a live
 * `eth_call` of it for every pinned pool returned amounts that agree with each pool's `slot0` price
 * after its fee, and an `eth_simulateV1` of approve + `exactInputSingle` through the router for the same
 * input received exactly the quoted amount of the c-token (fixtures/base-tokenized-stocks/
 * aero-quotes.json, recorded by scripts/one-click-record.mjs). ⚠️VERIFY against Aero's own docs
 * (aero.xyz security page) when it can be read: it could not be fetched from this environment.
 */
import { decodeFunctionResult, encodeFunctionData, parseAbi, type Hex } from "viem";
import { POOL_FACTORY, USDC } from "../stocks/pool-prices";

export const AERO_SWAP_ROUTER = "0x9ee35bf1bd69a03c6f0393582030fce8bb93d418";
export const AERO_QUOTER = "0x1ddfec5058180c207f55bb77d95acdd0d8227868";
/** The factory the router names; equal to the pinned pools' factory (checked on chain before each quote). */
export const AERO_ROUTER_FACTORY = POOL_FACTORY;
export const BASE_WETH = "0x4200000000000000000000000000000000000006";

export const AERO_ROUTER_ABI = parseAbi([
  "function exactInputSingle((address tokenIn, address tokenOut, int24 tickSpacing, address recipient, uint256 deadline, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountOut)",
  "function factory() view returns (address)",
  "function WETH9() view returns (address)",
]);
export const AERO_QUOTER_ABI = parseAbi([
  "function quoteExactInputSingleV3(address pool, address tokenIn, uint256 amountIn, uint160 sqrtPriceLimitX96) returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed)",
]);
export const POOL_FEE_ABI = parseAbi(["function fee() view returns (uint24)"]);
export const ERC20_ABI = parseAbi([
  "function approve(address spender, uint256 amount) returns (bool)",
  "function balanceOf(address owner) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
]);

export type SwapLeg = { token: string; tickSpacing: number; recipient: string; deadline: bigint; amountIn: bigint; amountOutMinimum: bigint };

/** USDC in, the c-token out, to the buyer's own wallet, with its minimum and deadline; no price limit. */
export function exactInputSingleData(leg: SwapLeg): Hex {
  return encodeFunctionData({
    abi: AERO_ROUTER_ABI, functionName: "exactInputSingle",
    args: [{ tokenIn: USDC.address as Hex, tokenOut: leg.token as Hex, tickSpacing: leg.tickSpacing, recipient: leg.recipient as Hex, deadline: leg.deadline, amountIn: leg.amountIn, amountOutMinimum: leg.amountOutMinimum, sqrtPriceLimitX96: 0n }],
  });
}

/** The exact USDC approval to the router: the order's total, never unlimited. */
export const approveUsdcData = (amount: bigint): Hex => encodeFunctionData({ abi: ERC20_ABI, functionName: "approve", args: [AERO_SWAP_ROUTER as Hex, amount] });

export const quoteData = (pool: string, amountIn: bigint): Hex => encodeFunctionData({ abi: AERO_QUOTER_ABI, functionName: "quoteExactInputSingleV3", args: [pool as Hex, USDC.address as Hex, amountIn, 0n] });

export function decodeQuote(data: string): { amountOut: bigint; sqrtPriceX96After: bigint; ticksCrossed: number } {
  const [amountOut, sqrtPriceX96After, ticksCrossed] = decodeFunctionResult({ abi: AERO_QUOTER_ABI, functionName: "quoteExactInputSingleV3", data: data as Hex });
  return { amountOut, sqrtPriceX96After, ticksCrossed: Number(ticksCrossed) };
}

/** A Slipstream pool's `fee()` in pips (millionths): 216 is 0.0216%. */
export const feePercentText = (pips: number) => `${(pips / 10_000).toFixed(pips % 100 === 0 ? 2 : 4).replace(/0+$/, "").replace(/\.$/, "")}%`;
