/**
 * The MAG7 cash-secured put desk on Base Sepolia (contracts/GrabitPutDesk.sol), the other half of the
 * options desk next to the covered call desk (lib/calls/desk.ts): writers deposit demo dollars as
 * collateral for a weekly epoch, the desk sells one-week puts on MAG7, struck below the starting NAV,
 * on as many shares as the collateral secures at the strike, at the Black–Scholes price it computes
 * on chain, and settles them in demo dollars against the first MAG7 NAV record at or after expiry.
 * This module holds the contract's arithmetic (to the micro, with its rounding), its calls, its reads
 * and the browser's check of what it charged. The settlement check is the call desk's
 * (checkSettlement, firstRecordAtOrAfter): both desks settle on the same registry records. Selectors
 * and topics are pinned here and tied to the compiled contract in onchain/test/GrabitPutDesk.test.ts.
 * Demo dollars and MAG7 have no value.
 */
import { deployment, requireDeployed } from "../deployment";
import {
  FUND_DEPLOYMENT, FUND_SELECTORS, addressWord, atBlock, call, fundErrorMessage, fundRpc, hexBlock, quantity, readBlock, revertData, word, words,
  type FundReceipt, type Rpc, type TransactionCall,
} from "../stocks/fund";
import { putPriceMicros } from "../calls/black-scholes";
import { HISTORY_EPOCHS, type NavRecord } from "../calls/desk";

const ONE_SHARE = 1_000_000n;

/** The contract's fixed rules (constants in GrabitPutDesk), the same as the call desk's. */
export const PUT_DESK_RULES = {
  /** Puts expire a week after their epoch starts. */
  epochSeconds: 7 * 86_400,
  /** Sales stop a day before expiry. */
  salesCloseSeconds: 86_400,
  /** The settlement delay: the record (the first at or after expiry, which the registry proves) is on chain for two hours before the epoch settles. The contract's constant is still called CHALLENGE_WINDOW; nothing can be challenged. */
  challengeSeconds: 2 * 3_600,
  /** With no settlement record 14 days after expiry, anyone can void the epoch. */
  voidAfterSeconds: 14 * 86_400,
  /** The fund refuses a NAV over an hour old, and so does the desk when it prices a put. */
  maxNavAgeSeconds: 3_600,
} as const;

export type PutDeskTerms = { strikeBps: number; volatility: number; rate: number };

/**
 * The terms `npm run deploy:sepolia` gives the desk (PUT_DESK_TERMS in onchain/scripts/_stack.ts):
 * a strike 2% below the starting NAV, 30% implied volatility and a 4% rate, a year. They are fixed
 * in the constructor and nobody can change them; once the desk is deployed the app reads them from it.
 */
export const PUT_DESK_TERMS: PutDeskTerms = { strikeBps: 200, volatility: 0.30, rate: 0.04 };

/**
 * How far the browser's double-precision premium may be from the contract's, per share: 2 micros
 * ($0.000002), as for calls. onchain/test/GrabitPutDesk.test.ts measures at most 1 micro (the
 * contract rounds down) over 1,620 inputs.
 */
export const PUT_PREMIUM_TOLERANCE_MICROS = 2n;

const ceilDiv = (a: bigint, b: bigint) => (a === 0n ? 0n : (a - 1n) / b + 1n);

/** The strike for a starting NAV: NAV × (1 − strikeBps), rounded down to the micro, as on chain. */
export const putStrikeFor = (navMicros: bigint, strikeBps: number) => navMicros * BigInt(10_000 - strikeBps) / 10_000n;

/** The MAG7 shares `collateralMicros` dUSD secures at `strikeMicros`: collateral / K, rounded down, as on chain. */
export const capacityFor = (collateralMicros: bigint, strikeMicros: bigint) => (strikeMicros > 0n ? collateralMicros * ONE_SHARE / strikeMicros : 0n);

/** The dUSD that secures puts on `sharesMicros` at `strikeMicros`: shares × K, rounded up (what a writer deposits for that many). */
export const collateralFor = (sharesMicros: bigint, strikeMicros: bigint) => ceilDiv(sharesMicros * strikeMicros, ONE_SHARE);

/** The Black–Scholes put premium per share in micros, rounded down: the browser's recomputation. */
export function putPremiumPerShareMicros(spotMicros: bigint, strikeMicros: bigint, secondsToExpiry: number, terms: Pick<PutDeskTerms, "volatility" | "rate">): bigint {
  if (spotMicros <= 0n || strikeMicros <= 0n) return 0n;
  return BigInt(Math.floor(putPriceMicros(spotMicros, strikeMicros, Math.max(0, secondsToExpiry), terms.volatility, terms.rate)));
}

/** What puts on `sharesMicros` cost at `perShareMicros`, rounded up, as buyPuts charges. */
export const putPremiumCost = (sharesMicros: bigint, perShareMicros: bigint) => ceilDiv(sharesMicros * perShareMicros, ONE_SHARE);

/** What puts on `sharesMicros` pay at settlement, in dUSD: shares × (K − NAV) / 1e6, rounded down. */
export const putPayoutFor = (sharesMicros: bigint, strikeMicros: bigint, navMicros: bigint) =>
  navMicros >= strikeMicros ? 0n : sharesMicros * (strikeMicros - navMicros) / ONE_SHARE;

/** The buyers' reserve settle() sets: the payout on everything sold, never above the collateral. */
export const putReserveFor = (soldShares: bigint, strikeMicros: bigint, navMicros: bigint, collateralMicros: bigint) => {
  const payout = putPayoutFor(soldShares, strikeMicros, navMicros);
  return payout < collateralMicros ? payout : collateralMicros;
};

/** The browser's check of a premium the contract quoted: its own figure and whether the two agree. */
export function checkPutPremium(chargedMicros: bigint, spotMicros: bigint, strikeMicros: bigint, secondsToExpiry: number, terms: PutDeskTerms) {
  const recomputedMicros = putPremiumPerShareMicros(spotMicros, strikeMicros, secondsToExpiry, terms);
  const differenceMicros = chargedMicros > recomputedMicros ? chargedMicros - recomputedMicros : recomputedMicros - chargedMicros;
  return { recomputedMicros, differenceMicros, matches: differenceMicros <= PUT_PREMIUM_TOLERANCE_MICROS };
}

export type PutEpochStatus = "pending" | "live" | "settled" | "voided";
const STATUSES: PutEpochStatus[] = ["pending", "live", "settled", "voided"];

/** GrabitPutDesk.Epoch, decoded. Times are unix seconds (0 when not set). */
export type PutEpoch = {
  id: number;
  status: PutEpochStatus;
  startedAt: number;
  expiry: number;
  startNavEffectiveAt: number;
  startNavMicros: bigint;
  strikeMicros: bigint;
  startPremiumMicros: bigint;
  collateralMicros: bigint;
  capacityShares: bigint;
  soldShares: bigint;
  premiumsMicros: bigint;
  settlementNavMicros: bigint;
  settlementEffectiveAt: number;
  settlementSubmittedAt: number;
  payoutMicros: bigint;
};

/** The 15 words epoch(id) returns, in the struct's order. */
export function decodePutEpoch(id: number, value: unknown): PutEpoch {
  const w = words(value, 15);
  const status = STATUSES[Number(w[0])];
  if (!status) throw new Error("Base Sepolia returned an invalid value.");
  const n = (i: number) => Number(w[i]);
  return {
    id, status, startedAt: n(1), expiry: n(2), startNavEffectiveAt: n(3), startNavMicros: w[4], strikeMicros: w[5], startPremiumMicros: w[6],
    collateralMicros: w[7], capacityShares: w[8], soldShares: w[9], premiumsMicros: w[10], settlementNavMicros: w[11], settlementEffectiveAt: n(12), settlementSubmittedAt: n(13), payoutMicros: w[14],
  };
}

export const PUT_DESK_SELECTORS = {
  pendingEpoch: "0xf552501a",
  lastStartedEpoch: "0x3aa46a8b",
  epoch: "0x5487c577",
  strikeBps: "0xc085b4b6",
  volatilityWad: "0x4164c8e8",
  rateWad: "0xde8d2dab",
  quote: "0xed1bd76c",
  premiumPerShare: "0xb4137484",
  depositOf: "0x3470a719",
  putsOf: "0x901ef479",
  claimable: "0xa0c7f71c",
  deposit: "0xb6b55f25",
  withdrawDeposit: "0x33289a46",
  startEpoch: "0xa2c8b177",
  buyPuts: "0x1b615274",
  submitSettlement: "0x9fcc2895",
  submitLatestSettlement: "0xd80ecf81",
  settle: "0x8df82800",
  voidEpoch: "0xc8537f03",
  claim: "0x379607f5",
  claimAndDeposit: "0x51756ff9",
} as const;

/**
 * The desk's events. Deposited, DepositWithdrawn, SettlementSubmitted, EpochSettled, EpochVoided and
 * Claimed have the call desk's signatures, so the same topics; readers tell the desks apart by address.
 */
export const PUT_DESK_EVENTS = {
  deposited: "0x1599c0fcf897af5babc2bfcf707f5dc050f841b044d97c3251ecec35b9abf80b",
  depositWithdrawn: "0xae1f357660ab777dcfd38c0ab6357834684ec26289ecfa07ec65dbf6c3c64312",
  epochStarted: "0x58e61ef8712e86d2342d238a7ad94c157d94cb04aff0e48b6644d5b54ae6d0dc",
  putsBought: "0x2950bff16696bac60b218e65b7bd2058949249d31f9bc468e44687f3a6ca0078",
  settlementSubmitted: "0xaae8150b974ec3b97d1a451440617869aab523766060cedb2cfd1db74f061f5a",
  epochSettled: "0x0b496de2d9692d2bc3a924934b809c49897ca63cedbc46bd4cf0365fc062078a",
  epochVoided: "0x7542866bbc973db3dae5fab821f65817f8f5afd4001141f14601bccbf28e1033",
  claimed: "0x7ec449c137c4f06e1c26996b02c803b97cbe0745f8530cac6631c2fbc23c4dee",
} as const;

/** The desk's errors, in plain words. The fund's own (a NAV too old, none yet) come through fundErrorMessage. */
export const PUT_DESK_ERRORS: Record<string, string> = {
  "0x646cf558": "You already claimed from this epoch.",
  "0xac235bb4": "That is more puts than the collateral secures this epoch.",
  "0x2b11bdc2": "This epoch already has its settlement record, and its two hours have passed. Settle the epoch.",
  "0x9db52e49": "The settlement record was submitted less than two hours ago. Settle once its two hours have passed.",
  "0xe5d71902": "The collateral deposited does not secure a put on even a millionth of a share at the strike.",
  "0x7ed2aa28": "This epoch has not settled yet.",
  "0xea812c3e": "No epoch is live right now.",
  "0x0e1eddda": "That is more than you deposited for the next epoch.",
  "0x2c5211c6": "Enter an amount greater than zero.",
  "0xee5125fb": "Submit the settlement record first.",
  "0xb8b92567": "The puts have not expired yet.",
  "0x69b95dc9": "No collateral is deposited for the next epoch yet.",
  "0x969bf728": "You have nothing to claim from this epoch.",
  "0xe9a56c20": "That buys too few puts to cost anything. Enter a larger amount.",
  "0x69ecd0c5": "The current epoch has to settle before the next one starts.",
  "0x1c42da14": "That NAV record is from before expiry.",
  "0x7ef1cbc5": "This epoch already has its settlement record, the first one at or after expiry.",
  "0x59ea4052": "The NAV registry has no such record.",
  "0xa46ea88d": "That is not the first NAV record at or after expiry. Submit the first one.",
  "0x0671dd5e": "Sales of this epoch's puts have closed. They close a day before expiry.",
  "0xfd2a22c9": "A settlement record was submitted, so this epoch settles rather than being voided.",
  "0x72bfa79e": "The premium went up before your order was confirmed. Review the order again.",
  "0xbdd34e0d": "An epoch can be voided only 14 days after expiry with no settlement record.",
};

/** A customer-facing reason for a failed desk request, in the desk's words where it has them. */
export function putDeskErrorMessage(error: unknown): string {
  const data = revertData(error);
  return (data && PUT_DESK_ERRORS[data.slice(0, 10).toLowerCase()]) ?? fundErrorMessage(error);
}

const desk = () => requireDeployed("putDesk");
const deskCall = (selector: string, ...values: bigint[]): TransactionCall => ({ to: desk(), data: `${selector}${values.map(word).join("")}` });

/** The transactions a wallet sends to the desk. The approval is for the exact amount, never unlimited. */
export const putDeskCalls = {
  approveDollars: (micros: bigint): TransactionCall => ({ to: FUND_DEPLOYMENT.dollar, data: `${FUND_SELECTORS.approve}${addressWord(desk())}${word(micros)}` }),
  deposit: (dollars: bigint) => deskCall(PUT_DESK_SELECTORS.deposit, dollars),
  withdrawDeposit: (dollars: bigint) => deskCall(PUT_DESK_SELECTORS.withdrawDeposit, dollars),
  startEpoch: () => deskCall(PUT_DESK_SELECTORS.startEpoch),
  buyPuts: (shares: bigint, maxPremiumMicros: bigint) => deskCall(PUT_DESK_SELECTORS.buyPuts, shares, maxPremiumMicros),
  submitLatestSettlement: (epoch: number) => deskCall(PUT_DESK_SELECTORS.submitLatestSettlement, BigInt(epoch)),
  submitSettlement: (epoch: number, record: NavRecord) =>
    ({ to: desk(), data: `${PUT_DESK_SELECTORS.submitSettlement}${word(BigInt(epoch))}${word(record.navMicros)}${word(record.sharesOutstandingMicros)}${record.holdingsHash.slice(2).toLowerCase()}${word(BigInt(record.effectiveAt))}` }),
  settle: (epoch: number) => deskCall(PUT_DESK_SELECTORS.settle, BigInt(epoch)),
  voidEpoch: (epoch: number) => deskCall(PUT_DESK_SELECTORS.voidEpoch, BigInt(epoch)),
  claim: (epoch: number) => deskCall(PUT_DESK_SELECTORS.claim, BigInt(epoch)),
  claimAndDeposit: (epoch: number) => deskCall(PUT_DESK_SELECTORS.claimAndDeposit, BigInt(epoch)),
};

export type PutQuote = { perShareMicros: bigint; navMicros: bigint; navEffectiveAt: number } | { perShareMicros: null; reason: string };

export type PutDeskState = {
  block: number;
  /** The chain's time at that block (unix seconds). */
  time: number;
  terms: PutDeskTerms & { volatilityWad: bigint; rateWad: bigint };
  pendingEpoch: number;
  pendingCollateral: bigint;
  /** The latest epoch that started, live or final; null before the first. */
  current: PutEpoch | null;
  /** The price of one put now, or why it cannot be bought. */
  quote: PutQuote | null;
  /** Settled and voided epochs, newest first (at most HISTORY_EPOCHS). */
  history: PutEpoch[];
};

export type PutDeskAccount = {
  gasWei: bigint;
  dollarsMicros: bigint;
  dollarAllowanceMicros: bigint;
  /** dUSD deposited for the pending epoch (withdrawable) and for the current one (locked until it settles). */
  pendingDeposit: bigint;
  currentDeposit: bigint;
  currentPuts: bigint;
  /** What final epochs owe this wallet: collateral back, and premiums, payouts or refunds. */
  claims: Array<{ epoch: number; collateral: bigint; dollars: bigint }>;
};

const idWord = (id: number) => word(BigInt(id));

/** The desk, and one wallet's place in it when `account` is given, read at one block. */
export async function readPutDesk(account: string | null, options: { rpc?: Rpc; minBlock?: number } = {}): Promise<{ desk: PutDeskState; account: PutDeskAccount | null }> {
  const rpc = options.rpc ?? fundRpc();
  const block = await readBlock(rpc, options.minBlock);
  const tag = hexBlock(block);
  const address = desk();
  const one = (to: string, data: string) => call(rpc, to, data, tag).then(value => words(value, 1)[0]);
  return atBlock(async () => {
    const header = await rpc("eth_getBlockByNumber", [tag, false]) as { timestamp?: unknown } | null;
    const time = Number(quantity(header?.timestamp));
    const [strikeBps, volatilityWad, rateWad, pending, lastStarted] = await Promise.all([
      one(address, PUT_DESK_SELECTORS.strikeBps), one(address, PUT_DESK_SELECTORS.volatilityWad), one(address, PUT_DESK_SELECTORS.rateWad),
      one(address, PUT_DESK_SELECTORS.pendingEpoch), one(address, PUT_DESK_SELECTORS.lastStartedEpoch),
    ]);
    const epochAt = async (id: number) => decodePutEpoch(id, await call(rpc, address, `${PUT_DESK_SELECTORS.epoch}${idWord(id)}`, tag));
    const pendingId = Number(pending);
    const lastId = Number(lastStarted);
    const [pendingEpoch, current] = await Promise.all([epochAt(pendingId), lastId > 0 ? epochAt(lastId) : Promise.resolve(null)]);
    const finalIds = Array.from({ length: Math.min(HISTORY_EPOCHS, lastId) }, (_, index) => lastId - index);
    const history = (await Promise.all(finalIds.map(id => (id === lastId && current ? Promise.resolve(current) : epochAt(id))))).filter(epoch => epoch.status === "settled" || epoch.status === "voided");
    let quote: PutQuote | null = null;
    if (current?.status === "live") {
      // The contract quotes a size it could sell, so with under one share left ask for what is left: the
      // price per share it returns does not depend on the size. Nothing left is said plainly, not as a revert.
      const left = current.capacityShares - current.soldShares;
      if (left <= 0n) quote = { perShareMicros: null, reason: "Sold out: every put the collateral secures this epoch has been bought." };
      else try {
        const [perShare, , nav, effectiveAt] = words(await call(rpc, address, `${PUT_DESK_SELECTORS.quote}${word(left < ONE_SHARE ? left : ONE_SHARE)}`, tag), 4);
        quote = { perShareMicros: perShare, navMicros: nav, navEffectiveAt: Number(effectiveAt) };
      } catch (error) {
        if (!/revert/i.test(error instanceof Error ? error.message : "") && !revertData(error)) throw error;
        quote = { perShareMicros: null, reason: putDeskErrorMessage(error) };
      }
    }
    const state: PutDeskState = {
      block, time,
      terms: { strikeBps: Number(strikeBps), volatility: Number(volatilityWad) / 1e18, rate: Number(rateWad) / 1e18, volatilityWad, rateWad },
      pendingEpoch: pendingId, pendingCollateral: pendingEpoch.collateralMicros, current, quote, history,
    };
    if (!account) return { desk: state, account: null };
    const owner = addressWord(account);
    const spender = addressWord(address);
    const [gas, dollars, dollarAllowance, pendingDeposit, currentDeposit, currentPuts] = await Promise.all([
      rpc("eth_getBalance", [account, tag]).then(quantity),
      one(FUND_DEPLOYMENT.dollar, `${FUND_SELECTORS.balanceOf}${owner}`),
      one(FUND_DEPLOYMENT.dollar, `${FUND_SELECTORS.allowance}${owner}${spender}`),
      one(address, `${PUT_DESK_SELECTORS.depositOf}${idWord(pendingId)}${owner}`),
      lastId > 0 ? one(address, `${PUT_DESK_SELECTORS.depositOf}${idWord(lastId)}${owner}`) : Promise.resolve(0n),
      lastId > 0 ? one(address, `${PUT_DESK_SELECTORS.putsOf}${idWord(lastId)}${owner}`) : Promise.resolve(0n),
    ]);
    const claims = (await Promise.all(history.map(async epoch => {
      const [collateral, claimDollars] = words(await call(rpc, address, `${PUT_DESK_SELECTORS.claimable}${idWord(epoch.id)}${owner}`, tag), 2);
      return { epoch: epoch.id, collateral, dollars: claimDollars };
    }))).filter(item => item.collateral > 0n || item.dollars > 0n);
    return {
      desk: state,
      account: { gasWei: gas, dollarsMicros: dollars, dollarAllowanceMicros: dollarAllowance, pendingDeposit, currentDeposit, currentPuts, claims },
    };
  });
}

export type PutDeskAction = "deposit" | "withdrawDeposit" | "buyPuts" | "claim" | "claimAndDeposit" | "startEpoch" | "submitSettlement" | "settle" | "voidEpoch";
const ACTION_EVENTS: Record<PutDeskAction, string> = {
  deposit: PUT_DESK_EVENTS.deposited, withdrawDeposit: PUT_DESK_EVENTS.depositWithdrawn, buyPuts: PUT_DESK_EVENTS.putsBought,
  claim: PUT_DESK_EVENTS.claimed, claimAndDeposit: PUT_DESK_EVENTS.claimed, startEpoch: PUT_DESK_EVENTS.epochStarted,
  submitSettlement: PUT_DESK_EVENTS.settlementSubmitted, settle: PUT_DESK_EVENTS.epochSettled, voidEpoch: PUT_DESK_EVENTS.epochVoided,
};

/** Whether a receipt carries the put desk's event for `action` (from the put desk's address, not the call desk's). */
export function putDeskFilled(receipt: FundReceipt, action: PutDeskAction): boolean {
  const address = deployment().putDesk?.toLowerCase();
  return receipt.logs.some(log => typeof log.address === "string" && log.address.toLowerCase() === address && log.topics?.[0]?.toLowerCase() === ACTION_EVENTS[action]);
}

/** One point of the payoff at expiry, per MAG7 share, against the settlement NAV. */
export type PutPayoffPoint = { navMicros: bigint; holdMicros: bigint; writeMicros: bigint; putMicros: bigint };

/**
 * The profit or loss at expiry, per share, at each of `count` settlement NAVs from 80% to 120% of the
 * starting NAV: holding MAG7 (against the starting NAV), writing one put (the premium less what the
 * put pays, on collateral of one strike), and buying one put (its payout less its premium).
 */
export function putPayoffCurve(startNavMicros: bigint, strikeMicros: bigint, premiumMicros: bigint, count = 41): PutPayoffPoint[] {
  const points: PutPayoffPoint[] = [];
  for (let index = 0; index < count; index++) {
    const navMicros = startNavMicros * BigInt(800 + Math.round(index * 400 / (count - 1))) / 1_000n;
    const intrinsic = navMicros < strikeMicros ? strikeMicros - navMicros : 0n;
    points.push({ navMicros, holdMicros: navMicros - startNavMicros, writeMicros: premiumMicros - intrinsic, putMicros: intrinsic - premiumMicros });
  }
  return points;
}

/** A writer's premium over one week as a share of the collateral one put needs (the strike), and that over a year. */
export function putPremiumYield(premiumMicros: bigint, strikeMicros: bigint): { week: number; annualized: number } {
  if (strikeMicros <= 0n) return { week: 0, annualized: 0 };
  const week = Number(premiumMicros * 1_000_000n / strikeMicros) / 1e6;
  return { week, annualized: week * 365 / 7 };
}
