/**
 * What backs the "Who can do what" page (lib/stocks/permissions.ts, /permissions, GET
 * /api/v1/permissions): every "cannot" there that is not a line of source points at a test here.
 *
 * Two kinds of check. From the compiled ABIs: a contract said to have no key has no owner,
 * administrator, pause or setter, and the full list of what anyone can call is pinned, so a new
 * privileged function fails this test until the page is updated. From behaviour: each key is tried on
 * everything it could reach, and each guarded function from every other account.
 */
import { expect } from "chai";
import hre from "hardhat";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import { maxUint256 } from "viem";
import { productKey, toBytes32 } from "../../relayer/src/ids";

const MAG7 = productKey("mag7");
const USD = 1_000_000n;
const SHARE = 1_000_000n;
const NAV = 100n * USD;

type AbiItem = { type: string; name?: string; stateMutability?: string; inputs?: { type: string }[] };
/** The functions of a contract that change state, as `name(types)`, sorted. */
async function writes(contract: string): Promise<string[]> {
  const abi = (await hre.artifacts.readArtifact(contract)).abi as AbiItem[];
  return abi.filter(item => item.type === "function" && item.stateMutability !== "view" && item.stateMutability !== "pure")
    .map(item => `${item.name}(${(item.inputs ?? []).map(input => input.type).join(",")})`).sort();
}
async function functionNames(contract: string): Promise<string[]> {
  const abi = (await hre.artifacts.readArtifact(contract)).abi as AbiItem[];
  return abi.filter(item => item.type === "function").map(item => item.name!);
}

/** The revert reasons in a viem error and its causes. */
function errorNames(error: unknown): string {
  const parts: string[] = [];
  let current = error as Record<string, unknown> | undefined;
  for (let depth = 0; current && depth < 10; depth++) {
    const data = current.data as Record<string, unknown> | undefined;
    if (data && typeof data.errorName === "string") parts.push(data.errorName);
    if (typeof current.details === "string") parts.push(current.details);
    if (typeof current.shortMessage === "string") parts.push(current.shortMessage);
    current = current.cause as Record<string, unknown> | undefined;
  }
  return parts.join(" ");
}
async function reverts(promise: Promise<unknown>, name: string) {
  try {
    await promise;
  } catch (error) {
    expect(errorNames(error)).to.contain(name);
    return;
  }
  throw new Error(`expected ${name}, but the call went through`);
}

/** Words that would mean a key: nothing with one of these may exist on a contract said to have none. */
const KEY_WORDS = /^(owner|administrator|pendingAdministrator|admin|publisher|minter|guardian|governor|pause|unpause|paused|set[A-Z]\w*|propose\w*|accept\w*|transferOwnership|renounceOwnership|upgrade\w*|rescue\w*|sweep\w*|withdrawReserves|initialize)$/;

/**
 * Every contract the page says has no key, with everything that can change its state. The hooks'
 * callbacks are Uniswap's interface: the PoolManager calls them, and the hook refuses anyone else
 * (the callbacks they have no permission for only revert, so the compiler lists them as pure).
 */
const HOOK_CALLBACKS = ["afterSwap(address,tuple,tuple,int256,bytes)", "beforeSwap(address,tuple,tuple,bytes)", "unlockCallback(bytes)"];
const ERC20 = ["approve(address,uint256)", "transfer(address,uint256)", "transferFrom(address,address,uint256)"];
const DESK = ["claim(uint256)", "claimAndDeposit(uint256)", "deposit(uint256)", "settle(uint256)", "startEpoch()", "submitLatestSettlement(uint256)", "submitSettlement(uint256,uint256,uint256,bytes32,uint64)", "voidEpoch(uint256)", "withdrawDeposit(uint256)"];
const NO_KEY: Record<string, string[]> = {
  "GrabitNavFeed": [],
  "GrabitFeedNav": [],
  "GrabitSessionGuard": [],
  "GrabitIndicativeNav": [],
  "GrabitMorphoOracle": [],
  "GrabitGuardedAggregator": [],
  "GrabitIndexFactory": ["createIndex(string,string,address[],uint16[])"],
  "GrabitCallDesk": [...DESK, "buyCalls(uint256,uint256)"].sort(),
  "GrabitPutDesk": [...DESK, "buyPuts(uint256,uint256)"].sort(),
  "GrabitMag7Pool": [...ERC20, "addLiquidity(uint256,uint256,uint256,uint256,uint256)", "buy(uint256,uint256,uint256)", "removeLiquidity(uint256,uint256,uint256,uint256)", "sell(uint256,uint256,uint256)"].sort(),
  "GrabitNavArbitrage": ["buyAndRedeem(uint256,uint256)", "investAndSell(uint256,uint256)"],
  "GrabitRwaLiquidityHook": [...ERC20, ...HOOK_CALLBACKS, "cancelDeposit()", "claimShares(address)", "deposit(uint256,uint256,uint256)", "repeg()", "withdraw(uint256,uint256,uint256,uint256)"].sort(),
  "GrabitRangeLiquidityHook": [...HOOK_CALLBACKS, "close(uint256,uint256,uint256,uint256)", "open(uint8,int24,uint8,uint8,uint256,uint256,int24,int24,uint256)", "openCustom(int24,uint8,uint8,uint16[],uint256,uint256,int24,int24,uint256)"].sort(),
  "GrabitRangeArbitrage": ["arbitrage(uint256)", "unlockCallback(bytes)"],
  "GrabitV4Router": ["quoteExactInput(tuple,bool,uint256)", "quoteExactOutput(tuple,bool,uint256)", "swapExactInput(tuple,bool,uint256,uint256,uint256)", "swapExactOutput(tuple,bool,uint256,uint256,uint256)", "unlockCallback(bytes)"],
};

async function deploy() {
  const [admin, relayer, alice, bob, mallory] = await hre.viem.getWalletClients();
  const registry = await hre.viem.deployContract("GrabitNavRegistry", [admin.account.address, relayer.account.address]);
  const dollar = await hre.viem.deployContract("GrabitDemoDollar", [admin.account.address]);
  const fund = await hre.viem.deployContract("GrabitBasketFund", ["Grabit MAG7 Basket", "MAG7", dollar.address, registry.address, MAG7, admin.account.address]);
  await dollar.write.setMinter([fund.address]);
  const market = await hre.viem.deployContract("GrabitLendingMarket", [dollar.address, fund.address, admin.account.address]);
  const desk = await hre.viem.deployContract("GrabitCallDesk", [fund.address, 200n, 300_000_000_000_000_000n, 40_000_000_000_000_000n]);
  let records = 1;
  const publish = async (nav: bigint) => {
    const at = (await time.latest()) + 1;
    await time.setNextBlockTimestamp(at);
    const holdingsHash = toBytes32((records++).toString(16).padStart(64, "0"));
    await registry.write.publishNav([MAG7, nav, 0n, holdingsHash, BigInt(at)], { account: relayer.account });
    return { navMicros: nav, holdingsHash, effectiveAt: at };
  };
  await publish(NAV);
  for (const wallet of [alice, bob, mallory]) {
    await dollar.write.claim({ account: wallet.account });
    for (const spender of [fund.address, market.address, desk.address]) await dollar.write.approve([spender, maxUint256], { account: wallet.account });
    for (const spender of [market.address, desk.address]) await fund.write.approve([spender, maxUint256], { account: wallet.account });
    await fund.write.invest([4_000n * USD, 0n], { account: wallet.account });
  }
  return { admin, relayer, alice, bob, mallory, registry, dollar, fund, market, desk, publish };
}

describe("Permissions (lib/stocks/permissions.ts)", () => {
  describe("contracts with no key", () => {
    for (const [name, expected] of Object.entries(NO_KEY)) {
      it(`${name} has no key`, async () => {
        // Nothing that names a role, pauses, sets or rescues; and nothing anyone can call beyond this list.
        expect((await functionNames(name)).filter(item => KEY_WORDS.test(item)), `${name} has a function that looks like a key's`).to.deep.equal([]);
        expect(await writes(name)).to.deep.equal(expected);
      });
    }
  });

  describe("contracts with a key", () => {
    it("the registry only appends", async () => {
      // Everything that changes the registry: two ways to add, one to name the publisher, pausing and the two-step handover.
      expect(await writes("GrabitNavRegistry")).to.deep.equal([
        "acceptAdministrator()", "pause()", "proposeAdministrator(address)", "publishNav(bytes32,uint256,uint256,bytes32,uint64)", "publishRebalance(bytes32,bytes32,uint64)", "setPublisher(address)", "unpause()",
      ]);
      const { registry, relayer, publish } = await deploy();
      const first = await publish(101n * USD);
      // The same record again, or an older one, is refused; the published one stays as it was.
      await reverts(registry.write.publishNav([MAG7, first.navMicros, 0n, first.holdingsHash, BigInt(first.effectiveAt)], { account: relayer.account }), "StalePublication");
      await reverts(registry.write.publishNav([MAG7, 1n, 0n, first.holdingsHash, BigInt(first.effectiveAt - 1)], { account: relayer.account }), "StalePublication");
      expect((await registry.read.latestNav([MAG7]))[0]).to.equal(101n * USD);
      // It has no token functions at all: it cannot hold or move MAG7 or dUSD.
      expect((await functionNames("GrabitNavRegistry")).filter(name => /transfer|approve|mint|burn|withdraw/i.test(name))).to.deep.equal([]);
    });

    it("only the administrator and the publisher call the registry's guarded functions", async () => {
      const { registry, admin, relayer, mallory } = await deploy();
      const hash = toBytes32("ab".repeat(32));
      const at = BigInt(await time.latest());
      // The administrator cannot publish; the publisher cannot pause, name a publisher or hand over administration.
      for (const account of [admin.account, mallory.account]) {
        await reverts(registry.write.publishNav([MAG7, NAV, 0n, hash, at], { account }), "Unauthorized");
        await reverts(registry.write.publishRebalance([MAG7, hash, at], { account }), "Unauthorized");
      }
      for (const account of [relayer.account, mallory.account]) {
        await reverts(registry.write.pause({ account }), "Unauthorized");
        await reverts(registry.write.unpause({ account }), "Unauthorized");
        await reverts(registry.write.setPublisher([mallory.account.address], { account }), "Unauthorized");
        await reverts(registry.write.proposeAdministrator([mallory.account.address], { account }), "Unauthorized");
        await reverts(registry.write.acceptAdministrator({ account }), "Unauthorized");
      }
      // What the administrator can do: pause new records, and name a publisher, whose records then count.
      await registry.write.pause({ account: admin.account });
      await reverts(registry.write.publishNav([MAG7, NAV, 0n, hash, at + 1n], { account: relayer.account }), "ContractPaused");
      await registry.write.unpause({ account: admin.account });
      await registry.write.setPublisher([mallory.account.address], { account: admin.account });
      await reverts(registry.write.publishNav([MAG7, NAV, 0n, hash, at + 2n], { account: relayer.account }), "Unauthorized");
      const next = (await time.latest()) + 1;
      await time.setNextBlockTimestamp(next);
      await registry.write.publishNav([MAG7, 7n * USD, 0n, hash, BigInt(next)], { account: mallory.account });
      expect((await registry.read.latestNav([MAG7]))[0]).to.equal(7n * USD);
    });

    it("the fund's administrator can only pause", async () => {
      // Everything that changes the fund. Shares appear in invest() and nowhere else.
      expect(await writes("GrabitBasketFund")).to.deep.equal([
        "acceptAdministrator()", "approve(address,uint256)", "invest(uint256,uint256)", "pause()", "proposeAdministrator(address)", "redeem(uint256,uint256)", "transfer(address,uint256)", "transferFrom(address,address,uint256)", "unpause()",
      ]);
      const { fund, dollar, admin, alice, mallory } = await deploy();
      const held = await fund.read.balanceOf([alice.account.address]);
      const supply = await fund.read.totalSupply();
      // The administrator holds no MAG7 and no allowance: it cannot move, redeem or burn a holder's.
      await reverts(fund.write.transferFrom([alice.account.address, admin.account.address, 1n], { account: admin.account }), "InsufficientAllowance");
      await reverts(fund.write.transfer([admin.account.address, 1n], { account: admin.account }), "InsufficientBalance");
      await reverts(fund.write.redeem([1n, 0n], { account: admin.account }), "InsufficientBalance");
      // It cannot invest without dollars like anyone else, so it cannot issue itself shares.
      await reverts(fund.write.invest([10n * USD, 0n], { account: admin.account }), "InsufficientAllowance");
      for (const account of [alice.account, mallory.account]) {
        await reverts(fund.write.pause({ account }), "Unauthorized");
        await reverts(fund.write.proposeAdministrator([mallory.account.address], { account }), "Unauthorized");
      }
      // Paused: no orders and no transfers, for everyone. Nothing has moved; unpaused, all of it works again.
      await fund.write.pause({ account: admin.account });
      await reverts(fund.write.invest([10n * USD, 0n], { account: alice.account }), "ContractPaused");
      await reverts(fund.write.redeem([1n * SHARE, 0n], { account: alice.account }), "ContractPaused");
      await reverts(fund.write.transfer([mallory.account.address, 1n], { account: alice.account }), "ContractPaused");
      expect([await fund.read.balanceOf([alice.account.address]), await fund.read.totalSupply(), await dollar.read.balanceOf([fund.address])]).to.deep.equal([held, supply, 0n]);
      await fund.write.unpause({ account: admin.account });
      await fund.write.transfer([mallory.account.address, 1n], { account: alice.account });
      await fund.write.redeem([1n * SHARE, 0n], { account: alice.account });
    });

    it("a paused fund holds up the call desk's MAG7 and the lending market's collateral, and nothing is lost", async () => {
      const { fund, market, desk, admin, alice, bob } = await deploy();
      await market.write.unpause({ account: admin.account });
      await market.write.supplyCollateral([5n * SHARE], { account: alice.account });
      await desk.write.deposit([5n * SHARE], { account: bob.account });
      await fund.write.pause({ account: admin.account });
      // MAG7 cannot leave either contract while its token is paused; it stays where it is recorded.
      await reverts(market.write.withdrawCollateral([5n * SHARE], { account: alice.account }), "ContractPaused");
      await reverts(desk.write.withdrawDeposit([5n * SHARE], { account: bob.account }), "ContractPaused");
      expect(await market.read.collateralOf([alice.account.address])).to.equal(5n * SHARE);
      expect(await desk.read.depositOf([1n, bob.account.address])).to.equal(5n * SHARE);
      await fund.write.unpause({ account: admin.account });
      await market.write.withdrawCollateral([5n * SHARE], { account: alice.account });
      await desk.write.withdrawDeposit([5n * SHARE], { account: bob.account });
    });

    it("the demo dollar's administrator names the minter and nothing else", async () => {
      expect(await writes("GrabitDemoDollar")).to.deep.equal([
        "acceptAdministrator()", "approve(address,uint256)", "burn(uint256)", "claim()", "mint(address,uint256)", "proposeAdministrator(address)", "setMinter(address)", "transfer(address,uint256)", "transferFrom(address,address,uint256)",
      ]);
      // No pause, and burn() takes no account: a holder burns only their own.
      expect((await functionNames("GrabitDemoDollar")).filter(name => /pause/i.test(name))).to.deep.equal([]);
      const { dollar, admin, alice, mallory } = await deploy();
      const held = await dollar.read.balanceOf([alice.account.address]);
      await reverts(dollar.write.mint([admin.account.address, 1n], { account: admin.account }), "Unauthorized");
      await reverts(dollar.write.transferFrom([alice.account.address, admin.account.address, 1n], { account: admin.account }), "InsufficientAllowance");
      await reverts(dollar.write.setMinter([mallory.account.address], { account: mallory.account }), "Unauthorized");
      expect(await dollar.read.balanceOf([alice.account.address])).to.equal(held);
      // What it can do, stated on the page: name a minter, which then issues any amount. dUSD has no value.
      await dollar.write.setMinter([mallory.account.address], { account: admin.account });
      await dollar.write.mint([mallory.account.address, 1_000_000n * USD], { account: mallory.account });
      expect(await dollar.read.balanceOf([mallory.account.address])).to.equal(held + 1_000_000n * USD);
      expect(await dollar.read.balanceOf([alice.account.address])).to.equal(held);
    });

    it("the lending market's administrator can only pause", async () => {
      expect(await writes("GrabitLendingMarket")).to.deep.equal([
        "acceptAdministrator()", "accrueInterest()", "borrow(uint256)", "liquidate(address,uint256,uint256)", "pause()", "proposeAdministrator(address)", "repay(uint256)", "supply(uint256)", "supplyCollateral(uint256)", "unpause()",
        "withdraw(uint256)", "withdrawCollateral(uint256)",
      ]);
      const { market, dollar, fund, admin, alice, bob, mallory, publish } = await deploy();
      await market.write.unpause({ account: admin.account });
      await market.write.supply([1_000n * USD], { account: alice.account });
      await market.write.supplyCollateral([10n * SHARE], { account: bob.account });
      await market.write.borrow([400n * USD], { account: bob.account });
      await time.increase(30 * 86_400);
      await publish(NAV);
      await market.write.accrueInterest();
      expect((await market.read.reserves()) > 0n).to.equal(true);
      // The administrator has no balance in the market, so every way out of it is closed to it:
      // it cannot take a lender's dollars, a borrower's MAG7 or the reserves.
      const before = [await dollar.read.balanceOf([market.address]), await fund.read.balanceOf([market.address])];
      await reverts(market.write.withdraw([1n], { account: admin.account }), "InsufficientBalance");
      await reverts(market.write.withdraw([maxUint256], { account: admin.account }), "InvalidAmount");
      await reverts(market.write.withdrawCollateral([1n], { account: admin.account }), "InsufficientBalance");
      await reverts(market.write.borrow([10n * USD], { account: admin.account }), "InsufficientCollateral");
      expect([await dollar.read.balanceOf([market.address]), await fund.read.balanceOf([market.address])]).to.deep.equal(before);
      for (const account of [alice.account, mallory.account]) {
        await reverts(market.write.pause({ account }), "Unauthorized");
        await reverts(market.write.unpause({ account }), "Unauthorized");
        await reverts(market.write.proposeAdministrator([mallory.account.address], { account }), "Unauthorized");
      }
    });

    it("the lending market's pause never blocks an exit", async () => {
      const { market, admin, alice, bob, mallory, publish } = await deploy();
      await market.write.unpause({ account: admin.account });
      await market.write.supply([2_000n * USD], { account: alice.account });
      await market.write.supplyCollateral([10n * SHARE], { account: bob.account });
      await market.write.borrow([500n * USD], { account: bob.account });
      await market.write.pause({ account: admin.account });
      // New positions stop.
      await reverts(market.write.supply([1n * USD], { account: alice.account }), "ContractPaused");
      await reverts(market.write.supplyCollateral([1n * SHARE], { account: bob.account }), "ContractPaused");
      await reverts(market.write.borrow([10n * USD], { account: bob.account }), "ContractPaused");
      // Liquidating, repaying and withdrawing do not.
      await publish(70n * USD);
      await market.write.liquidate([bob.account.address, 100n * USD, 0n], { account: mallory.account });
      await publish(NAV);
      await market.write.repay([maxUint256], { account: bob.account });
      await market.write.withdrawCollateral([maxUint256], { account: bob.account });
      await market.write.withdraw([maxUint256], { account: alice.account });
      expect(await market.read.totalSupplyPrincipal()).to.equal(0n);
    });
  });
});
