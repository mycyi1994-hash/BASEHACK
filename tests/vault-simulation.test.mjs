import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { decodeFunctionData, getContractAddress } from "viem";
import { AERO_ROUTER_ABI, AERO_SWAP_ROUTER, ERC20_ABI } from "../lib/oneclick/aero.ts";
import { COINBASE_STOCKS } from "../lib/stocks/constituents.ts";
import { fixBasket } from "../lib/stocks/basket.ts";
import { USDC } from "../lib/stocks/pool-prices.ts";
import {
  B20_ABI, POLICY_REGISTRY, VAULT_ABI, VAULT_ROUNDING_ALLOWANCE, affordableShares, b20MultiplierSlot, blocklistScenario, firstCreation, mainScenario, multiplierScenario, pairResults, policyKind,
  policyMemberSlot, readBlocklist, readMain, readMultiplier, readmeBlock, recordedSource, redemption, revertName, scopeHash, simulateParams, solidityLogicHash, usdcBalanceSlot, vaultAddress, vaultSimulationSummary, vaultUnits,
  withReadmeBlock,
} from "../lib/vault/simulate.ts";
import { VAULT_SIMULATION } from "../lib/vault/recorded.ts";

// The run recorded by `npm run simulate:vault` against https://mainnet.base.org. No test reads the network.
const FIXTURE = JSON.parse(readFileSync(new URL("../fixtures/base-tokenized-stocks/vault-simulation.json", import.meta.url), "utf8"));
const VAULT_SOURCE = readFileSync(new URL("../contracts/GrabitBasketVault.sol", import.meta.url), "utf8");

const input = {
  ...FIXTURE.input,
  legs: FIXTURE.input.legs.map(leg => ({ ...leg, amountIn: BigInt(leg.amountIn), minOut: BigInt(leg.minOut) })),
  units: FIXTURE.input.units.map(BigInt), shares: BigInt(FIXTURE.input.shares), moved: BigInt(FIXTURE.input.moved), deadline: BigInt(FIXTURE.input.deadline), policyIds: FIXTURE.input.policyIds.map(BigInt),
};
const changes = FIXTURE.input.changes.map(change => ({ ...change, before: BigInt(change.before), after: BigInt(change.after) }));
const blockedPolicy = BigInt(FIXTURE.input.blockedPolicy);
const scenarios = { main: mainScenario(input), multiplier: multiplierScenario(input, changes), blocklist: blocklistScenario(input, blockedPolicy) };
const recordedResults = name => pairResults(scenarios[name], FIXTURE.scenarios[name].blocks.map(block => ({ calls: block.steps })));
const step = (name, id) => scenarios[name].flatMap(block => block.steps).find(entry => entry.id === id);

test("the recorded run names its block, its compiler and the vault it simulated, and that vault's logic is the contract in the repository", () => {
  assert.equal(FIXTURE.rpc, "https://mainnet.base.org");
  assert.equal(FIXTURE.method, "eth_simulateV1");
  assert.equal(FIXTURE.block.tag, `0x${FIXTURE.block.number.toString(16)}`);
  assert.match(FIXTURE.compiled.compiler, /^0\.8\.28\+/);
  assert.equal(FIXTURE.compiled.hardhatArtifactMatches, true, "the simulated bytecode is the Hardhat build's");
  assert.equal(createHash("sha256").update(input.creationCode).digest("hex"), FIXTURE.compiled.creationCodeSha256);
  // A change to the vault's code (not its comments) needs a new run: npm run simulate:vault.
  assert.equal(solidityLogicHash(VAULT_SOURCE), FIXTURE.compiled.logicHash, "contracts/GrabitBasketVault.sol changed since the simulation was recorded: run `npm run simulate:vault` again");
  assert.equal(solidityLogicHash("// a comment\ncontract A { /* note */ uint256 x; }"), solidityLogicHash("contract A {\n  uint256 x;\n}"));
  assert.notEqual(solidityLogicHash("contract A { uint256 x; }"), solidityLogicHash("contract A { uint256 y; }"));
  // Every pinned c-token answered code 0xef (a B20 precompile), with no pause.
  assert.deepEqual(FIXTURE.tokens.map(token => token.token), COINBASE_STOCKS.map(stock => stock.token));
  for (const token of FIXTURE.tokens) { assert.equal(token.code, "0xef"); assert.deepEqual(token.pausedFeatures, []); }
  // All seven use one transfer policy for sender, receiver and caller: the one the blocklist scenario turns against the vault.
  for (const token of FIXTURE.tokens) assert.deepEqual(Object.values(token.transferPolicies), Array(3).fill(FIXTURE.input.blockedPolicy), token.symbol);
  assert.deepEqual(FIXTURE.policies.map(policy => [policy.policyId, policy.kind, policy.exists]), [[FIXTURE.input.blockedPolicy, "blocklist", true]]);
});

test("every call of the three scenarios is rebuilt from the recorded inputs, byte for byte", () => {
  for (const name of ["main", "multiplier", "blocklist"]) {
    const recorded = FIXTURE.scenarios[name].blocks;
    assert.equal(scenarios[name].length, recorded.length, name);
    scenarios[name].forEach((block, index) => {
      assert.deepEqual(block.stateOverrides, recorded[index].stateOverrides, `${name} block ${index} overrides`);
      assert.deepEqual(block.steps, recorded[index].steps.map(({ id, label, from, to, data }) => ({ id, label, from, to, data })), `${name} block ${index} calls`);
    });
    const [request, tag] = simulateParams(scenarios[name], FIXTURE.block.tag);
    assert.equal(tag, FIXTURE.block.tag);
    assert.equal(request.validation, false);
    assert.equal(request.blockStateCalls.length, recorded.length);
    // A contract creation has no `to`; every other call names its target.
    assert.equal("to" in request.blockStateCalls[0].calls[0], false);
    assert.ok(request.blockStateCalls[0].calls.slice(1).every(call => /^0x[0-9a-f]{40}$/.test(call.to)));
  }
});

test("the main scenario: one simulated block that deploys, buys through the real router, creates and redeems", () => {
  const [block] = scenarios.main;
  assert.equal(scenarios.main.length, 1, "one eth_simulateV1 block");
  // The only state changed is the simulated account's USDC balance: exactly the order's total.
  assert.deepEqual(Object.keys(block.stateOverrides), [USDC.address]);
  assert.deepEqual(block.stateOverrides[USDC.address].stateDiff, { [usdcBalanceSlot(input.account)]: `0x${BigInt(FIXTURE.budgetMicros).toString(16).padStart(64, "0")}` });
  assert.equal(input.legs.reduce((sum, leg) => sum + leg.amountIn, 0n), BigInt(FIXTURE.budgetMicros));
  // The vault is the account's first creation, deployed by its own constructor with the seven tokens.
  const vault = vaultAddress(input.account);
  assert.equal(vault, getContractAddress({ from: input.account, nonce: 0n }).toLowerCase());
  assert.equal(block.steps[0].id, "deploy");
  assert.equal(block.steps[0].to, null);
  assert.ok(block.steps[0].data.startsWith(input.creationCode));
  // The buy is the one-click buy's: an exact USDC approval to the router, then one exactInputSingle per stock to the account.
  const approval = decodeFunctionData({ abi: ERC20_ABI, data: step("main", "usdc.approve").data });
  assert.deepEqual([approval.args[0].toLowerCase(), approval.args[1]], [AERO_SWAP_ROUTER, BigInt(FIXTURE.budgetMicros)]);
  for (const leg of input.legs) {
    const swap = step("main", `swap:${leg.symbol}`);
    assert.equal(swap.to, AERO_SWAP_ROUTER);
    const [params] = decodeFunctionData({ abi: AERO_ROUTER_ABI, data: swap.data }).args;
    assert.equal(params.tokenIn.toLowerCase(), USDC.address);
    assert.equal(params.tokenOut.toLowerCase(), leg.token);
    assert.equal(params.recipient.toLowerCase(), input.account);
    assert.equal(params.amountIn, leg.amountIn);
    assert.equal(params.amountOutMinimum, leg.minOut);
  }
  // Each c-token is approved to the vault for exactly what the creation takes, never more.
  const { createIn } = firstCreation(input.units, input.shares);
  input.legs.forEach((leg, index) => {
    const approve = decodeFunctionData({ abi: B20_ABI, data: step("main", `approve:${leg.symbol}`).data });
    assert.deepEqual([approve.args[0].toLowerCase(), approve.args[1]], [vault, createIn[index]]);
  });
  const create = decodeFunctionData({ abi: VAULT_ABI, data: step("main", "create").data });
  assert.deepEqual([create.args[0], [...create.args[1]]], [input.shares, createIn]);
  // The second account redeems what it was sent; the first redeems the rest.
  assert.equal(step("main", "redeem:holder").from, input.holder);
  assert.equal(decodeFunctionData({ abi: VAULT_ABI, data: step("main", "redeem:holder").data }).args[0], input.moved);
  assert.equal(decodeFunctionData({ abi: VAULT_ABI, data: step("main", "redeem:account").data }).args[0], input.shares - input.moved);
});

test("the recorded answers: every check passes, and the report is the one recorded", () => {
  const main = readMain(input, recordedResults("main"));
  const multiplier = readMultiplier(input, changes, recordedResults("multiplier"));
  const blocklist = readBlocklist(input, blockedPolicy, recordedResults("blocklist"));
  for (const check of [...main.checks, ...multiplier.checks, ...blocklist.checks]) assert.ok(check.pass, `${check.name}: ${check.detail}`);
  assert.deepEqual(JSON.parse(JSON.stringify({ main, multiplier, blocklist })), FIXTURE.report);

  // Main: bought at or above the minimums, delivered exactly units × shares rounded up plus the allowance, and all of it back but the allowance.
  for (const leg of main.legs) {
    assert.ok(BigInt(leg.bought) >= BigInt(leg.minOut));
    assert.equal(BigInt(leg.holderReceived) + BigInt(leg.accountReceived) + BigInt(leg.dust), BigInt(leg.delivered));
    assert.equal(BigInt(leg.dust), VAULT_ROUNDING_ALLOWANCE);
    assert.equal(BigInt(leg.accountEnd) + BigInt(leg.holderReceived) + BigInt(leg.dust), BigInt(leg.bought));
  }
  assert.ok(BigInt(main.gas.create) > 0n && BigInt(main.gas.deploy) > 0n);

  // Multiplier: B20 balances are raw units, so the vault's accounting does not move with a split.
  assert.equal(multiplier.changes.length, 2);
  for (const row of multiplier.changes) {
    assert.notEqual(row.multiplierBefore, row.multiplierAfter);
    assert.equal(row.registryAfter, row.multiplierAfter, "Coinbase's OracleRegistry reads the token's own multiplier");
    assert.equal(row.vaultRaw, row.vaultRawAfter);
    assert.equal(row.perShareBefore, row.perShareAfter);
    assert.equal(BigInt(row.vaultUiAfter), BigInt(row.vaultRawAfter) * BigInt(row.multiplierAfter) / 10n ** 18n);
    assert.equal(BigInt(row.redeemed), BigInt(row.vaultRaw) - VAULT_ROUNDING_ALLOWANCE);
  }

  // Blocklist: the issuer's transfer policy can freeze the vault's tokens; the vault's own shares still move.
  assert.equal(blocklist.authorizedBefore, true);
  assert.equal(blocklist.authorizedAfter, false);
  assert.equal(blocklist.transferIn, `PolicyForbids(${scopeHash("TRANSFER_RECEIVER_POLICY")}, ${blockedPolicy})`);
  assert.equal(blocklist.redeem, "TransferFailed");
  assert.equal(blocklist.shareTransfer, null);
});

test("a changed answer fails its check instead of passing", () => {
  const tampered = (name, id, change) => {
    const results = recordedResults(name);
    results.set(id, { ...results.get(id), ...change });
    return results;
  };
  const word = value => `0x${value.toString(16).padStart(64, "0")}`;
  // A token arriving one base unit short at the second account.
  const first = input.legs[0].symbol;
  const short = readMain(input, tampered("main", `holder-redeemed:holder:${first}`, { returnData: word(BigInt(FIXTURE.report.main.legs[0].holderReceived) - 1n) }));
  assert.ok(short.checks.some(check => !check.pass && /second account's redemption/.test(check.name)));
  // A reverted creation.
  const reverted = readMain(input, tampered("main", "create", { status: "0x0", returnData: "0x" }));
  assert.equal(reverted.checks[0].pass, false);
  assert.match(reverted.checks[0].detail, /create/);
  // A vault balance that moved with the multiplier.
  const rebased = readMultiplier(input, changes, tampered("multiplier", `after:vault:${changes[0].symbol}`, { returnData: word(BigInt(FIXTURE.report.multiplier.changes[0].vaultRaw) * 2n) }));
  assert.ok(rebased.checks.some(check => !check.pass && /did not move with the multiplier/.test(check.name)));
  // A redemption that went through although the vault was blocklisted.
  const open = readBlocklist(input, blockedPolicy, tampered("blocklist", "blocked:redeem", { status: "0x1", returnData: "0x" }));
  assert.ok(open.checks.some(check => !check.pass && /redeem\(\) reverts/.test(check.name)));
  assert.throws(() => pairResults(scenarios.main, [{ calls: [] }]), /every simulated call/);
  assert.throws(() => pairResults(scenarios.multiplier, [{ calls: [] }]), /every simulated block/);
});

test("the vault arithmetic the calls are built from", () => {
  // Units: the app's own fixing, truncated to the tokens' 8 decimals.
  const prices = new Map(FIXTURE.tokens.map(token => [token.symbol, BigInt(token.navMicros)]));
  const basket = fixBasket(COINBASE_STOCKS.map(stock => ({ symbol: stock.symbol, address: stock.token })), prices, BigInt(FIXTURE.navPerShareMicros), FIXTURE.block.time);
  assert.deepEqual(vaultUnits(basket), input.units);
  assert.deepEqual(vaultUnits({ holdings: [{ unitsWad: 39_879_580_000_000_001n }, { unitsWad: 9_999_999_999n }] }), [3_987_958n, 0n]);
  // The first creation: units × shares rounded up, plus the allowance (onchain/test/GrabitBasketVault.test.ts uses the same numbers).
  assert.deepEqual(firstCreation([1_234_567n, 7_654_321n, 3n], 2_500_001n), { owed: [3_086_419n, 19_135_811n, 8n], createIn: [3_086_423n, 19_135_815n, 12n] });
  assert.deepEqual(firstCreation([5n], 1_000_000n), { owed: [5n], createIn: [9n] });
  // A redemption: the share of the holdings rounded down, less the allowance, never below zero.
  assert.deepEqual(redemption([1_000n, 7n, 3n], 400_000n, 1_000_000n), [396n, 0n, 0n]);
  // The most shares the amounts in hand pay for, in hundredths of a share; under one whole share, none.
  assert.equal(affordableShares(input.legs.map(leg => leg.minOut), input.units), input.shares);
  assert.equal(affordableShares([1_000_004n, 2_000_004n], [1_000_000n, 1_000_000n]), 1_000_000n);
  assert.equal(affordableShares([1_000_003n, 2_000_004n], [1_000_000n, 1_000_000n]), 0n);
  assert.equal(affordableShares([3n], [1n]), 0n);
  const { createIn } = firstCreation(input.units, input.shares);
  createIn.forEach((amount, index) => assert.ok(amount <= input.legs[index].minOut, "the creation never needs more than the swaps' minimums"));
  assert.equal(input.moved, input.shares * 4n / 10n);
});

test("storage slots, policy kinds and revert names", () => {
  // The slots written in the recorded overrides are the ones these functions derive.
  assert.equal(Object.keys(FIXTURE.scenarios.multiplier.blocks[1].stateOverrides[changes[0].token].stateDiff)[0], b20MultiplierSlot());
  assert.equal(b20MultiplierSlot(), "0xfdc6d4552d1286ade4d9facdbf0fb50d2ec9b89a90e104f26fd277585e374b01");
  assert.deepEqual(Object.keys(FIXTURE.scenarios.blocklist.blocks[1].stateOverrides), [POLICY_REGISTRY]);
  assert.equal(Object.keys(FIXTURE.scenarios.blocklist.blocks[1].stateOverrides[POLICY_REGISTRY].stateDiff)[0], policyMemberSlot(blockedPolicy, vaultAddress(input.account)));
  assert.notEqual(policyMemberSlot(5n, input.account), policyMemberSlot(6n, input.account));
  assert.notEqual(usdcBalanceSlot(input.account), usdcBalanceSlot(input.holder));
  assert.equal(policyKind(0n), "always-allow (unset)");
  assert.equal(policyKind(5n), "blocklist");
  assert.equal(policyKind((1n << 56n) | 7n), "allowlist");
  assert.equal(policyKind((1n << 63n) | 5n), "inverted blocklist");
  assert.equal(scopeHash("TRANSFER_RECEIVER_POLICY"), "0x8a4b3fa2d8b921852bc0089c6ef0958aa6961897be36fd731330fe2cd23f8363");
  assert.equal(revertName({ status: "0x1", gasUsed: "0x1", returnData: "0x" }), null);
  assert.equal(revertName({ status: "0x0", gasUsed: "0x1", returnData: "0x90b8ec18" }), "TransferFailed");
  assert.equal(revertName({ status: "0x0", gasUsed: "0x1", returnData: "0x", error: { message: "execution reverted" } }), "execution reverted");
  assert.equal(revertName({ status: "0x0", gasUsed: "0x1", returnData: "0xdeadbeef" }), "0xdeadbeef");
});

test("the figures the Integrations page and the README quote are the recorded run's", () => {
  const summary = vaultSimulationSummary({ recordedAt: FIXTURE.recordedAt, blockNumber: FIXTURE.block.number, blockTime: FIXTURE.block.time, budgetMicros: FIXTURE.budgetMicros, logicHash: FIXTURE.compiled.logicHash, policyKind: policyKind(blockedPolicy), report: FIXTURE.report });
  assert.deepEqual(VAULT_SIMULATION, summary);
  assert.equal(readFileSync(new URL("../lib/vault/recorded.ts", import.meta.url), "utf8"), recordedSource(summary));
  assert.equal(summary.checks.passed, summary.checks.total);
  assert.equal(summary.legs.length, 7);
  assert.equal(summary.blocklist.transferIn, "PolicyForbids");
  // The README's account of the run is the generated block, unchanged.
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  assert.ok(readme.includes(readmeBlock(summary)), "README.md carries the recorded run's block: run `npm run simulate:vault` again");
  assert.equal(withReadmeBlock(readme, summary), readme);
  assert.ok(readmeBlock(summary).includes(`block ${summary.blockNumber} `));
  assert.throws(() => withReadmeBlock("no markers", summary), /markers/);
  assert.match(readme, /It is \*\*not\s+deployed\*\*/);
  assert.ok(readme.includes("npm run simulate:vault"));
});
