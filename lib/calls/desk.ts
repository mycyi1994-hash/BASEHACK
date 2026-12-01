/**
 * The MAG7 covered call desk on Base Sepolia (contracts/GrabitCallDesk.sol): MAG7 holders deposit
 * shares for a weekly epoch, the desk sells one-week calls on them for demo dollars at the
 * Black–Scholes price it computes on chain, and settles them against the first MAG7 NAV record at
 * or after expiry. This module holds the contract's arithmetic (to the micro, with its rounding), its
 * calls, its reads and the browser's checks of what it charged and what it settled on. The app
 * carries no keccak, so selectors and topics are pinned here and tied to the compiled contract in
 * onchain/test/GrabitCallDesk.test.ts. Demo dollars and MAG7 have no value.
 */
import { deployment, requireDeployed } from "../deployment";
import { STOCKS_PRODUCT_KEY } from "../stocks/onchain";
import {
  FUND_DEPLOYMENT, FUND_SELECTORS, addressWord, atBlock, call, fundErrorMessage, fundRpc, hexBlock, quantity, readBlock, revertData, word, words,
  type FundReceipt, type Rpc, type TransactionCall,
} from "../stocks/fund";
import { callPriceMicros } from "./black-scholes";

const ONE_SHARE = 1_000_000n;
const WAD = 10n ** 18n;

/** The contract's fixed rules (constants in GrabitCallDesk). */
export const CALL_DESK_RULES = {
  /** Calls expire a week after their epoch starts. */
  epochSeconds: 7 * 86_400,
  /** Sales stop a day before expiry. */
  salesCloseSeconds: 86_400,
  /** The settlement delay: the record (the first at or after expiry, which the registry proves) is on chain for two hours before the epoch settles. The contract's constant is still called CHALLENGE_WINDOW; nothing can be challenged. */
  challengeSeconds: 2 * 3_600,
  /** With no settlement record 14 days after expiry, anyone can void the epoch. */
  voidAfterSeconds: 14 * 86_400,
  /** The fund refuses a NAV over an hour old, and so does the desk when it prices a call. */
  maxNavAgeSeconds: 3_600,
} as const;

export type CallDeskTerms = { strikeBps: number; volatility: number; rate: number };

/**
 * The terms `npm run deploy:call-desk` gives the desk (onchain/scripts/deploy-call-desk.ts): a strike
 * 2% above the starting NAV, 30% implied volatility and a 4% rate, a year. They are fixed in the
 * constructor and nobody can change them; once the desk is deployed the app reads them from it.
 */
export const CALL_DESK_TERMS: CallDeskTerms = { strikeBps: 200, volatility: 0.30, rate: 0.04 };

/**
 * How far the browser's double-precision premium may be from the contract's, per share: 2 micros
 * ($0.000002). onchain/test/GrabitCallDesk.test.ts measures at most 1 micro (the contract rounds
 * down) over 1,620 inputs.
 */
export const PREMIUM_TOLERANCE_MICROS = 2n;

const ceilDiv = (a: bigint, b: bigint) => (a === 0n ? 0n : (a - 1n) / b + 1n);

/** The strike for a starting NAV: NAV × (1 + strikeBps), rounded up to the micro, as on chain. */
export const strikeFor = (navMicros: bigint, strikeBps: number) => ceilDiv(navMicros * BigInt(10_000 + strikeBps), 10_000n);

/** The Black–Scholes premium per share in micros, rounded down: the browser's recomputation. */
export function premiumPerShareMicros(spotMicros: bigint, strikeMicros: bigint, secondsToExpiry: number, terms: Pick<CallDeskTerms, "volatility" | "rate">): bigint {
  if (spotMicros <= 0n || strikeMicros <= 0n) return 0n;
  return BigInt(Math.floor(callPriceMicros(spotMicros, strikeMicros, Math.max(0, secondsToExpiry), terms.volatility, terms.rate)));
}

/** What `sharesMicros` calls cost at `perShareMicros`, rounded up, as buyCalls charges. */
export const premiumCost = (sharesMicros: bigint, perShareMicros: bigint) => ceilDiv(sharesMicros * perShareMicros, ONE_SHARE);

/** What calls on `sharesMicros` pay at settlement, in MAG7: shares × (NAV − K) / NAV, rounded down. */
export const payoutFor = (sharesMicros: bigint, strikeMicros: bigint, navMicros: bigint) =>
  navMicros <= strikeMicros ? 0n : sharesMicros * (navMicros - strikeMicros) / navMicros;

/** The browser's check of a premium the contract quoted: its own figure and whether the two agree. */
export function checkPremium(chargedMicros: bigint, spotMicros: bigint, strikeMicros: bigint, secondsToExpiry: number, terms: CallDeskTerms) {
  const recomputedMicros = premiumPerShareMicros(spotMicros, strikeMicros, secondsToExpiry, terms);
  const differenceMicros = chargedMicros > recomputedMicros ? chargedMicros - recomputedMicros : recomputedMicros - chargedMicros;
  return { recomputedMicros, differenceMicros, matches: differenceMicros <= PREMIUM_TOLERANCE_MICROS };
}

export type CallEpochStatus = "pending" | "live" | "settled" | "voided";
const STATUSES: CallEpochStatus[] = ["pending", "live", "settled", "voided"];

/** GrabitCallDesk.Epoch, decoded. Times are unix seconds (0 when not set). */
export type CallEpoch = {
  id: number;
  status: CallEpochStatus;
  startedAt: number;
  expiry: number;
  startNavEffectiveAt: number;
  startNavMicros: bigint;
  strikeMicros: bigint;
  startPremiumMicros: bigint;
  depositedShares: bigint;
  soldShares: bigint;
  premiumsMicros: bigint;
  settlementNavMicros: bigint;
  settlementEffectiveAt: number;
  settlementSubmittedAt: number;
  payoutShares: bigint;
};

/** The 14 words epoch(id) returns, in the struct's order. */
export function decodeEpoch(id: number, value: unknown): CallEpoch {
  const w = words(value, 14);
  const status = STATUSES[Number(w[0])];
  if (!status) throw new Error("Base Sepolia returned an invalid value.");
  const n = (i: number) => Number(w[i]);
  return {
    id, status, startedAt: n(1), expiry: n(2), startNavEffectiveAt: n(3), startNavMicros: w[4], strikeMicros: w[5], startPremiumMicros: w[6],
    depositedShares: w[7], soldShares: w[8], premiumsMicros: w[9], settlementNavMicros: w[10], settlementEffectiveAt: n(11), settlementSubmittedAt: n(12), payoutShares: w[13],
  };
}

export const CALL_DESK_SELECTORS = {
  pendingEpoch: "0xf552501a",
  lastStartedEpoch: "0x3aa46a8b",
  epoch: "0x5487c577",
  strikeBps: "0xc085b4b6",
  volatilityWad: "0x4164c8e8",
  rateWad: "0xde8d2dab",
  quote: "0xed1bd76c",
  premiumPerShare: "0xb4137484",
  depositOf: "0x3470a719",
  callsOf: "0x9689b26c",
  claimable: "0xa0c7f71c",
  deposit: "0xb6b55f25",
  withdrawDeposit: "0x33289a46",
  startEpoch: "0xa2c8b177",
  buyCalls: "0x6efa88c7",
  submitSettlement: "0x9fcc2895",
  submitLatestSettlement: "0xd80ecf81",
  settle: "0x8df82800",
  voidEpoch: "0xc8537f03",
  claim: "0x379607f5",
  claimAndDeposit: "0x51756ff9",
} as const;

export const CALL_DESK_EVENTS = {
  deposited: "0x1599c0fcf897af5babc2bfcf707f5dc050f841b044d97c3251ecec35b9abf80b",
  depositWithdrawn: "0xae1f357660ab777dcfd38c0ab6357834684ec26289ecfa07ec65dbf6c3c64312",
  epochStarted: "0x4e02ce9e3add768fab1f5bddfe3aa4dfc99826b5610e89b6ffd328227bacbf94",
  callsBought: "0xaf44857f8d0add9a88110feee5c19928a5bb39fe2148f6e7c047413fbe17892a",
  settlementSubmitted: "0xaae8150b974ec3b97d1a451440617869aab523766060cedb2cfd1db74f061f5a",
  epochSettled: "0x0b496de2d9692d2bc3a924934b809c49897ca63cedbc46bd4cf0365fc062078a",
  epochVoided: "0x7542866bbc973db3dae5fab821f65817f8f5afd4001141f14601bccbf28e1033",
  claimed: "0x7ec449c137c4f06e1c26996b02c803b97cbe0745f8530cac6631c2fbc23c4dee",
} as const;

/** The desk's errors, in plain words. The fund's own (a NAV too old, none yet) come through fundErrorMessage. */
export const CALL_DESK_ERRORS: Record<string, string> = {
  "0x646cf558": "You already claimed from this epoch.",
  "0xac235bb4": "That is more calls than the desk has left to sell this epoch.",
  "0x2b11bdc2": "This epoch already has its settlement record, and its two hours have passed. Settle the epoch.",
  "0x9db52e49": "The settlement record was submitted less than two hours ago. Settle once its two hours have passed.",
  "0x7ed2aa28": "This epoch has not settled yet.",
  "0xea812c3e": "No epoch is live right now.",
  "0x0e1eddda": "That is more than you deposited for the next epoch.",
  "0x2c5211c6": "Enter an amount greater than zero.",
  "0xee5125fb": "Submit the settlement record first.",
  "0xb8b92567": "The calls have not expired yet.",
  "0x69b95dc9": "Nothing is deposited for the next epoch yet.",
  "0x969bf728": "You have nothing to claim from this epoch.",
  "0xe9a56c20": "That buys too few calls to cost anything. Enter a larger amount.",
  "0x69ecd0c5": "The current epoch has to settle before the next one starts.",
  "0x1c42da14": "That NAV record is from before expiry.",
  "0x7ef1cbc5": "This epoch already has its settlement record, the first one at or after expiry.",
  "0x59ea4052": "The NAV registry has no such record.",
  "0xa46ea88d": "That is not the first NAV record at or after expiry. Submit the first one.",
  "0x0671dd5e": "Sales of this epoch's calls have closed. They close a day before expiry.",
  "0xfd2a22c9": "A settlement record was submitted, so this epoch settles rather than being voided.",
  "0x72bfa79e": "The premium went up before your order was confirmed. Review the order again.",
  "0xbdd34e0d": "An epoch can be voided only 14 days after expiry with no settlement record.",
};

/** A customer-facing reason for a failed desk request, in the desk's words where it has them. */
export function callDeskErrorMessage(error: unknown): string {
  const data = revertData(error);
  return (data && CALL_DESK_ERRORS[data.slice(0, 10).toLowerCase()]) ?? fundErrorMessage(error);
}

const desk = () => requireDeployed("callDesk");
const deskCall = (selector: string, ...values: bigint[]): TransactionCall => ({ to: desk(), data: `${selector}${values.map(word).join("")}` });
const approve = (token: string, micros: bigint): TransactionCall => ({ to: token, data: `${FUND_SELECTORS.approve}${addressWord(desk())}${word(micros)}` });

/** The transactions a wallet sends to the desk. Approvals are for the exact amount, never unlimited. */
export const callDeskCalls = {
  approveShares: (shares: bigint) => approve(FUND_DEPLOYMENT.fund, shares),
  approveDollars: (micros: bigint) => approve(FUND_DEPLOYMENT.dollar, micros),
  deposit: (shares: bigint) => deskCall(CALL_DESK_SELECTORS.deposit, shares),
  withdrawDeposit: (shares: bigint) => deskCall(CALL_DESK_SELECTORS.withdrawDeposit, shares),
  startEpoch: () => deskCall(CALL_DESK_SELECTORS.startEpoch),
  buyCalls: (shares: bigint, maxPremiumMicros: bigint) => deskCall(CALL_DESK_SELECTORS.buyCalls, shares, maxPremiumMicros),
  submitLatestSettlement: (epoch: number) => deskCall(CALL_DESK_SELECTORS.submitLatestSettlement, BigInt(epoch)),
  submitSettlement: (epoch: number, record: NavRecord) =>
    ({ to: desk(), data: `${CALL_DESK_SELECTORS.submitSettlement}${word(BigInt(epoch))}${word(record.navMicros)}${word(record.sharesOutstandingMicros)}${record.holdingsHash.slice(2).toLowerCase()}${word(BigInt(record.effectiveAt))}` }),
  settle: (epoch: number) => deskCall(CALL_DESK_SELECTORS.settle, BigInt(epoch)),
  voidEpoch: (epoch: number) => deskCall(CALL_DESK_SELECTORS.voidEpoch, BigInt(epoch)),
  claim: (epoch: number) => deskCall(CALL_DESK_SELECTORS.claim, BigInt(epoch)),
  claimAndDeposit: (epoch: number) => deskCall(CALL_DESK_SELECTORS.claimAndDeposit, BigInt(epoch)),
};

/** A price tolerance for buying calls: the premium may rise 1% between the quote and the block. */
export const withPremiumSlippage = (premiumMicros: bigint) => premiumMicros + premiumMicros / 100n + 1n;

export type CallQuote = { perShareMicros: bigint; navMicros: bigint; navEffectiveAt: number } | { perShareMicros: null; reason: string };

export type CallDeskState = {
  block: number;
  /** The chain's time at that block (unix seconds). */
  time: number;
  terms: CallDeskTerms & { strikeBps: number; volatilityWad: bigint; rateWad: bigint };
  pendingEpoch: number;
  pendingDeposited: bigint;
  /** The latest epoch that started, live or final; null before the first. */
  current: CallEpoch | null;
  /** The price of one call now, or why it cannot be bought. */
  quote: CallQuote | null;
  /** Settled and voided epochs, newest first (at most HISTORY_EPOCHS). */
  history: CallEpoch[];
};

export type CallDeskAccount = {
  gasWei: bigint;
  sharesMicros: bigint;
  dollarsMicros: bigint;
  shareAllowanceMicros: bigint;
  dollarAllowanceMicros: bigint;
  /** MAG7 deposited for the pending epoch (withdrawable) and for the current one (locked until it settles). */
  pendingDeposit: bigint;
  currentDeposit: bigint;
  currentCalls: bigint;
  /** What final epochs owe this wallet. */
  claims: Array<{ epoch: number; shares: bigint; dollars: bigint }>;
};

/** How many final epochs the page reads back. */
export const HISTORY_EPOCHS = 12;

const idWord = (id: number) => word(BigInt(id));

/** The desk, and one wallet's place in it when `account` is given, read at one block. */
export async function readCallDesk(account: string | null, options: { rpc?: Rpc; minBlock?: number } = {}): Promise<{ desk: CallDeskState; account: CallDeskAccount | null }> {
  const rpc = options.rpc ?? fundRpc();
  const block = await readBlock(rpc, options.minBlock);
  const tag = hexBlock(block);
  const address = desk();
  const one = (to: string, data: string) => call(rpc, to, data, tag).then(value => words(value, 1)[0]);
  return atBlock(async () => {
    const header = await rpc("eth_getBlockByNumber", [tag, false]) as { timestamp?: unknown } | null;
    const time = Number(quantity(header?.timestamp));
    const [strikeBps, volatilityWad, rateWad, pending, lastStarted] = await Promise.all([
      one(address, CALL_DESK_SELECTORS.strikeBps), one(address, CALL_DESK_SELECTORS.volatilityWad), one(address, CALL_DESK_SELECTORS.rateWad),
      one(address, CALL_DESK_SELECTORS.pendingEpoch), one(address, CALL_DESK_SELECTORS.lastStartedEpoch),
    ]);
    const epochAt = async (id: number) => decodeEpoch(id, await call(rpc, address, `${CALL_DESK_SELECTORS.epoch}${idWord(id)}`, tag));
    const pendingId = Number(pending);
    const lastId = Number(lastStarted);
    const [pendingEpoch, current] = await Promise.all([epochAt(pendingId), lastId > 0 ? epochAt(lastId) : Promise.resolve(null)]);
    const finalIds = Array.from({ length: Math.min(HISTORY_EPOCHS, lastId) }, (_, index) => lastId - index);
    const history = (await Promise.all(finalIds.map(id => (id === lastId && current ? Promise.resolve(current) : epochAt(id))))).filter(epoch => epoch.status === "settled" || epoch.status === "voided");
    let quote: CallQuote | null = null;
    if (current?.status === "live") {
      // The contract quotes a size it could sell, so with under one share left ask for what is left: the
      // price per share it returns does not depend on the size. Nothing left is said plainly, not as a revert.
      const left = current.depositedShares - current.soldShares;
      if (left <= 0n) quote = { perShareMicros: null, reason: "Sold out: every call of this epoch has been bought." };
      else try {
        const [perShare, , nav, effectiveAt] = words(await call(rpc, address, `${CALL_DESK_SELECTORS.quote}${word(left < ONE_SHARE ? left : ONE_SHARE)}`, tag), 4);
        quote = { perShareMicros: perShare, navMicros: nav, navEffectiveAt: Number(effectiveAt) };
      } catch (error) {
        if (!/revert/i.test(error instanceof Error ? error.message : "") && !revertData(error)) throw error;
        quote = { perShareMicros: null, reason: callDeskErrorMessage(error) };
      }
    }
    const state: CallDeskState = {
      block, time,
      terms: { strikeBps: Number(strikeBps), volatility: Number(volatilityWad) / 1e18, rate: Number(rateWad) / 1e18, volatilityWad, rateWad },
      pendingEpoch: pendingId, pendingDeposited: pendingEpoch.depositedShares, current, quote, history,
    };
    if (!account) return { desk: state, account: null };
    const owner = addressWord(account);
    const spender = addressWord(address);
    const [gas, shares, dollars, shareAllowance, dollarAllowance, pendingDeposit, currentDeposit, currentCalls] = await Promise.all([
      rpc("eth_getBalance", [account, tag]).then(quantity),
      one(FUND_DEPLOYMENT.fund, `${FUND_SELECTORS.balanceOf}${owner}`),
      one(FUND_DEPLOYMENT.dollar, `${FUND_SELECTORS.balanceOf}${owner}`),
      one(FUND_DEPLOYMENT.fund, `${FUND_SELECTORS.allowance}${owner}${spender}`),
      one(FUND_DEPLOYMENT.dollar, `${FUND_SELECTORS.allowance}${owner}${spender}`),
      one(address, `${CALL_DESK_SELECTORS.depositOf}${idWord(pendingId)}${owner}`),
      lastId > 0 ? one(address, `${CALL_DESK_SELECTORS.depositOf}${idWord(lastId)}${owner}`) : Promise.resolve(0n),
      lastId > 0 ? one(address, `${CALL_DESK_SELECTORS.callsOf}${idWord(lastId)}${owner}`) : Promise.resolve(0n),
    ]);
    const claims = (await Promise.all(history.map(async epoch => {
      const [claimShares, claimDollars] = words(await call(rpc, address, `${CALL_DESK_SELECTORS.claimable}${idWord(epoch.id)}${owner}`, tag), 2);
      return { epoch: epoch.id, shares: claimShares, dollars: claimDollars };
    }))).filter(item => item.shares > 0n || item.dollars > 0n);
    return {
      desk: state,
      account: { gasWei: gas, sharesMicros: shares, dollarsMicros: dollars, shareAllowanceMicros: shareAllowance, dollarAllowanceMicros: dollarAllowance, pendingDeposit, currentDeposit, currentCalls, claims },
    };
  });
}

export type NavRecord = { navMicros: bigint; sharesOutstandingMicros: bigint; holdingsHash: string; effectiveAt: number; block: number };

async function blockTime(rpc: Rpc, block: number): Promise<number> {
  const header = await atBlock(() => rpc("eth_getBlockByNumber", [hexBlock(block), false])) as { timestamp?: unknown } | null;
  return Number(quantity(header?.timestamp));
}

/** `latestNav(bytes32)` for MAG7 (lib/stocks/onchain.ts), asked of the registry's state at a chosen block. */
const LATEST_NAV = `0xe8b7fcde${STOCKS_PRODUCT_KEY.slice(2)}`;

/** The registry's latest MAG7 record as of `block`; null before its first record (or before the registry existed). */
export async function latestRecordAt(rpc: Rpc, registry: string, block: number): Promise<NavRecord | null> {
  const raw = await atBlock(() => rpc("eth_call", [{ to: registry, data: LATEST_NAV }, hexBlock(block)]));
  if (raw === "0x") return null;
  const [navMicros, sharesOutstandingMicros, holdingsHash, effectiveAt] = words(raw, 5);
  if (effectiveAt === 0n) return null;
  return { navMicros, sharesOutstandingMicros, holdingsHash: `0x${holdingsHash.toString(16).padStart(64, "0")}`, effectiveAt: Number(effectiveAt), block };
}

/**
 * The first MAG7 record the registry published at or after `expiry`: the record a desk must settle
 * on. null when none is published up to the latest block.
 *
 * It is found from the registry's **state**, not its events. Records are published in order of their
 * time, so `latestNav` read at successive blocks never goes back, and the first block at which it is
 * at or after `expiry` holds exactly that record: a bisection of about twenty `eth_call`s between
 * the deployment's block (`floor`, the fund's pinned block by default) and the latest. The public
 * Base Sepolia RPC refuses the other ways (fixtures/base-tokenized-stocks/base-sepolia-rpc-limits.json,
 * 1 Dec 2026): headers under block 52,000,000 are pruned, so a block search must not start at 0, and
 * `eth_getLogs` takes 200 blocks at most, so a week of NavPublished events is hundreds of requests.
 * The contract refuses any other record (RecordNotPublished, RecordNotFirst), whatever is found here.
 */
export async function firstRecordAtOrAfter(rpc: Rpc, registry: string, expiry: number, options: { latest?: number; floor?: number } = {}): Promise<NavRecord | null> {
  const latest = options.latest ?? Number(quantity(await rpc("eth_blockNumber", [])));
  const head = await latestRecordAt(rpc, registry, latest);
  if (!head || head.effectiveAt < expiry) return null;
  const before = async (block: number) => { const record = await latestRecordAt(rpc, registry, block); return !record || record.effectiveAt < expiry; };
  let low = Math.min(latest, Math.max(0, options.floor ?? deployment().blocks.fund ?? 0));
  // Start an hour of blocks (2 s each) before the expiry's own block when the record there is still before expiry.
  const guess = latest - Math.ceil(Math.max(0, await blockTime(rpc, latest) - expiry) / FUND_DEPLOYMENT.blockSeconds) - Math.ceil(3_600 / FUND_DEPLOYMENT.blockSeconds);
  if (guess > low && await before(guess)) low = guess;
  let high = latest;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (await before(middle)) low = middle + 1; else high = middle;
  }
  return low === latest ? head : latestRecordAt(rpc, registry, low);
}

export type SettlementCheck =
  | { state: "match"; record: NavRecord }
  | { state: "mismatch"; record: NavRecord | null }
  | { state: "unavailable"; reason: string };

/** Whether a final epoch (of either desk) settled on the first record at or after its expiry, checked from the registry's state at the block that published it. */
export async function checkSettlement(epoch: Pick<CallEpoch, "status" | "expiry" | "settlementEffectiveAt" | "settlementNavMicros">, options: { rpc?: Rpc } = {}): Promise<SettlementCheck> {
  if (epoch.status !== "settled") return { state: "unavailable", reason: "This epoch has not settled." };
  const rpc = options.rpc ?? fundRpc();
  try {
    const record = await firstRecordAtOrAfter(rpc, requireDeployed("registry"), epoch.expiry);
    const matches = record !== null && record.effectiveAt === epoch.settlementEffectiveAt && record.navMicros === epoch.settlementNavMicros;
    return matches ? { state: "match", record } : { state: "mismatch", record };
  } catch {
    return { state: "unavailable", reason: "The NAV registry's records could not be read from Base Sepolia right now." };
  }
}

export type DeskAction = "deposit" | "withdrawDeposit" | "buyCalls" | "claim" | "claimAndDeposit" | "startEpoch" | "submitSettlement" | "settle" | "voidEpoch";
const ACTION_EVENTS: Record<DeskAction, string> = {
  deposit: CALL_DESK_EVENTS.deposited, withdrawDeposit: CALL_DESK_EVENTS.depositWithdrawn, buyCalls: CALL_DESK_EVENTS.callsBought,
  claim: CALL_DESK_EVENTS.claimed, claimAndDeposit: CALL_DESK_EVENTS.claimed, startEpoch: CALL_DESK_EVENTS.epochStarted,
  submitSettlement: CALL_DESK_EVENTS.settlementSubmitted, settle: CALL_DESK_EVENTS.epochSettled, voidEpoch: CALL_DESK_EVENTS.epochVoided,
};

/** Whether a receipt carries the desk's event for `action`. */
export function deskFilled(receipt: FundReceipt, action: DeskAction): boolean {
  const address = deployment().callDesk?.toLowerCase();
  return receipt.logs.some(log => typeof log.address === "string" && log.address.toLowerCase() === address && log.topics?.[0]?.toLowerCase() === ACTION_EVENTS[action]);
}

/** One point of the payoff at expiry, per MAG7 share, against the settlement NAV. */
export type PayoffPoint = { navMicros: bigint; holdMicros: bigint; depositMicros: bigint; callMicros: bigint };

/**
 * The value at expiry, per share, at each of `count` settlement NAVs from 80% to 120% of the
 * starting NAV: holding MAG7, depositing it in the desk (the shares less what the call pays, plus
 * the premium, if the call on it was sold), and buying one call (its payout less its premium).
 */
export function payoffCurve(startNavMicros: bigint, strikeMicros: bigint, premiumMicros: bigint, count = 41): PayoffPoint[] {
  const points: PayoffPoint[] = [];
  for (let index = 0; index < count; index++) {
    const navMicros = startNavMicros * BigInt(800 + Math.round(index * 400 / (count - 1))) / 1_000n;
    const intrinsic = navMicros > strikeMicros ? navMicros - strikeMicros : 0n;
    points.push({ navMicros, holdMicros: navMicros, depositMicros: navMicros - intrinsic + premiumMicros, callMicros: intrinsic - premiumMicros });
  }
  return points;
}

/** The depositor's premium over one week as a share of the starting NAV, and that over a year. */
export function premiumYield(premiumMicros: bigint, startNavMicros: bigint): { week: number; annualized: number } {
  if (startNavMicros <= 0n) return { week: 0, annualized: 0 };
  const week = Number(premiumMicros * 1_000_000n / startNavMicros) / 1e6;
  return { week, annualized: week * 365 / 7 };
}

/** "30%" from a fraction. */
export const percent = (fraction: number, digits = 0) => `${(fraction * 100).toFixed(digits)}%`;

/** A WAD (1e18) fraction as a number. */
export const fromWad = (value: bigint) => Number(value * 1_000_000n / WAD) / 1e6;
