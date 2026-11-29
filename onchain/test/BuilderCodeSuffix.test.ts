import { expect } from "chai";
import hre from "hardhat";
import { takeSnapshot, time } from "@nomicfoundation/hardhat-network-helpers";
import { encodeFunctionData, parseEventLogs, type Hex } from "viem";
import { productKey, toBytes32 } from "../../relayer/src/ids";
import { attributed, builderCodeSuffix, decodeBuilderCodes } from "../../lib/builder-code";

// A Base Builder Code is an ERC-8021 suffix appended to a transaction's calldata (lib/builder-code.ts).
// Solidity decodes a function's arguments from their ABI offsets and ignores bytes past them, so the
// fund must fill an invest() carrying the suffix exactly as one without it.

const MAG7 = productKey("mag7");
const HOLDINGS = toBytes32("3858e1a2b4c6d8e0f1a3b5c7d9e1f2a4b6c8d0e2f4a6b8c0d2e4f6a8b0c296fb");
const USD = 1_000_000n;
const NAV = 99_449_929n;
const SUFFIX = builderCodeSuffix("bc_b7k3p9da")!;

describe("Builder Code suffix on GrabitBasketFund", () => {
  it("fills invest() with the ERC-8021 suffix on its calldata exactly as without it", async () => {
    const [admin, relayer, alice] = await hre.viem.getWalletClients();
    const publicClient = await hre.viem.getPublicClient();
    const registry = await hre.viem.deployContract("GrabitNavRegistry", [admin.account.address, relayer.account.address], { client: { wallet: admin } });
    const dollar = await hre.viem.deployContract("GrabitDemoDollar", [admin.account.address], { client: { wallet: admin } });
    const fund = await hre.viem.deployContract("GrabitBasketFund", ["Grabit MAG7 Basket", "MAG7", dollar.address, registry.address, MAG7, admin.account.address], { client: { wallet: admin } });
    await dollar.write.setMinter([fund.address], { account: admin.account });
    await time.increase(60);
    await registry.write.publishNav([MAG7, NAV, 0n, HOLDINGS, BigInt(await time.latest())], { account: relayer.account });
    await dollar.write.claim({ account: alice.account });
    await dollar.write.approve([fund.address, 10_000n * USD], { account: alice.account });

    const expected = (1_000n * USD * 1_000_000n) / NAV;
    const plain = { to: fund.address, data: encodeFunctionData({ abi: fund.abi, functionName: "invest", args: [1_000n * USD, expected] }) };
    const tagged = attributed(plain, SUFFIX);
    expect(tagged.data).to.equal(`${plain.data}${SUFFIX.slice(2)}`);
    expect(decodeBuilderCodes(tagged.data)).to.deep.equal(["bc_b7k3p9da"]);

    // The same state, the same order: once as it stands, once with the suffix.
    const before = await takeSnapshot();
    const run = async (call: { to: Hex; data: string }) => {
      const hash = await alice.sendTransaction({ to: call.to, data: call.data as Hex, account: alice.account });
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      const transaction = await publicClient.getTransaction({ hash });
      const events = parseEventLogs({ abi: fund.abi, logs: receipt.logs }).map(event => ({ name: event.eventName, args: event.args }));
      const state = await Promise.all([
        fund.read.balanceOf([alice.account.address]), fund.read.totalSupply(), fund.read.investorCount(),
        dollar.read.balanceOf([alice.account.address]), dollar.read.totalSupply(), dollar.read.allowance([alice.account.address, fund.address]),
      ]);
      return { status: receipt.status, events, state, input: transaction.input, gas: receipt.gasUsed };
    };
    const withoutSuffix = await run(plain);
    await before.restore();
    const withSuffix = await run(tagged);

    expect(withSuffix.status).to.equal("success");
    expect(withSuffix.input).to.equal(tagged.data, "the suffix reached the chain");
    expect(withSuffix.events).to.deep.equal(withoutSuffix.events);
    expect(withSuffix.state).to.deep.equal(withoutSuffix.state);
    expect(withSuffix.state[0]).to.equal(expected);
    // The only difference is the calldata's cost: 16 gas per non-zero byte, 4 per zero byte.
    const bytes = SUFFIX.slice(2).match(/../g)!;
    const calldataGas = BigInt(bytes.reduce((sum, byte) => sum + (byte === "00" ? 4 : 16), 0));
    expect(withSuffix.gas - withoutSuffix.gas).to.equal(calldataGas);
  });
});
