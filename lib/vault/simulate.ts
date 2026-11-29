/**
 * The in-kind vault (contracts/GrabitBasketVault.sol) against the real Coinbase tokenized stocks on
 * Base mainnet, by simulation on the live node. A Hardhat fork cannot execute B20 tokens (they are
 * native precompiles); the public Base node's `eth_simulateV1` can, with state overrides, and it
 * signs and sends nothing. This module is the pure part: the calls of each scenario and the reading
 * of the node's answers. `scripts/vault-simulate.mjs` (`npm run simulate:vault`) does the reads,
 * compiles the vault, runs the simulations and records
 * fixtures/base-tokenized-stocks/vault-simulation.json; tests/vault-simulation.test.mjs rebuilds every
 * call from the recorded inputs and reads the recorded answers again, with no network.
 *
 * `eth_simulateV1` (ethereum/execution-apis, "eth_simulateV1"): params `[{ blockStateCalls: [{
 * blockOverrides?, stateOverrides?, calls: [{ from, to?, data, … }] }], validation, traceTransfers },
 * blockTag]`; each `blockStateCalls` entry is one simulated block on top of the tag, state carries
 * from one to the next, and `stateOverrides` is `{ [address]: { balance?, nonce?, code?, state? |
 * stateDiff? } }` (`stateDiff` replaces only the slots named). With `validation: false` no signature,
 * nonce or fee is checked. A call with no `to` is a contract creation. Checked against
 * https://mainnet.base.org on 29 Nov 2026 (the recorded fixture is the node's own answer).
 *
 * What the simulation changes, and only inside the simulation:
 * - USDC's balance slot of the simulated account (FiatToken `balanceAndBlacklistStates`, slot 9; found
 *   by probing a holder's `balanceOf` against `keccak256(abi.encode(holder, 9))`), so it has USDC to
 *   buy with. Everything else is the chain's own state: the vault is deployed by its real constructor,
 *   the c-tokens are bought on their pinned Aerodrome pools through the real router, and the tokens
 *   move by their own `transfer` / `transferFrom`.
 * - In the multiplier scenario, a token's stored multiplier (B20 Asset storage, ERC-7201 namespace
 *   `base.b20.asset`, offset 1; base/base-std `test/lib/mocks/MockB20Storage.sol`, commit b97145b,
 *   confirmed live: the slot reads the value `multiplier()` returns).
 * - In the blocklist scenario, the vault's membership in the tokens' transfer policy (the Policy
 *   Registry precompile's `members[policyId][account]`, namespace offset 1, same source).
 */
import { decodeErrorResult, decodeFunctionResult, encodeAbiParameters, encodeDeployData, encodeFunctionData, getContractAddress, keccak256, pad, parseAbi, toHex, type Hex } from "viem";
import { WAD, type Basket } from "../stocks/basket";
import { CTOKEN_DECIMALS } from "../stocks/constituents";
import { ORACLE_REGISTRY } from "../stocks/oracle-registry";
import { USDC } from "../stocks/pool-prices";
import { AERO_ROUTER_ABI } from "../oneclick/aero";
import { buyCalls } from "../oneclick/route";

export const VAULT_ABI = parseAbi([
  "constructor(string name_, string symbol_, address[] tokens_, uint256[] initialUnits_)",
  "function tokens() view returns (address[])",
  "function initialUnits() view returns (uint256[])",
  "function holdingsPerShare() view returns (uint256[] units)",
  "function amountsFor(uint256 shares) view returns (uint256[] owed, uint256[] createIn, uint256[] redeemOut)",
  "function create(uint256 shares, uint256[] maxAmounts) returns (uint256[] amounts)",
  "function redeem(uint256 shares) returns (uint256[] amounts)",
  "function transfer(address to, uint256 value) returns (bool)",
  "function totalSupply() view returns (uint256)",
  "function balanceOf(address) view returns (uint256)",
  "function ROUNDING_ALLOWANCE() view returns (uint256)",
  "error InvalidBasket()", "error InvalidAmount()", "error InsufficientBalance()", "error InsufficientAllowance()", "error TransferFailed()", "error ExceedsMaximum()", "error Reentrancy()",
]);

/**
 * The B20 surface used here (base/base-std `src/interfaces/IB20.sol`, `IB20Asset.sol`, `IERC8056.sol`,
 * commit b97145b, 26 Oct 2026). `balanceOf`, `transfer` and allowances are raw units; `balanceOfUI` and
 * `toUIAmount` are the raw amount × `multiplier()` / 1e18 (ERC-8056, a display scale).
 */
export const B20_ABI = parseAbi([
  "function balanceOf(address account) view returns (uint256)",
  "function balanceOfUI(address account) view returns (uint256)",
  "function toUIAmount(uint256 rawAmount) view returns (uint256)",
  "function multiplier() view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function transfer(address to, uint256 amount) returns (bool)",
  "function policyId(bytes32 policyScope) view returns (uint64)",
  "function pausedFeatures() view returns (uint8[])",
  "error PolicyForbids(bytes32 policyScope, uint64 policyId)",
  "error ContractPaused(uint8 feature)",
  "error InsufficientBalance(address sender, uint256 balance, uint256 needed)",
  "error InsufficientAllowance(address spender, uint256 allowance, uint256 needed)",
]);

/** Base's Policy Registry precompile (base/base-std `src/StdPrecompiles.sol`). */
export const POLICY_REGISTRY = "0x8453000000000000000000000000000000000002";
export const POLICY_REGISTRY_ABI = parseAbi([
  "function isAuthorized(uint64 policyId, address account) view returns (bool)",
  "function policyExists(uint64 policyId) view returns (bool)",
  "function policyAdmin(uint64 policyId) view returns (address)",
]);
export const ORACLE_REGISTRY_ABI = parseAbi(["function getOracleParams(address token) view returns (uint256 multiplier, bool paused)"]);

/** The three policy scopes every transfer consults: the sender, the receiver and the caller (`keccak256` of the name, B20Constants.sol). */
export const TRANSFER_SCOPES = ["TRANSFER_SENDER_POLICY", "TRANSFER_RECEIVER_POLICY", "TRANSFER_EXECUTOR_POLICY"] as const;
export const scopeHash = (scope: string): Hex => keccak256(toHex(scope));
/** A policy ID's type is its top byte once the invert flag (bit 63) is cleared: 0 BLOCKLIST, 1 ALLOWLIST, 2 UNION, 3 INTERSECT; ID 0 is the built-in always-allow. */
export function policyKind(policyId: bigint): string {
  if (policyId === 0n) return "always-allow (unset)";
  const inverted = (policyId >> 63n) & 1n;
  const kind = ["blocklist", "allowlist", "union", "intersect"][Number((policyId & ((1n << 63n) - 1n)) >> 56n)] ?? "unknown";
  return inverted ? `inverted ${kind}` : kind;
}

const slotHex = (value: bigint): Hex => pad(toHex(value), { size: 32 });
const mappingSlot = (key: Hex, keyType: "address" | "uint64", base: bigint): bigint =>
  BigInt(keccak256(encodeAbiParameters([{ type: keyType }, { type: "uint256" }], [keyType === "address" ? key : BigInt(key), base] as never)));

/** Native USDC on Base keeps balances in slot 9 (`balanceAndBlacklistStates`; the top bit is the blacklist flag). */
export const USDC_BALANCE_SLOT = 9n;
export const usdcBalanceSlot = (account: string): Hex => slotHex(mappingSlot(account as Hex, "address", USDC_BALANCE_SLOT));
/** ERC-7201 `base.b20.asset`: `keccak256(abi.encode(uint256(keccak256("base.b20.asset")) - 1)) & ~0xff`; the multiplier is the second field. */
export const B20_ASSET_STORAGE = 0xfdc6d4552d1286ade4d9facdbf0fb50d2ec9b89a90e104f26fd277585e374b00n;
export const b20MultiplierSlot = (): Hex => slotHex(B20_ASSET_STORAGE + 1n);
/** ERC-7201 storage of the Policy Registry; `members` is the second field: `members[policyId][account]`. */
export const POLICY_REGISTRY_STORAGE = 0x00503aeb06982fa1fe3151dc68f90b3946c55c449dfd447e49dcaece71ba4a00n;
export const policyMemberSlot = (policyId: bigint, account: string): Hex =>
  slotHex(mappingSlot(account as Hex, "address", mappingSlot(toHex(policyId), "uint64", POLICY_REGISTRY_STORAGE + 1n)));

export const VAULT_SHARE = 1_000_000n;
export const VAULT_ROUNDING_ALLOWANCE = 4n;
/** The vault counts token base units; the app's fixing counts 1e-18 of a token per share. */
const UNIT_SCALE = 10n ** BigInt(18 - CTOKEN_DECIMALS);

/** Units per whole vault share, in the tokens' 8-decimal base units, from the app's own basket fixing (truncated). */
export const vaultUnits = (basket: Pick<Basket, "holdings">): bigint[] => basket.holdings.map(holding => holding.unitsWad / UNIT_SCALE);
/** The same arithmetic as `fixBasket`, for reference: `navMicros × weightBps × 1e18 / (10,000 × priceMicros)`. */
export const unitsWadFor = (navMicros: bigint, weightBps: number, priceMicros: bigint) => (navMicros * BigInt(weightBps) * WAD) / (10_000n * priceMicros);

/** `amountsFor(shares)` of an empty vault: each token's units × shares rounded up, and that plus the allowance. */
export function firstCreation(units: readonly bigint[], shares: bigint): { owed: bigint[]; createIn: bigint[] } {
  const owed = units.map(unit => { const product = unit * shares; return product / VAULT_SHARE + (product % VAULT_SHARE === 0n ? 0n : 1n); });
  return { owed, createIn: owed.map(amount => amount + VAULT_ROUNDING_ALLOWANCE) };
}

/** What redeeming `shares` pays of each token from holdings `held` at `supply`: the proportional amount rounded down, less the allowance. */
export function redemption(held: readonly bigint[], shares: bigint, supply: bigint): bigint[] {
  return held.map(balance => { const exact = (balance * shares) / supply; return exact > VAULT_ROUNDING_ALLOWANCE ? exact - VAULT_ROUNDING_ALLOWANCE : 0n; });
}

/**
 * The most shares the first creation can take from `available` of each token, rounded down to
 * `step` share units, or 0 when that is under one whole share (the vault refuses a smaller first creation).
 */
export function affordableShares(available: readonly bigint[], units: readonly bigint[], step: bigint = 10_000n): bigint {
  let shares: bigint | null = null;
  available.forEach((amount, index) => {
    const most = amount > VAULT_ROUNDING_ALLOWANCE ? ((amount - VAULT_ROUNDING_ALLOWANCE) * VAULT_SHARE) / units[index] : 0n;
    shares = shares === null || most < shares ? most : shares;
  });
  const rounded = ((shares ?? 0n) / step) * step;
  return rounded >= VAULT_SHARE ? rounded : 0n;
}

/**
 * A fingerprint of a Solidity source's code alone: comments removed and whitespace collapsed, then
 * keccak256. The recorded simulation carries the vault's; the test compares it with the contract in
 * the repository, so a change to the vault's logic needs a new run and a comment does not.
 */
export function solidityLogicHash(source: string): Hex {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, " ").replace(/\s+/g, " ").trim();
  return keccak256(toHex(code));
}

export type SimLeg = { symbol: string; token: string; amountIn: bigint; minOut: bigint };
export type SimulationInput = {
  /** The simulated buyer and creator: an address with no code, nonce 0 and no tokens at the block. */
  account: string;
  /** A second simulated account, which receives part of the shares and redeems them. */
  holder: string;
  /** The compiled creation bytecode of GrabitBasketVault, without constructor arguments. */
  creationCode: Hex;
  name: string;
  symbol: string;
  legs: SimLeg[];
  /** Base units of each token per whole share, in the legs' order. */
  units: bigint[];
  /** Shares the account creates, and how many of them it then moves to the holder. */
  shares: bigint;
  moved: bigint;
  /** The swaps' deadline (seconds). */
  deadline: bigint;
  /** The distinct transfer policy IDs of the tokens, read before the simulation. */
  policyIds: bigint[];
};

export type Step = { id: string; label: string; from: string; to: string | null; data: Hex };
export type StateOverrides = Record<string, { stateDiff: Record<string, Hex> }>;
export type SimBlock = { stateOverrides?: StateOverrides; steps: Step[] };
export type StepResult = { status: string; gasUsed: string; returnData: string; error?: { code?: number; message?: string; data?: string } | null };

/** The vault's address: the account's first contract creation (nonce 0). */
export const vaultAddress = (account: string): string => getContractAddress({ from: account as Hex, nonce: 0n }).toLowerCase();
export const deployData = (input: Pick<SimulationInput, "creationCode" | "name" | "symbol" | "legs" | "units">): Hex =>
  encodeDeployData({ abi: VAULT_ABI, bytecode: input.creationCode, args: [input.name, input.symbol, input.legs.map(leg => leg.token as Hex), input.units] });

const totalIn = (legs: readonly SimLeg[]) => legs.reduce((sum, leg) => sum + leg.amountIn, 0n);
const vaultCall = (functionName: "holdingsPerShare" | "totalSupply" | "tokens"): Hex => encodeFunctionData({ abi: VAULT_ABI, functionName });
const balanceOf = (owner: string): Hex => encodeFunctionData({ abi: B20_ABI, functionName: "balanceOf", args: [owner as Hex] });

/** The simulated account's USDC: exactly what the order spends. */
export const usdcOverride = (input: Pick<SimulationInput, "account" | "legs">): StateOverrides => ({ [USDC.address]: { stateDiff: { [usdcBalanceSlot(input.account)]: slotHex(totalIn(input.legs)) } } });

/**
 * Deploys the vault, buys every constituent with the one-click buy's own calls (one exact USDC approval
 * to the router, one `exactInputSingle` per stock, recipient the account), approves the vault for
 * exactly what the creation takes and creates the shares.
 */
function setupSteps(input: SimulationInput): Step[] {
  const { account } = input;
  const vault = vaultAddress(account);
  const [approval, ...swaps] = buyCalls(account, input.legs, input.deadline);
  const { createIn } = firstCreation(input.units, input.shares);
  return [
    { id: "deploy", label: "deploy GrabitBasketVault with the seven tokens and their units per share", from: account, to: null, data: deployData(input) },
    { id: "vault.tokens", label: "the vault's tokens", from: account, to: vault, data: vaultCall("tokens") },
    { id: "usdc.approve", label: `approve the Aerodrome router for exactly ${totalIn(input.legs)} USDC base units`, from: account, to: approval.to, data: approval.data as Hex },
    ...swaps.map((call, index): Step => ({ id: `swap:${input.legs[index].symbol}`, label: `buy ${input.legs[index].symbol} with ${input.legs[index].amountIn} USDC base units on its pinned pool`, from: account, to: call.to, data: call.data as Hex })),
    ...input.legs.map((leg): Step => ({ id: `bought:${leg.symbol}`, label: `${leg.symbol} the account holds after the swaps`, from: account, to: leg.token, data: balanceOf(account) })),
    { id: "usdc.left", label: "USDC the account has left", from: account, to: USDC.address, data: balanceOf(account) },
    { id: "vault.amountsFor", label: "what the vault quotes for this creation", from: account, to: vault, data: encodeFunctionData({ abi: VAULT_ABI, functionName: "amountsFor", args: [input.shares] }) },
    ...input.legs.map((leg, index): Step => ({ id: `approve:${leg.symbol}`, label: `approve the vault for exactly ${createIn[index]} ${leg.symbol} base units`, from: account, to: leg.token, data: encodeFunctionData({ abi: B20_ABI, functionName: "approve", args: [vault as Hex, createIn[index]] }) })),
    { id: "create", label: `create ${input.shares} share units in kind`, from: account, to: vault, data: encodeFunctionData({ abi: VAULT_ABI, functionName: "create", args: [input.shares, createIn] }) },
  ];
}

/** Reads of the vault and of each token for `owners`, labelled with `stage`. */
function readSteps(input: SimulationInput, stage: string, owners: { name: string; address: string }[], ui = false): Step[] {
  const vault = vaultAddress(input.account);
  return [
    ...owners.flatMap(owner => input.legs.map((leg): Step => ({ id: `${stage}:${owner.name}:${leg.symbol}`, label: `${leg.symbol} held by the ${owner.name} (${stage})`, from: input.account, to: leg.token, data: balanceOf(owner.address) }))),
    ...(ui ? input.legs.map((leg): Step => ({ id: `${stage}:vault-ui:${leg.symbol}`, label: `${leg.symbol} balanceOfUI of the vault (${stage})`, from: input.account, to: leg.token, data: encodeFunctionData({ abi: B20_ABI, functionName: "balanceOfUI", args: [vault as Hex] }) })) : []),
    { id: `${stage}:supply`, label: `vault shares outstanding (${stage})`, from: input.account, to: vault, data: vaultCall("totalSupply") },
    { id: `${stage}:perShare`, label: `holdingsPerShare() (${stage})`, from: input.account, to: vault, data: vaultCall("holdingsPerShare") },
  ];
}

const redeemStep = (input: SimulationInput, id: string, from: string, shares: bigint, who: string): Step =>
  ({ id, label: `the ${who} redeems ${shares} share units`, from, to: vaultAddress(input.account), data: encodeFunctionData({ abi: VAULT_ABI, functionName: "redeem", args: [shares] }) });

/**
 * The whole in-kind path in one simulated block: deploy, buy, create, move part of the shares to a
 * second account that redeems them, redeem the rest, with the balances read at each stage and the
 * tokens' transfer policies asked about the vault.
 */
export function mainScenario(input: SimulationInput): SimBlock[] {
  const { account, holder } = input;
  const vault = vaultAddress(account);
  const owners = [{ name: "account", address: account }, { name: "vault", address: vault }];
  return [{
    stateOverrides: usdcOverride(input),
    steps: [
      ...setupSteps(input),
      ...readSteps(input, "created", owners, true),
      { id: "move", label: `move ${input.moved} share units to the second account`, from: account, to: vault, data: encodeFunctionData({ abi: VAULT_ABI, functionName: "transfer", args: [holder as Hex, input.moved] }) },
      redeemStep(input, "redeem:holder", holder, input.moved, "second account"),
      ...readSteps(input, "holder-redeemed", [{ name: "holder", address: holder }, { name: "vault", address: vault }]),
      redeemStep(input, "redeem:account", account, input.shares - input.moved, "account"),
      ...readSteps(input, "end", [...owners, { name: "holder", address: holder }]),
      ...input.policyIds.flatMap(policyId => [{ name: "vault", address: vault }, { name: "account", address: account }, { name: "holder", address: holder }].map((who): Step => ({
        id: `policy:${policyId}:${who.name}`, label: `Policy Registry isAuthorized(${policyId}, ${who.name})`, from: account, to: POLICY_REGISTRY,
        data: encodeFunctionData({ abi: POLICY_REGISTRY_ABI, functionName: "isAuthorized", args: [policyId, who.address as Hex] }),
      }))),
    ],
  }];
}

export type MultiplierChange = { symbol: string; token: string; before: bigint; after: bigint };

/**
 * A multiplier change (a split or a reverse split, written to the token's storage in the simulation)
 * between creation and redemption: block 1 creates, block 2 changes the multipliers and redeems.
 */
export function multiplierScenario(input: SimulationInput, changes: readonly MultiplierChange[]): SimBlock[] {
  const { account } = input;
  const vault = vaultAddress(account);
  const multipliers = (stage: string): Step[] => changes.flatMap((change): Step[] => [
    { id: `${stage}:multiplier:${change.symbol}`, label: `${change.symbol} multiplier() (${stage})`, from: account, to: change.token, data: encodeFunctionData({ abi: B20_ABI, functionName: "multiplier" }) },
    { id: `${stage}:registry:${change.symbol}`, label: `Coinbase OracleRegistry getOracleParams(${change.symbol}) (${stage})`, from: account, to: ORACLE_REGISTRY, data: encodeFunctionData({ abi: ORACLE_REGISTRY_ABI, functionName: "getOracleParams", args: [change.token as Hex] }) },
  ]);
  const owners = [{ name: "account", address: account }, { name: "vault", address: vault }];
  return [
    { stateOverrides: usdcOverride(input), steps: [...setupSteps(input), ...multipliers("before"), ...readSteps(input, "before", owners, true)] },
    {
      stateOverrides: Object.fromEntries(changes.map(change => [change.token, { stateDiff: { [b20MultiplierSlot()]: slotHex(change.after) } }])),
      steps: [
        ...multipliers("after"), ...readSteps(input, "after", owners, true),
        { id: "after:amountsFor", label: "amountsFor(shares) after the change", from: account, to: vault, data: encodeFunctionData({ abi: VAULT_ABI, functionName: "amountsFor", args: [input.shares] }) },
        redeemStep(input, "redeem:account", account, input.shares, "account"),
        ...readSteps(input, "end", owners),
      ],
    },
  ];
}

/**
 * The issuer's transfer policy turned against the vault: block 1 creates, block 2 puts the vault on
 * the tokens' blocklist `policyId` (in the simulation's copy of the Policy Registry) and tries a
 * transfer to it, a redemption and a creation.
 */
export function blocklistScenario(input: SimulationInput, policyId: bigint): SimBlock[] {
  const { account, holder } = input;
  const vault = vaultAddress(account);
  const first = input.legs[0];
  const authorized = (stage: string): Step => ({ id: `${stage}:authorized`, label: `Policy Registry isAuthorized(${policyId}, vault) (${stage})`, from: account, to: POLICY_REGISTRY, data: encodeFunctionData({ abi: POLICY_REGISTRY_ABI, functionName: "isAuthorized", args: [policyId, vault as Hex] }) });
  return [
    { stateOverrides: usdcOverride(input), steps: [...setupSteps(input), authorized("before")] },
    {
      stateOverrides: { [POLICY_REGISTRY]: { stateDiff: { [policyMemberSlot(policyId, vault)]: slotHex(1n) } } },
      steps: [
        authorized("after"),
        { id: "blocked:transfer-in", label: `${first.symbol} transfer(vault, 1) from the account`, from: account, to: first.token, data: encodeFunctionData({ abi: B20_ABI, functionName: "transfer", args: [vault as Hex, 1n] }) },
        redeemStep(input, "blocked:redeem", account, input.shares, "account"),
        { id: "blocked:share-transfer", label: "the vault's own shares still move between holders", from: account, to: vault, data: encodeFunctionData({ abi: VAULT_ABI, functionName: "transfer", args: [holder as Hex, input.moved] }) },
        ...readSteps(input, "end", [{ name: "vault", address: vault }]),
      ],
    },
  ];
}

/** The `eth_simulateV1` parameters for a scenario at `blockTag`. */
export function simulateParams(blocks: readonly SimBlock[], blockTag: string): unknown[] {
  return [{
    blockStateCalls: blocks.map(block => ({
      ...(block.stateOverrides ? { stateOverrides: block.stateOverrides } : {}),
      calls: block.steps.map(step => ({ from: step.from, ...(step.to ? { to: step.to } : {}), data: step.data })),
    })),
    validation: false, traceTransfers: false,
  }, blockTag];
}

/* ------------------------------------------------------------------ reading the node's answers */

export type Check = { name: string; pass: boolean; detail: string };
type Results = Map<string, StepResult>;

/** Pairs each step with the node's result for it, block by block; throws when the shapes differ. */
export function pairResults(blocks: readonly SimBlock[], answer: readonly { calls?: StepResult[] }[]): Results {
  if (!Array.isArray(answer) || answer.length !== blocks.length) throw new Error("The node did not answer every simulated block.");
  const results: Results = new Map();
  blocks.forEach((block, index) => {
    const calls = answer[index]?.calls;
    if (!Array.isArray(calls) || calls.length !== block.steps.length) throw new Error("The node did not answer every simulated call.");
    block.steps.forEach((step, position) => results.set(step.id, calls[position]));
  });
  return results;
}

const ok = (result: StepResult | undefined): result is StepResult => !!result && result.status === "0x1";
const uint = (results: Results, id: string): bigint => { const result = results.get(id); if (!ok(result)) throw new Error(`${id} did not succeed.`); return BigInt(result.returnData); };
const uints = (results: Results, id: string): bigint[] => { const result = results.get(id); if (!ok(result)) throw new Error(`${id} did not succeed.`); return [...decodeFunctionResult({ abi: VAULT_ABI, functionName: "holdingsPerShare", data: result.returnData as Hex })]; };
const same = (a: readonly bigint[], b: readonly bigint[]) => a.length === b.length && a.every((value, index) => value === b[index]);
const text = (values: readonly bigint[]) => values.map(String).join(", ");

/** The name of a revert, from the vault's and the B20 tokens' errors; the raw data when it is neither. */
export function revertName(result: StepResult | undefined): string | null {
  if (!result || result.status === "0x1") return null;
  const data = (result.returnData && result.returnData !== "0x" ? result.returnData : result.error?.data) ?? "0x";
  for (const abi of [VAULT_ABI, B20_ABI]) {
    try {
      const decoded = decodeErrorResult({ abi, data: data as Hex });
      return decoded.args?.length ? `${decoded.errorName}(${decoded.args.map(String).join(", ")})` : decoded.errorName;
    } catch { /* not this ABI */ }
  }
  return data === "0x" ? (result.error?.message ?? "reverted with no data") : data;
}

export type MainReport = {
  vault: string;
  usdcIn: string;
  usdcLeft: string;
  shares: string;
  moved: string;
  legs: {
    symbol: string; token: string; usdcIn: string; minOut: string; bought: string; units: string; delivered: string; holderReceived: string; accountReceived: string;
    /** Base units that stay in the vault at the end: the creation's and the redemptions' rounding allowances. */
    dust: string;
    /** What the account holds at the end, having bought, created and redeemed. */
    accountEnd: string;
    perShareAfterCreate: string; vaultUiAfterCreate: string;
  }[];
  gas: { deploy: string; approveUsdc: string; swaps: string; approveVault: string; create: string; moveShares: string; redeemHolder: string; redeemAccount: string };
  checks: Check[];
};

const gasOf = (results: Results, ids: string[]) => ids.reduce((sum, id) => sum + BigInt(results.get(id)?.gasUsed ?? "0x0"), 0n).toString();

/** Reads the main scenario's answers into amounts and checks. Throws only when a read it needs is missing. */
export function readMain(input: SimulationInput, results: Results): MainReport {
  const symbols = input.legs.map(leg => leg.symbol);
  const column = (prefix: string) => symbols.map(symbol => uint(results, `${prefix}:${symbol}`));
  const { owed, createIn } = firstCreation(input.units, input.shares);
  const failed = [...results].filter(([, result]) => result.status !== "0x1").map(([id, result]) => `${id}: ${revertName(result)}`);
  const checks: Check[] = [{ name: "every simulated call succeeded", pass: failed.length === 0, detail: failed.length ? failed.join("; ") : `${results.size} calls` }];
  if (failed.length) return { vault: vaultAddress(input.account), usdcIn: totalIn(input.legs).toString(), usdcLeft: "", shares: input.shares.toString(), moved: input.moved.toString(), legs: [], gas: { deploy: "0", approveUsdc: "0", swaps: "0", approveVault: "0", create: "0", moveShares: "0", redeemHolder: "0", redeemAccount: "0" }, checks };

  const vaultTokens = decodeFunctionResult({ abi: VAULT_ABI, functionName: "tokens", data: results.get("vault.tokens")!.returnData as Hex }).map(token => token.toLowerCase());
  checks.push({ name: "the constructor accepted the seven B20 tokens (code 0xef)", pass: vaultTokens.join() === input.legs.map(leg => leg.token.toLowerCase()).join(), detail: vaultTokens.join(", ") });

  const routerOut = symbols.map(symbol => decodeFunctionResult({ abi: AERO_ROUTER_ABI, functionName: "exactInputSingle", data: results.get(`swap:${symbol}`)!.returnData as Hex }));
  const bought = column("bought");
  checks.push({ name: "each swap delivered what the router reported, at or above its minimum", pass: same(bought, routerOut) && bought.every((amount, index) => amount >= input.legs[index].minOut), detail: `bought ${text(bought)}; minimums ${text(input.legs.map(leg => leg.minOut))}` });
  const usdcLeft = uint(results, "usdc.left");
  checks.push({ name: "the swaps spent exactly the approved USDC", pass: usdcLeft === 0n, detail: `${usdcLeft} USDC base units left of ${totalIn(input.legs)}` });

  const [quotedOwed, quotedIn] = decodeFunctionResult({ abi: VAULT_ABI, functionName: "amountsFor", data: results.get("vault.amountsFor")!.returnData as Hex });
  checks.push({ name: "amountsFor(shares) is units × shares rounded up, plus the allowance", pass: same([...quotedOwed], owed) && same([...quotedIn], createIn), detail: `createIn ${text([...quotedIn])}` });

  const created = decodeFunctionResult({ abi: VAULT_ABI, functionName: "create", data: results.get("create")!.returnData as Hex });
  const accountAfterCreate = column("created:account");
  const vaultAfterCreate = column("created:vault");
  const delivered = bought.map((amount, index) => amount - accountAfterCreate[index]);
  checks.push({ name: "creation moved exactly the quoted amount of every token (B20 transfers are exact in raw units)", pass: same(delivered, createIn) && same(vaultAfterCreate, createIn) && same([...created], createIn), detail: `delivered ${text(delivered)}` });
  const supplyAfterCreate = uint(results, "created:supply");
  const perShare = uints(results, "created:perShare");
  checks.push({ name: "holdingsPerShare() is the vault's raw balance × 10^6 / supply, at least the initial units", pass: supplyAfterCreate === input.shares && same(perShare, vaultAfterCreate.map(balance => (balance * VAULT_SHARE) / input.shares)) && perShare.every((value, index) => value >= input.units[index]), detail: `per share ${text(perShare)}; initial units ${text(input.units)}` });
  const vaultUi = column("created:vault-ui");

  const holderExpected = redemption(vaultAfterCreate, input.moved, input.shares);
  const holderPaid = decodeFunctionResult({ abi: VAULT_ABI, functionName: "redeem", data: results.get("redeem:holder")!.returnData as Hex });
  const holderReceived = column("holder-redeemed:holder");
  const vaultAfterHolder = column("holder-redeemed:vault");
  checks.push({ name: "the second account's redemption paid its share of every token, rounded down less the allowance, exactly", pass: same(holderReceived, holderExpected) && same([...holderPaid], holderExpected) && same(vaultAfterHolder, vaultAfterCreate.map((balance, index) => balance - holderExpected[index])), detail: `received ${text(holderReceived)}` });

  const rest = input.shares - input.moved;
  const accountExpected = redemption(vaultAfterHolder, rest, rest);
  const accountPaid = decodeFunctionResult({ abi: VAULT_ABI, functionName: "redeem", data: results.get("redeem:account")!.returnData as Hex });
  const accountEnd = column("end:account");
  const holderEnd = column("end:holder");
  const dust = column("end:vault");
  const accountReceived = accountEnd.map((amount, index) => amount - accountAfterCreate[index]);
  checks.push({ name: "the account's redemption of the rest paid its share exactly", pass: same(accountReceived, accountExpected) && same([...accountPaid], accountExpected), detail: `received ${text(accountReceived)}` });
  checks.push({ name: "no shares are left and the per-share view falls back to the initial units", pass: uint(results, "end:supply") === 0n && same(uints(results, "end:perShare"), input.units), detail: `supply ${uint(results, "end:supply")}` });
  checks.push({ name: "every token is accounted for: account + second account + vault = bought", pass: bought.every((amount, index) => accountEnd[index] + holderEnd[index] + dust[index] === amount), detail: `left in the vault ${text(dust)}` });
  // The creation delivers the allowance on top of what is owed; the last redemption of the whole supply pays the balance less the allowance.
  checks.push({ name: `the tokens came back within rounding: the allowance of ${VAULT_ROUNDING_ALLOWANCE} base units of each stays in the vault, nothing more`, pass: dust.every(amount => amount <= VAULT_ROUNDING_ALLOWANCE), detail: `left in the vault ${text(dust)}` });

  const authorized = input.policyIds.flatMap(policyId => ["vault", "account", "holder"].map(who => ({ policyId, who, result: BigInt(results.get(`policy:${policyId}:${who}`)!.returnData) === 1n })));
  checks.push({ name: "the tokens' transfer policies authorize the vault and both accounts", pass: authorized.every(entry => entry.result), detail: authorized.map(entry => `${entry.policyId}/${entry.who}: ${entry.result}`).join(", ") });

  return {
    vault: vaultAddress(input.account), usdcIn: totalIn(input.legs).toString(), usdcLeft: usdcLeft.toString(), shares: input.shares.toString(), moved: input.moved.toString(),
    legs: input.legs.map((leg, index) => ({
      symbol: leg.symbol, token: leg.token, usdcIn: leg.amountIn.toString(), minOut: leg.minOut.toString(), bought: bought[index].toString(), units: input.units[index].toString(),
      delivered: delivered[index].toString(), holderReceived: holderReceived[index].toString(), accountReceived: accountReceived[index].toString(), dust: dust[index].toString(), accountEnd: accountEnd[index].toString(),
      perShareAfterCreate: perShare[index].toString(), vaultUiAfterCreate: vaultUi[index].toString(),
    })),
    gas: {
      deploy: gasOf(results, ["deploy"]), approveUsdc: gasOf(results, ["usdc.approve"]), swaps: gasOf(results, symbols.map(symbol => `swap:${symbol}`)), approveVault: gasOf(results, symbols.map(symbol => `approve:${symbol}`)),
      create: gasOf(results, ["create"]), moveShares: gasOf(results, ["move"]), redeemHolder: gasOf(results, ["redeem:holder"]), redeemAccount: gasOf(results, ["redeem:account"]),
    },
    checks,
  };
}

export type MultiplierReport = {
  changes: { symbol: string; multiplierBefore: string; multiplierAfter: string; registryAfter: string; vaultRaw: string; vaultRawAfter: string; vaultUiBefore: string; vaultUiAfter: string; perShareBefore: string; perShareAfter: string; redeemed: string }[];
  checks: Check[];
};

/** Reads the multiplier scenario: the vault's raw accounting must not move when a token's multiplier does. */
export function readMultiplier(input: SimulationInput, changes: readonly MultiplierChange[], results: Results): MultiplierReport {
  const symbols = input.legs.map(leg => leg.symbol);
  const column = (prefix: string) => symbols.map(symbol => uint(results, `${prefix}:${symbol}`));
  const failed = [...results].filter(([, result]) => result.status !== "0x1").map(([id, result]) => `${id}: ${revertName(result)}`);
  const checks: Check[] = [{ name: "every simulated call succeeded", pass: failed.length === 0, detail: failed.length ? failed.join("; ") : `${results.size} calls` }];
  if (failed.length) return { changes: [], checks };
  const rawBefore = column("before:vault");
  const rawAfter = column("after:vault");
  const uiBefore = column("before:vault-ui");
  const uiAfter = column("after:vault-ui");
  const perShareBefore = uints(results, "before:perShare");
  const perShareAfter = uints(results, "after:perShare");
  const accountBefore = column("after:account");
  const accountEnd = column("end:account");
  const redeemed = accountEnd.map((amount, index) => amount - accountBefore[index]);
  const registry = (stage: string, symbol: string) => decodeFunctionResult({ abi: ORACLE_REGISTRY_ABI, functionName: "getOracleParams", data: results.get(`${stage}:registry:${symbol}`)!.returnData as Hex })[0];
  const rows = changes.map(change => {
    const index = symbols.indexOf(change.symbol);
    return {
      symbol: change.symbol, multiplierBefore: uint(results, `before:multiplier:${change.symbol}`).toString(), multiplierAfter: uint(results, `after:multiplier:${change.symbol}`).toString(), registryAfter: registry("after", change.symbol).toString(),
      vaultRaw: rawBefore[index].toString(), vaultRawAfter: rawAfter[index].toString(), vaultUiBefore: uiBefore[index].toString(), vaultUiAfter: uiAfter[index].toString(),
      perShareBefore: perShareBefore[index].toString(), perShareAfter: perShareAfter[index].toString(), redeemed: redeemed[index].toString(),
    };
  });
  checks.push({ name: "the override changed multiplier() and what Coinbase's OracleRegistry reports", pass: changes.every(change => uint(results, `before:multiplier:${change.symbol}`) === change.before && uint(results, `after:multiplier:${change.symbol}`) === change.after && registry("after", change.symbol) === change.after), detail: rows.map(row => `${row.symbol} ${row.multiplierBefore} → ${row.multiplierAfter}`).join(", ") });
  checks.push({ name: "balanceOf(vault) is raw units and did not move with the multiplier", pass: same(rawBefore, rawAfter), detail: `raw ${text(rawAfter)}` });
  checks.push({ name: "balanceOfUI(vault) is the raw balance × multiplier / 1e18, before and after", pass: symbols.every((symbol, index) => { const change = changes.find(entry => entry.symbol === symbol); return !change || (uiBefore[index] === (rawBefore[index] * change.before) / WAD && uiAfter[index] === (rawAfter[index] * change.after) / WAD); }), detail: rows.map(row => `${row.symbol} UI ${row.vaultUiBefore} → ${row.vaultUiAfter}`).join(", ") });
  checks.push({ name: "holdingsPerShare() did not move with the multiplier: it counts raw units", pass: same(perShareBefore, perShareAfter), detail: `per share ${text(perShareAfter)}` });
  const expected = redemption(rawBefore, input.shares, input.shares);
  const [, , redeemOut] = decodeFunctionResult({ abi: VAULT_ABI, functionName: "amountsFor", data: results.get("after:amountsFor")!.returnData as Hex });
  checks.push({ name: "redeeming after the change paid the same raw amounts as before it", pass: same(redeemed, expected) && same([...redeemOut], expected), detail: `redeemed ${text(redeemed)}` });
  return { changes: rows, checks };
}

export type BlocklistReport = { policyId: string; authorizedBefore: boolean; authorizedAfter: boolean; transferIn: string | null; redeem: string | null; shareTransfer: string | null; vaultHolds: string[]; checks: Check[] };

/** Reads the blocklist scenario: with the vault on the issuer's blocklist, tokens cannot enter or leave it. */
export function readBlocklist(input: SimulationInput, policyId: bigint, results: Results): BlocklistReport {
  const flag = (id: string) => ok(results.get(id)) && BigInt(results.get(id)!.returnData) === 1n;
  const transferIn = revertName(results.get("blocked:transfer-in"));
  const redeem = revertName(results.get("blocked:redeem"));
  const shareTransfer = revertName(results.get("blocked:share-transfer"));
  const vaultHolds = input.legs.map(leg => { const result = results.get(`end:vault:${leg.symbol}`); return ok(result) ? BigInt(result.returnData).toString() : ""; });
  const { createIn } = firstCreation(input.units, input.shares);
  const checks: Check[] = [
    { name: "the vault is authorized before the override and not after it", pass: flag("before:authorized") && ok(results.get("after:authorized")) && !flag("after:authorized"), detail: `policy ${policyId}` },
    { name: "a token transfer to the blocklisted vault reverts PolicyForbids on the receiver scope", pass: !!transferIn && transferIn.startsWith(`PolicyForbids(${scopeHash("TRANSFER_RECEIVER_POLICY")}`), detail: transferIn ?? "did not revert" },
    { name: "redeem() reverts (the vault reports TransferFailed): no holder can leave in kind", pass: redeem === "TransferFailed", detail: redeem ?? "did not revert" },
    { name: "the vault's own shares still transfer, and its holdings are untouched", pass: shareTransfer === null && same(vaultHolds.map(BigInt), createIn), detail: `vault holds ${vaultHolds.join(", ")}` },
  ];
  return { policyId: policyId.toString(), authorizedBefore: flag("before:authorized"), authorizedAfter: flag("after:authorized"), transferIn, redeem, shareTransfer, vaultHolds, checks };
}

/* ------------------------------------------------------------------ the figures the pages quote */

export type VaultSimulationSummary = {
  recordedAt: string;
  blockNumber: number;
  blockTime: string;
  /** keccak256 of the vault's source with comments and whitespace removed (`solidityLogicHash`). */
  logicHash: string;
  usdcMicros: string;
  shares: string;
  moved: string;
  /** Base units (8 decimals) of each token: bought, delivered to the vault, returned by the two redemptions, left in the vault. */
  legs: { symbol: string; bought: string; delivered: string; returned: string; left: string }[];
  gas: MainReport["gas"];
  multiplier: { symbol: string; before: string; after: string; vaultRawBefore: string; vaultRawAfter: string; vaultUiBefore: string; vaultUiAfter: string }[];
  blocklist: { policyId: string; policyKind: string; transferIn: string; redeem: string };
  checks: { passed: number; total: number };
};

/** The recorded run in the few figures the Integrations page and the README quote. */
export function vaultSimulationSummary(run: { recordedAt: string; blockNumber: number; blockTime: string; budgetMicros: bigint | string; logicHash: string; policyKind: string; report: { main: MainReport; multiplier: MultiplierReport; blocklist: BlocklistReport } }): VaultSimulationSummary {
  const { main, multiplier, blocklist } = run.report;
  const checks = [...main.checks, ...multiplier.checks, ...blocklist.checks];
  return {
    recordedAt: run.recordedAt, blockNumber: run.blockNumber, blockTime: run.blockTime, logicHash: run.logicHash, usdcMicros: run.budgetMicros.toString(), shares: main.shares, moved: main.moved,
    legs: main.legs.map(leg => ({ symbol: leg.symbol, bought: leg.bought, delivered: leg.delivered, returned: (BigInt(leg.holderReceived) + BigInt(leg.accountReceived)).toString(), left: leg.dust })),
    gas: main.gas,
    multiplier: multiplier.changes.map(row => ({ symbol: row.symbol, before: row.multiplierBefore, after: row.multiplierAfter, vaultRawBefore: row.vaultRaw, vaultRawAfter: row.vaultRawAfter, vaultUiBefore: row.vaultUiBefore, vaultUiAfter: row.vaultUiAfter })),
    // The scope's hash is left out of the page's copy: the error's name says which check refused.
    blocklist: { policyId: blocklist.policyId, policyKind: run.policyKind, transferIn: (blocklist.transferIn ?? "").replace(/\(.*$/, ""), redeem: blocklist.redeem ?? "" },
    checks: { passed: checks.filter(check => check.pass).length, total: checks.length },
  };
}

/** The text of lib/vault/recorded.ts for a summary. */
export const recordedSource = (summary: VaultSimulationSummary) => `/**
 * Written by scripts/vault-simulate.mjs (npm run simulate:vault) from the run recorded in
 * fixtures/base-tokenized-stocks/vault-simulation.json; do not edit by hand.
 * tests/vault-simulation.test.mjs fails when it differs from that record.
 */
import type { VaultSimulationSummary } from "./simulate";

export const VAULT_SIMULATION: VaultSimulationSummary = ${JSON.stringify(summary, null, 2)};
`;

const tokenText = (units: string) => { const value = BigInt(units); return `${value / 100_000_000n}.${(value % 100_000_000n).toString().padStart(8, "0")}`; };
const wadText = (wad: string) => (Number(BigInt(wad) / 10n ** 12n) / 1e6).toFixed(4);
const count = (value: string) => Number(value).toLocaleString("en-US");

export const README_MARKERS = { start: "<!-- vault-simulation:start (written by npm run simulate:vault) -->", end: "<!-- vault-simulation:end -->" } as const;

/** The README's account of the recorded run, between `README_MARKERS`; the script rewrites it with each recording. */
export function readmeBlock(summary: VaultSimulationSummary): string {
  const shares = (units: string) => (Number(units) / 1e6).toFixed(2);
  return [
    README_MARKERS.start,
    `Recorded at Base mainnet block ${summary.blockNumber} (${summary.blockTime.replace(".000Z", "Z")}): a simulated account with $${Number(summary.usdcMicros) / 1e6} of simulated USDC`,
    `deployed the vault, bought the seven tokens through the Aerodrome router, created ${shares(summary.shares)} shares in kind and`,
    `redeemed them (${shares(summary.moved)} from a second account, the rest from the first). ${summary.checks.passed} of ${summary.checks.total} checks passed.`,
    "",
    "| Token | Bought on Aerodrome | Delivered to the vault | Returned on redemption | Left in the vault |",
    "| --- | --- | --- | --- | --- |",
    ...summary.legs.map(leg => `| ${leg.symbol} | ${tokenText(leg.bought)} | ${tokenText(leg.delivered)} | ${tokenText(leg.returned)} | ${tokenText(leg.left)} |`),
    "",
    `Gas in the simulation: deployment ${count(summary.gas.deploy)}, the seven swaps ${count(summary.gas.swaps)}, \`create\` ${count(summary.gas.create)},`,
    `the two \`redeem\` calls ${count(summary.gas.redeemHolder)} and ${count(summary.gas.redeemAccount)}.`,
    "",
    `- **Multiplier.** ${summary.multiplier.map(row => `${row.symbol}'s multiplier set from ${wadText(row.before)} to ${wadText(row.after)}`).join(" and ")} between creation and`,
    "  redemption (written to the tokens' storage in the simulation): `balanceOf(vault)` and `holdingsPerShare()` did not",
    `  change (${summary.multiplier.map(row => `${row.symbol} ${row.vaultRawBefore} → ${row.vaultRawAfter} base units, \`balanceOfUI\` ${row.vaultUiBefore} → ${row.vaultUiAfter}`).join("; ")}),`,
    "  and the redemption paid the same amounts. B20 balances are raw units; the multiplier is a display scale (ERC-8056).",
    `- **Transfer policy.** All seven tokens use transfer policy ${summary.blocklist.policyId} (a ${summary.blocklist.policyKind}) for sender, receiver and caller, and it`,
    "  authorizes the vault's address today. With the vault placed on it in the simulation, a transfer to the vault",
    `  reverted \`${summary.blocklist.transferIn}\` and \`redeem\` reverted \`${summary.blocklist.redeem}\`: the tokens' issuer could freeze everything such a vault holds.`,
    README_MARKERS.end,
  ].join("\n");
}

/** `readme` with the block between the markers replaced; throws when the markers are missing. */
export function withReadmeBlock(readme: string, summary: VaultSimulationSummary): string {
  const start = readme.indexOf(README_MARKERS.start);
  const end = readme.indexOf(README_MARKERS.end);
  if (start < 0 || end < start) throw new Error("README.md has no vault-simulation markers.");
  return `${readme.slice(0, start)}${readmeBlock(summary)}${readme.slice(end + README_MARKERS.end.length)}`;
}
