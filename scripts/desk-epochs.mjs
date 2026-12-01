/**
 * The option desks' epochs on Base Sepolia, driven with the app's own call builders
 * (lib/calls/desk.ts, lib/puts/desk.ts) and the end-to-end harness's wallet and `sendCall`
 * (scripts/e2e/journey.ts: dry-run with eth_call, send, wait for the receipt).
 *
 *   npm run desk:status    # both desks, the NAV and the app's recomputation of each premium; sends nothing
 *   npm run desk:start     # deposit MAG7, start both epochs, buy a small call and a small put
 *   npm run desk:settle    # after expiry: submit each epoch's settlement record; two hours later, settle
 *   node … scripts/desk-epochs.mjs record <unix seconds>   # the first NAV record at or after a time; sends nothing
 *
 * Nothing here is privileged: `startEpoch`, `submitSettlement` and `settle` are open to anyone, so
 * any key holding a little Base Sepolia test ETH works. The npm scripts read E2E_PRIVATE_KEY from
 * onchain/.env.e2e when that file exists; a value in the environment wins. `start` and `settle` can
 * be run again: each step is skipped when the chain already shows it done. The wallet acts on chain
 * 84532 only (scripts/e2e/wallet.ts) and the key is never printed.
 *
 * Settings: E2E_PRIVATE_KEY, E2E_RPC (default https://sepolia.base.org), E2E_SITE (the app's origin,
 * for the Builder Code suffix it serves), DESK_REPORT (a JSON file `start` and `settle` write),
 * DESK_CALL_DEPOSIT, DESK_CALL_BUY, DESK_PUT_BUY (MAG7 micros; 500000, 100000, 500000).
 *
 * Exit code: 0 done; 1 a step failed; 2 a step could not run yet (the NAV is over an hour old
 * outside the US session, the epoch has not expired, no record after expiry, the two-hour delay).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { privateKeyToAccount } from "viem/accounts";
import { DEFAULT_SETTLEMENT_CHAIN } from "../lib/chains.ts";
import { deployment, setTestDeployment } from "../lib/deployment.ts";
import { CALL_DESK_EVENTS, CALL_DESK_RULES, CALL_DESK_SELECTORS, callDeskCalls, callDeskErrorMessage, checkPremium, premiumCost, readCallDesk, withPremiumSlippage } from "../lib/calls/desk.ts";
import { PUT_DESK_EVENTS, PUT_DESK_SELECTORS, checkPutPremium, putDeskCalls, putDeskErrorMessage, putPremiumCost, readPutDesk } from "../lib/puts/desk.ts";
import { call, fundCalls, hexBlock, readFundAccount, readNav, sharesFor, withSlippage, word, words } from "../lib/stocks/fund.ts";
import { checkRegion, sendCall } from "./e2e/journey.ts";
import { STOCKS_PRODUCT_KEY } from "../lib/stocks/onchain.ts";
import { E2E_CHAIN_ID, createTestWallet } from "./e2e/wallet.ts";

const env = process.env;
const command = process.argv[2] ?? "status";
const RPC_URL = env.E2E_RPC || DEFAULT_SETTLEMENT_CHAIN.rpcUrl;
const SITE = env.E2E_SITE ? env.E2E_SITE.replace(/\/$/, "") : null;
const SHARE = 1_000_000n;
const amounts = { callDeposit: BigInt(env.DESK_CALL_DEPOSIT ?? 500_000), callBuy: BigInt(env.DESK_CALL_BUY ?? 100_000), putBuy: BigInt(env.DESK_PUT_BUY ?? 500_000) };

class NotYet extends Error {}
const fail = message => { console.error(message); process.exit(64); };
const usd = micros => `$${(Number(micros) / 1e6).toFixed(6)}`;
const mag7 = micros => `${(Number(micros) / 1e6).toFixed(6)} MAG7`;
const iso = seconds => (seconds ? new Date(seconds * 1000).toISOString() : null);
const json = value => JSON.stringify(value, (_, item) => (typeof item === "bigint" ? item.toString() : item), 2);

if (!["status", "start", "settle", "record"].includes(command)) fail("Usage: desk-epochs.mjs status | start | settle | record <unix seconds>");

let id = 0;
/** JSON-RPC to the chain. An error keeps its `data` (the revert) and loses any URL. */
async function rpc(method, params) {
  const response = await fetch(RPC_URL, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }), signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`The RPC answered HTTP ${response.status}.`);
  const body = await response.json();
  if (body.error) throw Object.assign(new Error(String(body.error.message ?? "The RPC rejected the request.").replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, "[url]")), { data: body.error.data, code: body.error.code });
  return body.result;
}

// The pins are the checkout's own. A local proof points the app's modules at a local stack instead, as scripts/e2e-sepolia.mjs does.
if (env.E2E_PINS) {
  if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(RPC_URL)) fail("E2E_PINS is for a local chain only; against Base Sepolia this script uses the pins compiled into this checkout.");
  setTestDeployment(JSON.parse(readFileSync(env.E2E_PINS, "utf8")));
}

const chainId = Number(BigInt(await rpc("eth_chainId", [])));
if (chainId !== E2E_CHAIN_ID) fail(`The RPC reports chain ${chainId}. This script runs on Base Sepolia (${E2E_CHAIN_ID}) only and has sent nothing.`);
const pins = deployment();
if (!pins.callDesk || !pins.putDesk || !pins.fund || !pins.registry) fail("The app pins no option desks in this checkout.");

const hasKey = /^0x[0-9a-fA-F]{64}$/.test(env.E2E_PRIVATE_KEY ?? "");
if ((command === "start" || command === "settle") && !hasKey) fail("Set E2E_PRIVATE_KEY to a key holding Base Sepolia test ETH (0x and 64 hex digits). Nothing here needs a privileged key.");
const wallet = hasKey ? createTestWallet({ signer: privateKeyToAccount(env.E2E_PRIVATE_KEY), rpc }) : null;

let suffix = null;
if (SITE && command !== "status") {
  try { suffix = (await checkRegion(SITE)).builderDataSuffix; } catch (error) { console.log(`note: ${error.message} No Builder Code suffix is appended.`); }
}
const context = { rpc, wallet, suffix, hashes: [], receiptTimeoutMs: Number(env.E2E_TIMEOUT_MS ?? 180_000) };
const transactions = [];
/** One of the app's calls from the wallet (dry-run first), recorded for the report. */
async function send(label, request) {
  const receipt = await sendCall(context, label, request);
  transactions.push({ label, hash: receipt.hash, block: receipt.block });
  console.log(`  sent   ${label}: ${receipt.hash} (block ${receipt.block})`);
  return receipt;
}
const blockTime = async block => Number(BigInt((await rpc("eth_getBlockByNumber", [hexBlock(block), false])).timestamp));

/** The fund's NAV as it accepts it now (under an hour old on chain time), or NotYet. */
async function freshNav() {
  const account = await readFundAccount(wallet.address, { rpc });
  if (account.nav.navMicros === null) throw new NotYet(`the fund has no NAV it accepts now: ${account.nav.reason} (records are taken only in the US session)`);
  return account.nav.navMicros;
}

const epochView = epoch => epoch && {
  id: epoch.id, status: epoch.status, startedAt: iso(epoch.startedAt), expiry: iso(epoch.expiry), expiryUnix: epoch.expiry,
  startNavMicros: epoch.startNavMicros, startNavEffectiveAt: iso(epoch.startNavEffectiveAt), strikeMicros: epoch.strikeMicros, startPremiumMicros: epoch.startPremiumMicros,
  ...("depositedShares" in epoch ? { depositedShares: epoch.depositedShares } : { collateralMicros: epoch.collateralMicros, capacityShares: epoch.capacityShares }),
  soldShares: epoch.soldShares, premiumsMicros: epoch.premiumsMicros,
  settlementNavMicros: epoch.settlementNavMicros, settlementEffectiveAt: iso(epoch.settlementEffectiveAt), settlementSubmittedAt: iso(epoch.settlementSubmittedAt),
};

/** Both desks and the NAV at the latest block, with the app's recomputation of each live quote. */
async function status() {
  const who = wallet?.address ?? null;
  const [calls, puts] = await Promise.all([readCallDesk(who, { rpc }), readPutDesk(who, { rpc })]);
  const nav = await readNav(rpc, hexBlock(calls.desk.block));
  const navView = nav.navMicros === null ? { usable: false, reason: nav.reason } : { usable: true, navMicros: nav.navMicros, effectiveAt: nav.effectiveAt, ageSeconds: calls.desk.time - Date.parse(nav.effectiveAt) / 1000, usableUntil: iso(Date.parse(nav.effectiveAt) / 1000 + CALL_DESK_RULES.maxNavAgeSeconds) };
  /** The live epoch's price per share at this block: the contract's figure and the app's, and what the page's one-share quote says. */
  const quoteCheck = async (desk, deskAddress, selector, check) => {
    if (!desk.current || desk.current.status !== "live") return null;
    const pageQuote = !desk.quote ? null : desk.quote.perShareMicros === null ? { reason: desk.quote.reason } : { perShareMicros: desk.quote.perShareMicros };
    if (nav.navMicros === null) return { reason: nav.reason, oneShareQuote: pageQuote };
    const seconds = desk.current.expiry - desk.time;
    if (seconds <= 0) return { expired: true, oneShareQuote: pageQuote };
    const perShare = await contractPerShare(deskAddress, selector, nav.navMicros, desk.current.strikeMicros, seconds, desk.block);
    const result = check(perShare, nav.navMicros, desk.current.strikeMicros, seconds, desk.terms);
    return { block: desk.block, time: iso(desk.time), navMicros: nav.navMicros, navEffectiveAt: nav.effectiveAt, secondsToExpiry: seconds, contractPerShareMicros: perShare, appPerShareMicros: result.recomputedMicros, differenceMicros: result.differenceMicros, withinTolerance: result.matches, oneShareQuote: pageQuote };
  };
  /** The premium the epoch started at (stored by startEpoch), against the app's figure for a full week at the starting NAV. */
  const startCheck = (desk, check) => {
    if (!desk.current) return null;
    const result = check(desk.current.startPremiumMicros, desk.current.startNavMicros, desk.current.strikeMicros, desk.current.expiry - desk.current.startedAt, desk.terms);
    return { contractPerShareMicros: desk.current.startPremiumMicros, appPerShareMicros: result.recomputedMicros, differenceMicros: result.differenceMicros, withinTolerance: result.matches };
  };
  const [callQuote, putQuote] = await Promise.all([quoteCheck(calls.desk, pins.callDesk, CALL_DESK_SELECTORS.premiumPerShare, checkPremium), quoteCheck(puts.desk, pins.putDesk, PUT_DESK_SELECTORS.premiumPerShare, checkPutPremium)]);
  return {
    calls, puts,
    view: {
      block: calls.desk.block, chainTime: iso(calls.desk.time), fundNav: navView,
      callDesk: { address: pins.callDesk, terms: { strikeBps: calls.desk.terms.strikeBps, volatility: calls.desk.terms.volatility, rate: calls.desk.terms.rate }, pendingEpoch: calls.desk.pendingEpoch, pendingDeposited: calls.desk.pendingDeposited, current: epochView(calls.desk.current), startPremium: startCheck(calls.desk, checkPremium), quote: callQuote },
      putDesk: { address: pins.putDesk, terms: { strikeBps: puts.desk.terms.strikeBps, volatility: puts.desk.terms.volatility, rate: puts.desk.terms.rate }, pendingEpoch: puts.desk.pendingEpoch, pendingCollateral: puts.desk.pendingCollateral, current: epochView(puts.desk.current), startPremium: startCheck(puts.desk, checkPutPremium), quote: putQuote },
      wallet: who && {
        address: who, gasEth: Number(calls.account.gasWei) / 1e18, sharesMicros: calls.account.sharesMicros, dollarsMicros: calls.account.dollarsMicros,
        callDesk: { pendingDeposit: calls.account.pendingDeposit, currentDeposit: calls.account.currentDeposit, currentCalls: calls.account.currentCalls },
        putDesk: { pendingDeposit: puts.account.pendingDeposit, currentDeposit: puts.account.currentDeposit, currentPuts: puts.account.currentPuts },
      },
    },
  };
}

const isFinal = epoch => !epoch || epoch.status === "settled" || epoch.status === "voided";

/** The contract's own Black-Scholes figure per share (its `premiumPerShare` view) at a block. */
const contractPerShare = async (deskAddress, selector, navMicros, strikeMicros, seconds, block) =>
  words(await call(rpc, deskAddress, `${selector}${word(navMicros)}${word(strikeMicros)}${word(BigInt(seconds))}`, hexBlock(block)), 1)[0];

/** What `size` options cost now: the desk's `quote(size)`, or NotYet with the desk's reason. */
async function quoteFor(deskAddress, selector, size, message) {
  try {
    const [perShareMicros, premiumMicros, navMicros, navEffectiveAt] = words(await rpc("eth_call", [{ to: deskAddress, data: `${selector}${word(size)}` }, "latest"]), 4);
    return { perShareMicros, premiumMicros, navMicros, navEffectiveAt: Number(navEffectiveAt) };
  } catch (error) { throw new NotYet(`the desk gives no quote for ${mag7(size)}: ${message(error)}`); }
}

/**
 * What a buy charged, from its own event (shares, premium, the NAV it was priced from), against the
 * contract's per-share figure at the buy's block and the app's recomputation of it.
 */
async function premiumCheck(receipt, deskAddress, eventTopic, selector, epoch, terms, cost, check) {
  const event = receipt.logs.find(log => log.address.toLowerCase() === deskAddress.toLowerCase() && log.topics[0]?.toLowerCase() === eventTopic);
  if (!event) throw new Error(`the receipt ${receipt.hash} has no buy event of the desk`);
  const [size, paid, nav, effectiveAt] = words(event.data, 4);
  const time = await blockTime(receipt.block);
  const perShare = await contractPerShare(deskAddress, selector, nav, epoch.strikeMicros, epoch.expiry - time, receipt.block);
  const result = check(perShare, nav, epoch.strikeMicros, epoch.expiry - time, terms);
  return {
    hash: receipt.hash, block: receipt.block, time: iso(time), sizeShares: size, navMicros: nav, navEffectiveAt: iso(Number(effectiveAt)), secondsToExpiry: epoch.expiry - time,
    contractPerShareMicros: perShare, appPerShareMicros: result.recomputedMicros, differenceMicros: result.differenceMicros, withinTolerance: result.matches,
    paidMicros: paid, appCostMicros: cost(size, result.recomputedMicros), paidMatchesContract: paid === cost(size, perShare),
  };
}

async function start() {
  const report = { buys: {} };
  let { calls, puts } = await status();
  // The call desk: MAG7 for the pending epoch, the epoch, a small call.
  if (isFinal(calls.desk.current)) {
    const nav = await freshNav();
    const missing = amounts.callDeposit - calls.account.pendingDeposit;
    if (missing > 0n) {
      if (calls.account.sharesMicros < missing) {
        // Not enough free MAG7: buy the rest at the fund (its minimum order is $10), with the app's slippage.
        const need = (missing - calls.account.sharesMicros) * nav / SHARE * 102n / 100n + 1_000_000n;
        const dollars = need < 10_000_000n ? 10_000_000n : need;
        await send("approve demo dollars to the fund", fundCalls.approve(dollars));
        await send("invest at the fund", fundCalls.invest(dollars, withSlippage(sharesFor(dollars, nav))));
      }
      await send("approve MAG7 to the call desk", callDeskCalls.approveShares(missing));
      await send("deposit MAG7 for the pending call epoch", callDeskCalls.deposit(missing));
    }
    await send("start the call epoch", callDeskCalls.startEpoch());
    ({ calls, puts } = await status());
  } else console.log(`  skip   call epoch ${calls.desk.current.id} is ${calls.desk.current.status}`);
  if (calls.desk.current?.status === "live" && calls.account.currentCalls === 0n && amounts.callBuy > 0n) {
    const left = calls.desk.current.depositedShares - calls.desk.current.soldShares;
    const size = amounts.callBuy < left ? amounts.callBuy : left;
    const quote = await quoteFor(pins.callDesk, CALL_DESK_SELECTORS.quote, size, callDeskErrorMessage);
    const maxCost = withPremiumSlippage(quote.premiumMicros);
    await send("approve the premium to the call desk", callDeskCalls.approveDollars(maxCost));
    const receipt = await send("buy calls", callDeskCalls.buyCalls(size, maxCost));
    report.buys.calls = { quotedMicros: quote.premiumMicros, maxPremiumMicros: maxCost, ...await premiumCheck(receipt, pins.callDesk, CALL_DESK_EVENTS.callsBought, CALL_DESK_SELECTORS.premiumPerShare, calls.desk.current, calls.desk.terms, premiumCost, checkPremium) };
  }
  // The put desk: the collateral is already deposited; the epoch, a small put.
  ({ calls, puts } = await status());
  if (isFinal(puts.desk.current)) {
    if (puts.desk.pendingCollateral === 0n) throw new NotYet("the put desk has no collateral deposited for the pending epoch");
    await freshNav();
    await send("start the put epoch", putDeskCalls.startEpoch());
    ({ calls, puts } = await status());
  } else console.log(`  skip   put epoch ${puts.desk.current.id} is ${puts.desk.current.status}`);
  if (puts.desk.current?.status === "live" && puts.account.currentPuts === 0n && amounts.putBuy > 0n) {
    const left = puts.desk.current.capacityShares - puts.desk.current.soldShares;
    const size = amounts.putBuy < left ? amounts.putBuy : left;
    const quote = await quoteFor(pins.putDesk, PUT_DESK_SELECTORS.quote, size, putDeskErrorMessage);
    const maxCost = withPremiumSlippage(quote.premiumMicros);
    await send("approve the premium to the put desk", putDeskCalls.approveDollars(maxCost));
    const receipt = await send("buy puts", putDeskCalls.buyPuts(size, maxCost));
    report.buys.puts = { quotedMicros: quote.premiumMicros, maxPremiumMicros: maxCost, ...await premiumCheck(receipt, pins.putDesk, PUT_DESK_EVENTS.putsBought, PUT_DESK_SELECTORS.premiumPerShare, puts.desk.current, puts.desk.terms, putPremiumCost, checkPutPremium) };
  }
  return report;
}

/** `latestNav(bytes32)` for MAG7, the registry read of lib/stocks/onchain.ts, here at a chosen block. */
const LATEST_NAV = `0xe8b7fcde${STOCKS_PRODUCT_KEY.slice(2)}`;
async function latestRecordAt(block) {
  const [navMicros, sharesOutstandingMicros, holdingsHash, effectiveAt] = words(await call(rpc, pins.registry, LATEST_NAV, hexBlock(block)), 5);
  return { navMicros, sharesOutstandingMicros, holdingsHash: `0x${holdingsHash.toString(16).padStart(64, "0")}`, effectiveAt: Number(effectiveAt), block };
}

/**
 * The first MAG7 record at or after `expiry`, the only one a desk settles on, or null when none is
 * published yet. The app's `firstRecordAtOrAfter` (lib/calls/desk.ts) bisects block times from block
 * 0 and then reads NavPublished logs 2,000 blocks at a time; the public Base Sepolia RPC refuses both
 * (headers under block 52,000,000 are pruned; eth_getLogs takes 200 blocks at most). So this reads
 * the registry's state instead: records are published in order of their time, so the first block at
 * which `latestNav` is at or after `expiry` holds exactly that record. About twenty eth_calls. The
 * contract refuses any other record (RecordNotPublished, RecordNotFirst), whatever is found here.
 */
async function recordAtOrAfter(expiry, floor) {
  const latest = Number(BigInt(await rpc("eth_blockNumber", [])));
  if ((await latestRecordAt(latest)).effectiveAt < expiry) return null;
  // Start an hour of blocks (2 s each) before the expiry's own block when the record there is still before expiry.
  const guess = latest - Math.ceil(Math.max(0, await blockTime(latest) - expiry) / 2) - 1_800;
  let low = guess > floor && (await latestRecordAt(guess)).effectiveAt < expiry ? guess : floor;
  let high = latest;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if ((await latestRecordAt(middle)).effectiveAt >= expiry) high = middle; else low = middle + 1;
  }
  return latestRecordAt(low);
}

/** After expiry: the first record at or after it (anyone may submit it), and two hours later `settle()`. */
async function settle() {
  const report = { settlements: {} };
  let blocked = null;
  for (const [name, read, calls, deployedAt] of [["calls", readCallDesk, callDeskCalls, pins.blocks.callDesk], ["puts", readPutDesk, putDeskCalls, pins.blocks.putDesk]]) {
    try {
      let { desk } = await read(wallet.address, { rpc });
      let epoch = desk.current;
      if (!epoch) throw new NotYet("no epoch has started");
      if (epoch.status !== "live") { console.log(`  skip   ${name} epoch ${epoch.id} is ${epoch.status}`); report.settlements[name] = epochView(epoch); continue; }
      if (desk.time < epoch.expiry) throw new NotYet(`epoch ${epoch.id} expires at ${iso(epoch.expiry)}; the chain's time is ${iso(desk.time)}`);
      if (epoch.settlementSubmittedAt === 0) {
        const record = await recordAtOrAfter(epoch.expiry, deployedAt ?? 0);
        if (!record) throw new NotYet(`the registry has no MAG7 record at or after ${iso(epoch.expiry)} yet (records are taken in the US session)`);
        await send(`submit the ${name} epoch ${epoch.id} settlement record (NAV ${usd(record.navMicros)} at ${iso(record.effectiveAt)})`, calls.submitSettlement(epoch.id, record));
        ({ desk } = await read(wallet.address, { rpc }));
        epoch = desk.current;
      }
      const settleAt = epoch.settlementSubmittedAt + CALL_DESK_RULES.challengeSeconds;
      if (desk.time < settleAt) throw new NotYet(`epoch ${epoch.id}'s record was submitted at ${iso(epoch.settlementSubmittedAt)}; settle() opens at ${iso(settleAt)}: run this again then`);
      await send(`settle the ${name} epoch ${epoch.id}`, calls.settle(epoch.id));
      ({ desk } = await read(wallet.address, { rpc }));
      report.settlements[name] = epochView(desk.current);
    } catch (error) {
      if (!(error instanceof NotYet)) throw error;
      console.log(`  wait   ${name}: ${error.message}`);
      blocked = error;
    }
  }
  if (blocked) report.waiting = true;
  return report;
}

if (command === "record") {
  // Read-only: the record a desk would settle on for an expiry at this time (the lookup `settle` uses).
  const time = Number(process.argv[3]);
  if (!Number.isInteger(time) || time <= 0) fail("Usage: desk-epochs.mjs record <unix seconds>");
  const record = await recordAtOrAfter(time, Math.min(pins.blocks.callDesk ?? 0, pins.blocks.putDesk ?? 0));
  console.log(json(record ? { ...record, effectiveAtIso: iso(record.effectiveAt), atOrAfter: iso(time) } : { record: null, atOrAfter: iso(time) }));
  process.exit(0);
}

console.log(`Grabit option desks on Base Sepolia (${E2E_CHAIN_ID}): ${command}${wallet ? `, wallet ${wallet.address}` : ""}`);
let exitCode = 0;
let outcome = {};
try {
  if (command === "start") outcome = await start();
  if (command === "settle") { outcome = await settle(); if (outcome.waiting) exitCode = 2; }
} catch (error) {
  exitCode = error instanceof NotYet ? 2 : 1;
  outcome = { stoppedAt: (error instanceof Error ? error.message : String(error)).split("\n")[0].slice(0, 400) };
  console.log(`  ${exitCode === 2 ? "STOP  " : "FAIL  "} ${outcome.stoppedAt}`);
}
const { view } = await status();
const result = { ranAt: new Date().toISOString(), command, chainId, site: SITE, builderCodeSuffix: Boolean(suffix), exitCode, transactions, ...outcome, state: view };
console.log(json(command === "status" ? view : result));
if (env.DESK_REPORT && command !== "status") { writeFileSync(env.DESK_REPORT, `${json(result)}\n`); console.log(`report: ${env.DESK_REPORT}`); }
process.exit(exitCode);
