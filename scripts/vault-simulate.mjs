/**
 * The in-kind vault against the real Coinbase tokenized stocks, simulated on the live Base node.
 * Nothing is signed or sent, and no key is read: `eth_call` reads and three `eth_simulateV1` requests
 * to https://mainnet.base.org, all at one pinned block.
 *
 *   npm run simulate:vault            # run, print the report, record the fixture
 *   npm run simulate:vault -- --dry   # run and print, record nothing
 *
 * 1. Main (one `eth_simulateV1` call): a simulated account is given USDC (a balance-slot override on
 *    the USDC contract, in the simulation only), deploys GrabitBasketVault by its real constructor
 *    with the seven c-tokens and units per share from the app's own $100 fixing at the block, buys
 *    the seven real c-tokens on their pinned Aerodrome pools through the real router with the
 *    one-click buy's own calls, approves the vault for the exact amounts, creates shares in kind,
 *    moves part of them to a second account that redeems them, and redeems the rest.
 * 2. Multiplier: the same creation, then a 2-for-1 split of one token and a 1-for-2 reverse split of
 *    another written to the tokens' multiplier storage, then the redemption.
 * 3. Blocklist: the same creation, then the vault put on the tokens' transfer blocklist in the
 *    simulation's copy of Base's Policy Registry, then a transfer to it and a redemption.
 *
 * The calls and the reading of the answers are lib/vault/simulate.ts. The vault is compiled here with
 * the contracts' own compiler (onchain/node_modules/solc, the Hardhat build's version and settings),
 * so `npm ci` in onchain/ is needed once. Recorded: fixtures/base-tokenized-stocks/vault-simulation.json,
 * with the few figures the Integrations page quotes in lib/vault/recorded.ts and the README's block.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { decodeFunctionResult, encodeFunctionData, keccak256, toHex } from "viem";
import { AERO_QUOTER, AERO_ROUTER_ABI, AERO_SWAP_ROUTER, POOL_FEE_ABI, decodeQuote, quoteData } from "../lib/oneclick/aero.ts";
import { ONE_CLICK_DEFAULTS, basketLegs, minimumOut, orderDeadline, splitOrder } from "../lib/oneclick/route.ts";
import { fixBasket, formatMicros } from "../lib/stocks/basket.ts";
import { readChainlinkPrices } from "../lib/stocks/chainlink-prices.ts";
import { BASE_MAINNET, COINBASE_STOCKS, CTOKEN_DECIMALS } from "../lib/stocks/constituents.ts";
import { batch, blockTimeOf, hex, quantity } from "../lib/stocks/mainnet.ts";
import { POOL_FACTORY, USDC, differenceBps, poolPriceMicros } from "../lib/stocks/pool-prices.ts";
import {
  B20_ABI, POLICY_REGISTRY, POLICY_REGISTRY_ABI, TRANSFER_SCOPES, VAULT_ROUNDING_ALLOWANCE, affordableShares, blocklistScenario, mainScenario, multiplierScenario, pairResults, policyKind,
  readBlocklist, readMain, readMultiplier, recordedSource, scopeHash, simulateParams, solidityLogicHash, vaultAddress, vaultSimulationSummary, vaultUnits, withReadmeBlock,
} from "../lib/vault/simulate.ts";

const RPC = BASE_MAINNET.rpcUrl;
const DRY = process.argv.includes("--dry");
const FIXTURE = new URL("../fixtures/base-tokenized-stocks/vault-simulation.json", import.meta.url);
/** The few recorded figures the Integrations page and the README quote, written from the same run. */
const RECORDED = new URL("../lib/vault/recorded.ts", import.meta.url);
const README = new URL("../README.md", import.meta.url);
/** Simulated USDC the account buys with, in base units (6 decimals): $200, so about two $100 shares. */
const BUDGET_MICROS = 200_000_000n;
const NAV_PER_SHARE_MICROS = 100_000_000n;
/** Two addresses with no code, no nonce and no tokens on Base: the hash of a label, never a key. */
const account = `0x${keccak256(toHex("grabit vault simulation: account")).slice(-40)}`;
const holder = `0x${keccak256(toHex("grabit vault simulation: second account")).slice(-40)}`;
const pause = (ms = 450) => new Promise(resolve => setTimeout(resolve, ms));

/** The vault's creation bytecode, compiled as the Hardhat build compiles it (solc 0.8.28, optimizer 200 runs, paris). */
function compileVault() {
  const require = createRequire(import.meta.url);
  let solc;
  try { solc = require("../onchain/node_modules/solc"); } catch { throw new Error("The Solidity compiler is not installed: run `npm ci` in onchain/ first."); }
  const path = "contracts/GrabitBasketVault.sol";
  const source = readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const settings = { optimizer: { enabled: true, runs: 200 }, metadata: { bytecodeHash: "ipfs" }, evmVersion: "paris", outputSelection: { "*": { "*": ["evm.bytecode.object"] } } };
  const output = JSON.parse(solc.compile(JSON.stringify({ language: "Solidity", sources: { [path]: { content: source } }, settings })));
  const errors = (output.errors ?? []).filter(entry => entry.severity === "error");
  if (errors.length) throw new Error(errors.map(entry => entry.formattedMessage).join("\n"));
  const creationCode = `0x${output.contracts[path].GrabitBasketVault.evm.bytecode.object}`;
  // When Hardhat has built the contracts, its artifact must be the same bytes.
  const artifact = new URL("../onchain/artifacts/contracts/GrabitBasketVault.sol/GrabitBasketVault.json", import.meta.url);
  const hardhatMatches = existsSync(artifact) ? JSON.parse(readFileSync(artifact, "utf8")).bytecode === creationCode : null;
  if (hardhatMatches === false) throw new Error("The compiled vault differs from Hardhat's artifact; rebuild with `npx hardhat compile` in onchain/.");
  return { creationCode, compiler: solc.version(), settings: { optimizer: settings.optimizer, evmVersion: settings.evmVersion }, sourceSha256: createHash("sha256").update(source).digest("hex"), logicHash: solidityLogicHash(source), creationCodeSha256: createHash("sha256").update(creationCode).digest("hex"), hardhatArtifactMatches: hardhatMatches };
}

let id = 0;
/** One JSON-RPC request; a rate-limit answer (-32007, 25 calls a second) is retried after a pause. */
async function rpc(method, params) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const response = await fetch(RPC, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }), signal: AbortSignal.timeout(30_000) });
    const body = await response.json();
    if (body.error?.code === -32007) { await pause(1_300); continue; }
    if (body.error) throw Object.assign(new Error(`${method}: ${body.error.message}`), { data: body.error.data });
    return body.result;
  }
  throw new Error(`${method}: the Base RPC kept answering with its rate limit.`);
}

const tokensText = (amount, digits = CTOKEN_DECIMALS) => { const value = BigInt(amount); const scale = 10n ** BigInt(digits); return `${value / scale}.${(value % scale).toString().padStart(digits, "0")}`; };
const usd = micros => `$${formatMicros(BigInt(micros), 2)}`;

const compiled = compileVault();

// Every read below is at one block: the one the feeds were read at.
const feeds = await readChainlinkPrices();
const tag = `0x${feeds.blockNumber.toString(16)}`;
const call = (to, data) => ({ method: "eth_call", params: [{ to, data }, tag] });
const read = async calls => { await pause(); return batch(calls, fetch); };
const vault = vaultAddress(account);

const target = basketLegs({ kind: "mag7" });
if (!("legs" in target)) throw new Error(target.problem);
const amounts = splitOrder(BUDGET_MICROS, target.legs);

const [chainId, header, accountNonce, accountCode, vaultCode, holderCode, routerFactory] = await read([
  { method: "eth_chainId", params: [] }, { method: "eth_getBlockByNumber", params: [tag, false] },
  { method: "eth_getTransactionCount", params: [account, tag] }, { method: "eth_getCode", params: [account, tag] }, { method: "eth_getCode", params: [vault, tag] }, { method: "eth_getCode", params: [holder, tag] },
  call(AERO_SWAP_ROUTER, encodeFunctionData({ abi: AERO_ROUTER_ABI, functionName: "factory" })),
]);
if (quantity(chainId) !== BigInt(BASE_MAINNET.chainId)) throw new Error("The RPC is not Base mainnet (8453).");
if (quantity(accountNonce) !== 0n || hex(accountCode) !== "0x" || hex(vaultCode) !== "0x" || hex(holderCode) !== "0x") throw new Error("The simulated addresses are not empty on Base.");
if (`0x${hex(routerFactory).slice(-40)}`.toLowerCase() !== POOL_FACTORY) throw new Error("The router no longer names the pinned pools' factory.");
const blockTime = blockTimeOf(header);

// Per token: the quoter's answer for its leg, the pool's price and fee, the token's code, multiplier,
// transfer policies and pause, and that neither simulated account holds any.
const perToken = [];
for (const [index, leg] of target.legs.entries()) {
  const results = await read([
    call(AERO_QUOTER, quoteData(leg.pool, amounts[index])),
    call(leg.pool, "0x3850c7bd"), call(leg.pool, encodeFunctionData({ abi: POOL_FEE_ABI, functionName: "fee" })),
    { method: "eth_getCode", params: [leg.token, tag] },
    call(leg.token, encodeFunctionData({ abi: B20_ABI, functionName: "multiplier" })),
    call(leg.token, encodeFunctionData({ abi: B20_ABI, functionName: "pausedFeatures" })),
    ...TRANSFER_SCOPES.map(scope => call(leg.token, encodeFunctionData({ abi: B20_ABI, functionName: "policyId", args: [scopeHash(scope)] }))),
    call(leg.token, encodeFunctionData({ abi: B20_ABI, functionName: "balanceOf", args: [account] })),
  ]);
  const [quote, slot0, fee, code, multiplier, paused, sender, receiver, executor, held] = results.map(hex);
  if (BigInt(held) !== 0n) throw new Error(`The simulated account already holds ${leg.symbol}.`);
  const feed = feeds.prices.find(price => price.symbol === leg.symbol);
  const spotMicros = poolPriceMicros(BigInt(`0x${slot0.slice(2, 66)}`), BigInt(USDC.address) < BigInt(leg.token));
  perToken.push({
    symbol: leg.symbol, token: leg.token, pool: leg.pool, code, feed: feed.feed, feedAnswer: feed.answer, feedUpdatedAt: feed.updatedAt, navMicros: feed.priceMicros,
    poolSpotMicros: spotMicros.toString(), poolGapBps: differenceBps(spotMicros, BigInt(feed.priceMicros)), poolFeePips: Number(BigInt(fee)),
    amountIn: amounts[index].toString(), quotedOut: decodeQuote(quote).amountOut.toString(), minOut: minimumOut(decodeQuote(quote).amountOut, ONE_CLICK_DEFAULTS.maxSlippageBps).toString(),
    multiplier: BigInt(multiplier).toString(), pausedFeatures: decodeFunctionResult({ abi: B20_ABI, functionName: "pausedFeatures", data: paused }).map(Number),
    transferPolicies: { sender: BigInt(sender).toString(), receiver: BigInt(receiver).toString(), executor: BigInt(executor).toString() },
  });
}
const policyIds = [...new Set(perToken.flatMap(row => Object.values(row.transferPolicies)))].map(BigInt).sort((a, b) => (a < b ? -1 : 1));
const policyReads = await read(policyIds.flatMap(policyId => [
  call(POLICY_REGISTRY, encodeFunctionData({ abi: POLICY_REGISTRY_ABI, functionName: "policyExists", args: [policyId] })),
  call(POLICY_REGISTRY, encodeFunctionData({ abi: POLICY_REGISTRY_ABI, functionName: "policyAdmin", args: [policyId] })),
]));
const policies = policyIds.map((policyId, index) => ({ policyId: policyId.toString(), kind: policyKind(policyId), exists: BigInt(hex(policyReads[index * 2])) === 1n, admin: `0x${hex(policyReads[index * 2 + 1]).slice(-40)}` }));

// Units per share: the app's own fixing for $100 a share, equal weight, at the feeds' block.
const prices = new Map(feeds.prices.map(price => [price.symbol, BigInt(price.priceMicros)]));
const basket = fixBasket(COINBASE_STOCKS.map(stock => ({ symbol: stock.symbol, address: stock.token })), prices, NAV_PER_SHARE_MICROS, blockTime);
const units = vaultUnits(basket);
const legs = perToken.map(row => ({ symbol: row.symbol, token: row.token, amountIn: BigInt(row.amountIn), minOut: BigInt(row.minOut) }));
// The most whole hundredths of a share the swaps' guaranteed minimums can pay for.
const shares = affordableShares(legs.map(leg => leg.minOut), units);
if (shares === 0n) throw new Error("The swaps' minimums would not pay for one whole share; the pools are too far from the feeds for this budget.");
const moved = (shares * 4n) / 10n;
const input = { account, holder, creationCode: compiled.creationCode, name: "Grabit MAG7 in kind (simulation)", symbol: "MAG7-IK", legs, units, shares, moved, deadline: orderDeadline(blockTime), policyIds };

// A 2-for-1 split of the first token and a 1-for-2 reverse split of the third; the others are the control.
const changes = [0, 2].map((index, order) => ({ symbol: perToken[index].symbol, token: perToken[index].token, before: BigInt(perToken[index].multiplier), after: order === 0 ? BigInt(perToken[index].multiplier) * 2n : BigInt(perToken[index].multiplier) / 2n }));
const blockedPolicy = BigInt(perToken[0].transferPolicies.receiver);

async function run(name, blocks) {
  await pause(1_200);
  const params = simulateParams(blocks, tag);
  const answer = await rpc("eth_simulateV1", params);
  const results = pairResults(blocks, answer);
  return {
    name, results,
    recorded: {
      simulatedBlocks: answer.map(block => ({ number: Number(BigInt(block.number)), timestamp: Number(BigInt(block.timestamp)), gasUsed: Number(BigInt(block.gasUsed)) })),
      blocks: blocks.map((block, index) => ({
        ...(block.stateOverrides ? { stateOverrides: block.stateOverrides } : {}),
        steps: block.steps.map((step, position) => {
          const result = answer[index].calls[position];
          return { ...step, status: result.status, gasUsed: Number(BigInt(result.gasUsed)), returnData: result.returnData, ...(result.error ? { error: result.error } : {}) };
        }),
      })),
    },
  };
}

const main = await run("main", mainScenario(input));
const multiplier = await run("multiplier", multiplierScenario(input, changes));
const blocklist = await run("blocklist", blocklistScenario(input, blockedPolicy));
const report = { main: readMain(input, main.results), multiplier: readMultiplier(input, changes, multiplier.results), blocklist: readBlocklist(input, blockedPolicy, blocklist.results) };

/* ------------------------------------------------------------------ the report */
const line = (label, value) => console.log(`  ${label.padEnd(26)} ${value}`);
const mark = check => console.log(`  ${check.pass ? "ok  " : "FAIL"} ${check.name}\n        ${check.detail}`);
console.log(`\nIn-kind vault against the real c-tokens: eth_simulateV1 on ${RPC} at block ${feeds.blockNumber} (${blockTime}). Nothing was sent.`);
console.log(`GrabitBasketVault compiled with solc ${compiled.compiler}; it is not deployed anywhere.\n`);
line("simulated account", account);
line("vault (simulated)", vault);
line("USDC given (override)", `${usd(BUDGET_MICROS)} in USDC slot ${Object.keys(main.recorded.blocks[0].stateOverrides[USDC.address].stateDiff)[0]}`);
console.log("\n── tokens at the block ──");
for (const row of perToken) console.log(`  ${row.symbol.padEnd(7)} code ${row.code}  multiplier ${tokensText(row.multiplier, 18)}  feed ${usd(row.navMicros)}  pool ${usd(row.poolSpotMicros)} (${row.poolGapBps >= 0 ? "+" : ""}${(row.poolGapBps / 100).toFixed(2)}%)  transfer policies ${Object.values(row.transferPolicies).join("/")}  paused [${row.pausedFeatures.join(",")}]`);
for (const policy of policies) console.log(`  policy ${policy.policyId}: ${policy.kind}, admin ${policy.admin}`);
if (report.main.legs.length) {
  console.log(`\n── main: bought, created ${tokensText(shares, 6)} shares, redeemed ${tokensText(moved, 6)} from a second account and the rest from the first ──`);
  console.log(`  ${"token".padEnd(7)} ${"USDC in".padStart(11)} ${"bought".padStart(13)} ${"units/share".padStart(12)} ${"delivered".padStart(13)} ${"2nd account".padStart(13)} ${"account".padStart(13)} ${"left in vault".padStart(14)}`);
  for (const leg of report.main.legs) console.log(`  ${leg.symbol.padEnd(7)} ${usd(leg.usdcIn).padStart(11)} ${tokensText(leg.bought).padStart(13)} ${tokensText(leg.units).padStart(12)} ${tokensText(leg.delivered).padStart(13)} ${tokensText(leg.holderReceived).padStart(13)} ${tokensText(leg.accountReceived).padStart(13)} ${`${leg.dust} units`.padStart(14)}`);
  const gas = report.main.gas;
  console.log(`  gas: deploy ${gas.deploy}, USDC approval ${gas.approveUsdc}, seven swaps ${gas.swaps}, seven vault approvals ${gas.approveVault}, create ${gas.create}, share transfer ${gas.moveShares}, redeem ${gas.redeemHolder} and ${gas.redeemAccount}`);
}
report.main.checks.forEach(mark);
console.log("\n── multiplier: a split and a reverse split between creation and redemption ──");
for (const row of report.multiplier.changes) console.log(`  ${row.symbol.padEnd(7)} multiplier ${tokensText(row.multiplierBefore, 18)} → ${tokensText(row.multiplierAfter, 18)}; vault balanceOf ${row.vaultRaw} → ${row.vaultRawAfter}; balanceOfUI ${row.vaultUiBefore} → ${row.vaultUiAfter}; per share ${row.perShareBefore} → ${row.perShareAfter}; redeemed ${row.redeemed}`);
report.multiplier.checks.forEach(mark);
console.log(`\n── blocklist: the vault on transfer policy ${blockedPolicy} (${policyKind(blockedPolicy)}) ──`);
line("transfer to the vault", report.blocklist.transferIn ?? "succeeded");
line("redeem()", report.blocklist.redeem ?? "succeeded");
report.blocklist.checks.forEach(mark);

const checks = [...report.main.checks, ...report.multiplier.checks, ...report.blocklist.checks];
const failed = checks.filter(check => !check.pass);
console.log(`\n${checks.length - failed.length} of ${checks.length} checks passed.`);

const json = value => JSON.parse(JSON.stringify(value, (_, entry) => (typeof entry === "bigint" ? entry.toString() : entry)));
if (!DRY && failed.length) console.log("Nothing recorded: a check failed.");
if (!DRY && !failed.length) {
  const recordedAt = new Date().toISOString();
  writeFileSync(FIXTURE, `${JSON.stringify(json({
    recordedAt, rpc: RPC, method: "eth_simulateV1", note: "Simulation only: nothing was signed or sent, and GrabitBasketVault is not deployed.",
    block: { number: feeds.blockNumber, time: blockTime, tag },
    compiled: { ...compiled, creationCode: undefined },
    allowance: VAULT_ROUNDING_ALLOWANCE,
    budgetMicros: BUDGET_MICROS, navPerShareMicros: NAV_PER_SHARE_MICROS, slippageBps: ONE_CLICK_DEFAULTS.maxSlippageBps,
    router: AERO_SWAP_ROUTER, quoter: AERO_QUOTER, usdc: USDC.address, policyRegistry: POLICY_REGISTRY,
    tokens: perToken, policies,
    input: { ...input, changes, blockedPolicy },
    scenarios: { main: main.recorded, multiplier: multiplier.recorded, blocklist: blocklist.recorded },
    report,
  }), null, 1)}\n`);
  const summary = json(vaultSimulationSummary({ recordedAt, blockNumber: feeds.blockNumber, blockTime, budgetMicros: BUDGET_MICROS, logicHash: compiled.logicHash, policyKind: policyKind(blockedPolicy), report }));
  writeFileSync(RECORDED, recordedSource(summary));
  writeFileSync(README, withReadmeBlock(readFileSync(README, "utf8"), summary));
  console.log(`recorded ${FIXTURE.pathname}\nwrote ${RECORDED.pathname} and the README's block`);
}
if (failed.length) process.exitCode = 1;
