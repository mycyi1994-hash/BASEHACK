/**
 * Who can do what to each Basegate contract: the administrator, the record publisher, the dUSD minter
 * and whether the contract is paused, read from the contracts themselves once they are deployed, with
 * what each key can and cannot do by the contracts' source. A reader can check every line on
 * Basescan; nothing here is taken from this server.
 *
 * The statements come from the security review (docs/SECURITY_REVIEW.md). Every "cannot" names what
 * backs it: a test of the contract, or the place in its source. tests/permissions.test.mjs fails when
 * one of those references no longer exists, and onchain/test/Permissions.test.ts fails when a contract
 * gains a function that only a key can call, or a contract said to have no key gains one.
 */
import { DEFAULT_SETTLEMENT_CHAIN } from "../chains";
import { call, type Rpc } from "./fund";
import { BASE_MAINNET } from "./constituents";
import { NOT_DEPLOYED, NOT_DEPLOYED_MAINNET, deployment, mainnetDeployment } from "../deployment";

export const PERMISSION_SELECTORS = { administrator: "0xf53d0a8e", pendingAdministrator: "0x6a75f3a0", paused: "0x5c975abb", publisher: "0x8c72c54e", minter: "0x07546172", owner: "0x8da5cb5b" } as const;

type Role = "administrator" | "pendingAdministrator" | "publisher" | "minter" | "owner";
export type ContractControl = {
  name: string;
  address: string;
  roles: { label: string; holder: string | null }[];
  pausable: boolean;
  /** Null when the contract cannot be paused or the read failed. */
  paused: boolean | null;
  can: string;
  cannot: string;
};

/** Something a key cannot do, with the test or the source that shows it. */
export type Limit = { statement: string; evidence: { file: string; contains: string } };

export type PermissionEntry = {
  id: string;
  /** The name the pages use, and the Solidity contract behind it. */
  name: string;
  contract: string;
  chain: "Base Sepolia" | "Base";
  /** The pinned address, or null while the contract is not deployed. */
  address: string | null;
  roles: [string, Role][];
  pausable: boolean;
  /** One line: which keys exist. */
  keys: string;
  /** What each key, or anyone, can do. */
  can: string[];
  cannot: Limit[];
  /** What the contract relies on that a key elsewhere controls. */
  dependsOn?: string;
};

const test = (contains: string): Limit["evidence"] => ({ file: "onchain/test/Permissions.test.ts", contains });
const NO_KEY = "No key exists: no owner, administrator, pause or setter.";
const noKey = (contract: string): Limit => ({
  statement: "Nobody can pause it, change its rules or take what it holds: it has no function that only one account can call.",
  evidence: test(`${contract} has no key`),
});

/** Addresses the app knows by name: the deployed ones of lib/deployment.ts. */
export function knownAddresses(): Record<string, string> {
  const pins = deployment();
  const named: Array<[string | null, string]> = [
    [pins.administrator, "Basegate administrator"],
    [pins.relayer, "Settlement relayer"],
    [pins.fund, "MAG7 fund contract"],
    [pins.keeper, "Arbitrage keeper"],
  ];
  return Object.fromEntries(named.filter((entry): entry is [string, string] => entry[0] !== null));
}

/**
 * Every contract of the project, deployed or not, in the order the pages list them: the Base Sepolia
 * stack first, then the read-only contracts meant for Base mainnet.
 */
export function permissionCatalogue(): PermissionEntry[] {
  const pins = deployment();
  const mainnet = mainnetDeployment();
  const v4 = pins.v4Pool;
  const range = pins.rangePool;
  return [
    {
      id: "registry", name: "NAV registry", contract: "GrabitNavRegistry", chain: "Base Sepolia", address: pins.registry,
      roles: [["Administrator", "administrator"], ["Publisher", "publisher"]], pausable: true,
      keys: "Two keys: the administrator and the publisher (the settlement relayer).",
      can: [
        "The publisher adds NAV records and rebalance hashes. Each NAV record must be later than the one before it and at most a minute ahead of the chain.",
        "The administrator can pause and resume new records, name another publisher, and hand over administration in two steps.",
        "The fund, the lending market, the options desks and the two Uniswap v4 pools all price from these records, so whoever holds the publisher key, or the administrator by naming a publisher, sets the price they use. Nothing on chain limits how far one record moves the NAV.",
      ],
      cannot: [
        { statement: "Nobody can edit or delete a published record, or publish the same one twice.", evidence: test("the registry only appends") },
        { statement: "Nobody can publish a record dated before the last one, or more than a minute ahead of the chain.", evidence: { file: "onchain/test/SecurityReview.test.ts", contains: "SR-02 the registry refuses a record dated ahead of the chain" } },
        { statement: "The administrator cannot publish a record itself, and the publisher cannot pause or name anyone.", evidence: test("only the administrator and the publisher call the registry's guarded functions") },
        { statement: "It holds no MAG7 and no dUSD, so no key here can move anyone's.", evidence: test("the registry only appends") },
      ],
    },
    {
      id: "fund", name: "MAG7 fund", contract: "GrabitBasketFund", chain: "Base Sepolia", address: pins.fund,
      roles: [["Administrator", "administrator"]], pausable: true,
      keys: "One key: the administrator.",
      can: [
        "The administrator can pause the fund and hand over administration in two steps.",
        "While the fund is paused, investing, redeeming and every MAG7 transfer stop. That also holds up whatever has to move MAG7: the pools, the call desk's deposits and claims, and collateral withdrawals and liquidations at the lending market, until it is unpaused.",
      ],
      cannot: [
        { statement: "The administrator cannot issue MAG7: shares are created only by invest() at the latest recorded NAV.", evidence: test("the fund's administrator can only pause") },
        { statement: "The administrator cannot move, burn or seize anyone's MAG7.", evidence: test("the fund's administrator can only pause") },
        { statement: "Nobody can change the $10 minimum, the one-hour limit on the NAV's age, or the registry the fund reads.", evidence: { file: "contracts/GrabitBasketFund.sol", contains: "INavRegistry public immutable registry;" } },
      ],
      dependsOn: "The NAV registry's records: orders fill at the latest one.",
    },
    {
      id: "dollar", name: "dUSD demo dollar", contract: "GrabitDemoDollar", chain: "Base Sepolia", address: pins.dollar,
      roles: [["Administrator", "administrator"], ["Minter", "minter"]], pausable: false,
      keys: "Two keys: the administrator and the minter (the MAG7 fund contract).",
      can: [
        "Anyone can claim 10,000 dUSD once a day.",
        "The minter issues dUSD; it is the MAG7 fund, which issues what a redemption pays.",
        "The administrator names the minter. It could name any address, which could then issue any amount of dUSD. dUSD is a demo token with no value.",
      ],
      cannot: [
        { statement: "Nobody can take, freeze or burn another account's dUSD; a holder burns only their own.", evidence: test("the demo dollar's administrator names the minter and nothing else") },
        { statement: "It has no pause: transfers cannot be stopped.", evidence: test("the demo dollar's administrator names the minter and nothing else") },
      ],
    },
    {
      id: "feed", name: "NAV feed", contract: "GrabitNavFeed", chain: "Base Sepolia", address: pins.feed, roles: [], pausable: false, keys: NO_KEY,
      can: ["Serves the registry's latest MAG7 NAV in the Chainlink price-feed interface, to anyone."],
      cannot: [noKey("GrabitNavFeed")],
      dependsOn: "The NAV registry's records.",
    },
    {
      id: "sessionGuard", name: "US session guard (Base Sepolia)", contract: "GrabitSessionGuard", chain: "Base Sepolia", address: pins.sessionGuard, roles: [], pausable: false, keys: NO_KEY,
      can: ["Computes from the block's time whether the US stock session is open, for the two Uniswap v4 pools."],
      cannot: [noKey("GrabitSessionGuard"), { statement: "Nobody can change its calendar or its session mode: the calendar ends on 31 Dec 2028 and it reports the market closed after that.", evidence: { file: "contracts/GrabitSessionGuard.sol", contains: "uint256 public constant CALENDAR_END" } }],
    },
    {
      id: "pool", name: "MAG7/dUSD pool", contract: "GrabitMag7Pool", chain: "Base Sepolia", address: pins.pool, roles: [], pausable: false, keys: NO_KEY,
      can: ["Anyone trades and adds or removes their own liquidity, at the pool's fixed 0.30% fee."],
      cannot: [noKey("GrabitMag7Pool")],
      dependsOn: "A paused MAG7 fund stops MAG7 moving in or out.",
    },
    {
      id: "arbitrage", name: "NAV arbitrage", contract: "GrabitNavArbitrage", chain: "Base Sepolia", address: pins.arbitrage, roles: [], pausable: false, keys: NO_KEY,
      can: ["Anyone closes the pool's gap to the NAV through the fund in one transaction, with their own demo dollars."],
      cannot: [noKey("GrabitNavArbitrage")],
    },
    {
      id: "lending", name: "Lending market", contract: "GrabitLendingMarket", chain: "Base Sepolia", address: pins.lending,
      roles: [["Administrator", "administrator"]], pausable: true,
      keys: "One key: the administrator.",
      can: [
        "The administrator can pause and resume new lending, new collateral and new loans, and hand over administration in two steps. The market starts paused.",
      ],
      cannot: [
        { statement: "Its pause never blocks repaying, withdrawing or liquidating.", evidence: test("the lending market's pause never blocks an exit") },
        { statement: "The administrator cannot move a lender's dUSD or a borrower's MAG7, and cannot take the market's reserves: no function pays it anything.", evidence: test("the lending market's administrator can only pause") },
        { statement: "Nobody can change the interest curve, the 50% borrowing limit, the 65% liquidation threshold or the 8% bonus.", evidence: { file: "contracts/GrabitLendingMarket.sol", contains: "uint256 public constant LIQUIDATION_THRESHOLD = 0.65e18;" } },
      ],
      dependsOn: "The NAV registry's records value the collateral, and a paused MAG7 fund holds up collateral withdrawals and liquidations.",
    },
    {
      id: "callDesk", name: "Covered call desk", contract: "GrabitCallDesk", chain: "Base Sepolia", address: pins.callDesk, roles: [], pausable: false, keys: NO_KEY,
      can: ["Anyone deposits MAG7, starts an epoch, buys calls, submits the settlement record, settles, voids after 14 days without a record, and claims."],
      cannot: [
        noKey("GrabitCallDesk"),
        { statement: "Nobody can settle an epoch on any record but the first one at or after expiry.", evidence: { file: "onchain/test/SecurityReview.test.ts", contains: "refuses a later record on the call desk" } },
      ],
      dependsOn: "The NAV registry's records set the strike, the premium and the settlement, and a paused MAG7 fund holds up MAG7 claims.",
    },
    {
      id: "putDesk", name: "Cash-secured put desk", contract: "GrabitPutDesk", chain: "Base Sepolia", address: pins.putDesk, roles: [], pausable: false, keys: NO_KEY,
      can: ["Anyone deposits dUSD collateral, starts an epoch, buys puts, submits the settlement record, settles, voids after 14 days without a record, and claims."],
      cannot: [
        noKey("GrabitPutDesk"),
        { statement: "Nobody can settle an epoch on any record but the first one at or after expiry.", evidence: { file: "onchain/test/SecurityReview.test.ts", contains: "refuses a later record on the put desk" } },
      ],
      dependsOn: "The NAV registry's records set the strike, the premium and the settlement.",
    },
    {
      id: "v4Hook", name: "Uniswap v4 hook", contract: "GrabitRwaLiquidityHook", chain: "Base Sepolia", address: v4?.hook ?? null, roles: [], pausable: false, keys: NO_KEY,
      can: ["Moves its pool to each NAV record and holds the liquidity for its depositors, who deposit and withdraw at any time. Anyone can call repeg()."],
      cannot: [
        noKey("GrabitRwaLiquidityHook"),
        { statement: "Only Uniswap's PoolManager can call its hooks, and nobody else can add liquidity to its pool or open a pool with it.", evidence: { file: "onchain/test/GrabitRwaLiquidityHook.test.ts", contains: "lets only the hook add liquidity to its pool or open a pool with it" } },
      ],
      dependsOn: "The NAV registry's records set where the pool sits and its fee, and a paused MAG7 fund stops MAG7 moving.",
    },
    {
      id: "v4Router", name: "Uniswap v4 router", contract: "GrabitV4Router", chain: "Base Sepolia", address: v4?.router ?? null, roles: [], pausable: false, keys: NO_KEY,
      can: ["Swaps on a Uniswap v4 pool for whoever calls it, with the least they accept and a deadline, from the caller's own tokens."],
      cannot: [noKey("GrabitV4Router")],
    },
    {
      id: "poolManager", name: "Uniswap v4 PoolManager", contract: "PoolManager (Uniswap v4-core)", chain: "Base Sepolia", address: v4?.poolManager ?? null,
      roles: [["Owner", "owner"]], pausable: false,
      keys: "One key, Uniswap's: the PoolManager's owner.",
      can: ["Uniswap v4-core as published. Its owner can set Uniswap's protocol fee, which is zero now."],
      cannot: [{ statement: "By Uniswap's own source (v4-core 1.0.2, the version this repository builds and tests against), the owner cannot move a pool's liquidity or change a pool's hook.", evidence: { file: "onchain/package.json", contains: '"@uniswap/v4-core": "1.0.2"' } }],
    },
    {
      id: "rangeHook", name: "Range pool hook", contract: "GrabitRangeLiquidityHook", chain: "Base Sepolia", address: range?.hook ?? null, roles: [], pausable: false, keys: NO_KEY,
      can: ["Opens each provider's bins near the NAV and closes them for their owner at any time, with their tokens and fees."],
      cannot: [
        noKey("GrabitRangeLiquidityHook"),
        { statement: "Nobody can close or move another provider's position.", evidence: { file: "onchain/test/GrabitRangeLiquidityHook.test.ts", contains: "NotOwner" } },
      ],
      dependsOn: "The NAV registry's records set the band swaps must stay in and the fee, and a paused MAG7 fund stops MAG7 moving.",
    },
    {
      id: "rangeArbitrage", name: "Range pool arbitrage", contract: "GrabitRangeArbitrage", chain: "Base Sepolia", address: range?.arbitrage ?? null, roles: [], pausable: false, keys: NO_KEY,
      can: ["Anyone brings the range pool back to the NAV through the fund in one transaction."],
      cannot: [
        noKey("GrabitRangeArbitrage"),
        { statement: "It draws demo dollars only from its own caller, never from another account that approved it.", evidence: { file: "onchain/test/GrabitRangeLiquidityHook.test.ts", contains: "another account's approval is never drawn on" } },
      ],
    },
    {
      id: "feedNav", name: "MAG7 on-chain NAV", contract: "GrabitFeedNav", chain: "Base", address: null, roles: [], pausable: false, keys: NO_KEY,
      can: ["Computes the MAG7 NAV from the seven NAV feeds on Base, for anyone, and refuses to answer while a feed is stale or a constituent is paused in the feeds' own registry."],
      cannot: [noKey("GrabitFeedNav"), { statement: "Nobody can change its constituents or units: a rebalance is a new contract.", evidence: test("GrabitFeedNav has no key") }],
      dependsOn: "The NAV feeds and their registry on Base, which their operators control. It holds no funds.",
    },
    {
      id: "mainnetSessionGuard", name: "US session guard (Base)", contract: "GrabitSessionGuard", chain: "Base", address: mainnet.sessionGuard, roles: [], pausable: false, keys: NO_KEY,
      can: ["Serves a price feed only while the US stock session is open, and says when it next opens, to anyone."],
      cannot: [noKey("GrabitSessionGuard")],
      dependsOn: "The feed it wraps. It holds no funds.",
    },
    {
      id: "mainnetSessionGuardFeedHours", name: "US session guard, feed hours (Base)", contract: "GrabitSessionGuard", chain: "Base", address: mainnet.sessionGuardFeedHours, roles: [], pausable: false, keys: NO_KEY,
      can: ["The same guard in its other mode: open while the NAV feeds update (Sunday 20:00 to Friday 20:00 New York, less holidays), for anyone to read."],
      cannot: [noKey("GrabitSessionGuard")],
      dependsOn: "The feed it wraps. It holds no funds.",
    },
    {
      id: "indicativeNav", name: "Weekend indicative value", contract: "GrabitIndicativeNav", chain: "Base", address: mainnet.indicativeNav, roles: [], pausable: false, keys: NO_KEY,
      can: ["Values MAG7's units at the Aerodrome pools' average prices while the US market is closed, for anyone to read. It is an indicative figure, not a NAV, and nothing here settles on it."],
      cannot: [noKey("GrabitIndicativeNav"), { statement: "Nobody can change its pools, its averaging window or its bounds.", evidence: test("GrabitIndicativeNav has no key") }],
      dependsOn: "The pools' prices, which whoever trades in them moves (within the contract's bounds), and the NAV feeds. It holds no funds.",
    },
    {
      id: "morphoOracle", name: "Session-aware Morpho oracle (adapter)", contract: "GrabitMorphoOracle", chain: "Base", address: mainnet.morphoOracle ?? null, roles: [], pausable: false, keys: NO_KEY,
      can: [`Gives a lending market on Morpho the price behind a session guard, and refuses while the US session is closed (or, if built that way, serves the last price). One is deployed per market by whoever opens that market; ${mainnet.morphoOracle ? "Basegate deployed one reference oracle, NVDAc against USDC over a guard around the Coinbase NVDA feed, for anyone to read." : "Basegate has deployed none."}`],
      cannot: [noKey("GrabitMorphoOracle")],
      dependsOn: "The session guard and feed it was built with, and its builder's choice of mode and age limits. It holds no funds.",
    },
    {
      id: "guardedAggregator", name: "Session-aware price aggregator (adapter)", contract: "GrabitGuardedAggregator", chain: "Base", address: mainnet.guardedAggregator ?? null, roles: [], pausable: false, keys: NO_KEY,
      can: [`Serves a session guard's price in the older Chainlink shape that Aave-style oracles read, and refuses while the US session is closed (or, if built that way, serves the last price). Deployed by whoever uses it; ${mainnet.guardedAggregator ? "Basegate deployed one reference aggregator over a guard around the Coinbase NVDA feed, for anyone to read." : "Basegate has deployed none."}`],
      cannot: [noKey("GrabitGuardedAggregator")],
      dependsOn: "The session guard and feed it was built with. It holds no funds.",
    },
    {
      id: "indexFactory", name: "Index factory", contract: "GrabitIndexFactory", chain: "Base", address: mainnet.indexFactory, roles: [], pausable: false, keys: NO_KEY,
      can: ["Anyone creates an index of up to ten of the listed NAV feeds with their own weights. An index is a price; it holds nothing."],
      cannot: [
        noKey("GrabitIndexFactory"),
        { statement: "Nobody can change the list of feeds, or an index once it is created: its creator has no power over it.", evidence: test("GrabitIndexFactory has no key") },
      ],
      dependsOn: "The NAV feeds on Base, which their operators control.",
    },
  ];
}

type Spec = { name: string; address: string; roles: [string, Role][]; pausable: boolean; can: string; cannot: string };

/** The deployed Base Sepolia contracts' specs, for the Integrations page; none while nothing is deployed. */
export function controlSpecs(): Spec[] {
  return permissionCatalogue()
    .filter((entry): entry is PermissionEntry & { address: string } => entry.chain === "Base Sepolia" && entry.address !== null)
    .map(entry => ({ name: entry.name, address: entry.address, roles: entry.roles, pausable: entry.pausable, can: entry.can.join(" "), cannot: entry.cannot.map(limit => limit.statement).join(" ") }));
}

const asAddress = (value: unknown): string | null => {
  if (typeof value !== "string" || value.length < 66) return null;
  const address = `0x${value.slice(-40)}`.toLowerCase();
  return /^0x0{40}$/.test(address) ? null : address;
};
const asBool = (value: unknown): boolean | null => typeof value === "string" && value.length >= 66 ? BigInt(value) !== 0n : null;

type Readable = { address: string; roles: [string, Role][]; pausable: boolean };
async function readRoles(rpc: Rpc, spec: Readable, block: string) {
  const [roles, paused] = await Promise.all([
    Promise.all(spec.roles.map(async ([label, role]) => ({ label, holder: asAddress(await call(rpc, spec.address, PERMISSION_SELECTORS[role], block).catch(() => null)) }))),
    spec.pausable ? call(rpc, spec.address, PERMISSION_SELECTORS.paused, block).then(asBool).catch(() => null) : Promise.resolve(null),
  ]);
  return { roles, paused };
}

/** Every deployed Base Sepolia contract's roles and pause state, read at one block. A read that fails is null. */
export async function readControls(rpc: Rpc, block = "latest"): Promise<ContractControl[]> {
  return Promise.all(controlSpecs().map(async spec => ({ name: spec.name, address: spec.address, pausable: spec.pausable, can: spec.can, cannot: spec.cannot, ...(await readRoles(rpc, spec, block)) })));
}

export type PermissionStatus =
  /** Not pinned: nothing to read. */
  | "not_deployed"
  /** Pinned, and its roles were read from the chain (or it has none to read). */
  | "live"
  /** Pinned, but a role or the pause flag could not be read. */
  | "unavailable";

export type PermissionState = PermissionEntry & {
  status: PermissionStatus;
  /** What a page or API says about the status, in words. */
  statusText: string;
  explorerUrl: string | null;
  holders: { label: string; holder: string | null }[];
  /** Null when the contract cannot be paused, is not deployed or the read failed. */
  paused: boolean | null;
};

const explorer = (entry: PermissionEntry) => entry.address === null ? null : `${(entry.chain === "Base" ? BASE_MAINNET : DEFAULT_SETTLEMENT_CHAIN).explorerUrl}/address/${entry.address}`;
const notDeployed = (entry: PermissionEntry): PermissionState => ({
  ...entry, status: "not_deployed", statusText: entry.chain === "Base" ? NOT_DEPLOYED_MAINNET : NOT_DEPLOYED, explorerUrl: null, holders: entry.roles.map(([label]) => ({ label, holder: null })), paused: null,
});

/** The catalogue before anything is read: what a page shows first, and all there is while nothing is deployed. */
export function permissionStates(): PermissionState[] {
  return permissionCatalogue().map(entry => entry.address === null ? notDeployed(entry) : {
    ...entry, status: "unavailable", statusText: `Not read from ${entry.chain} yet`, explorerUrl: explorer(entry), holders: entry.roles.map(([label]) => ({ label, holder: null })), paused: null,
  });
}

/**
 * The catalogue with every deployed contract's administrator, publisher, minter and pause flag read
 * from Base Sepolia. A contract that is not pinned says so and is not read; a contract with no key
 * has nothing to read. The Base mainnet contracts have no key, so nothing is read there.
 */
export async function readPermissions(rpc: Rpc, block = "latest"): Promise<PermissionState[]> {
  return Promise.all(permissionCatalogue().map(async (entry): Promise<PermissionState> => {
    if (entry.address === null) return notDeployed(entry);
    const base = { ...entry, explorerUrl: explorer(entry) };
    if (entry.chain === "Base" || (entry.roles.length === 0 && !entry.pausable)) return { ...base, status: "live", statusText: `Deployed on ${entry.chain}. ${NO_KEY}`, holders: [], paused: null };
    const { roles, paused } = await readRoles(rpc, { address: entry.address, roles: entry.roles, pausable: entry.pausable }, block);
    const failed = roles.some(role => role.holder === null) || (entry.pausable && paused === null);
    return {
      ...base, holders: roles, paused,
      status: failed ? "unavailable" : "live",
      statusText: failed ? `${entry.chain} could not be read for every role` : !entry.pausable ? `Read from ${entry.chain}` : paused ? "Paused now" : "Not paused",
    };
  }));
}

/** The body of GET /api/v1/permissions. */
export function permissionsBody(states: PermissionState[]) {
  return {
    about: "Who can do what to each Basegate contract. Roles and pause flags are read from the contracts when they are deployed; the statements come from the contracts' source, and each limit names the test or source line that shows it. The contracts are unaudited demo contracts.",
    network: DEFAULT_SETTLEMENT_CHAIN.name,
    chainId: DEFAULT_SETTLEMENT_CHAIN.chainId,
    deployed: states.some(state => state.status !== "not_deployed"),
    noKey: states.filter(state => state.roles.length === 0).map(state => state.contract).filter((contract, index, all) => all.indexOf(contract) === index),
    contracts: states.map(state => ({
      id: state.id, name: state.name, contract: state.contract, chain: state.chain, address: state.address, explorerUrl: state.explorerUrl,
      status: state.status, statusText: state.statusText,
      keys: state.keys,
      roles: state.holders.map(holder => ({ role: holder.label, holder: holder.holder })),
      pausable: state.pausable, paused: state.paused,
      can: state.can,
      cannot: state.cannot.map(limit => ({ statement: limit.statement, evidence: `${limit.evidence.file}: ${limit.evidence.contains}` })),
      dependsOn: state.dependsOn ?? null,
    })),
  };
}
