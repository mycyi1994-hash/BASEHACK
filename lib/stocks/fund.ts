/**
 * Wallet investing in MAG7 on Base Sepolia. GrabitBasketFund issues MAG7 when a wallet
 * invests demo dollars at the NAV recorded in the registry, and redeems at that NAV;
 * GrabitDemoDollar (dUSD) has no value. Addresses come from lib/deployment.ts and are never
 * accepted from an API response; each one throws NotDeployedError ("Not deployed on Base
 * Sepolia yet") while it is not deployed, so check isFundDeployed() first.
 * Selectors are precomputed because the app bundle carries no keccak; tests/fund.test.mjs
 * pins them against the compiled contracts.
 */
import { DEFAULT_SETTLEMENT_CHAIN } from "../chains";
import { rpcFetch } from "../rpc/transport";
import { requireDeployed } from "../deployment";

export const FUND_DEPLOYMENT = {
  ...DEFAULT_SETTLEMENT_CHAIN,
  get fund() { return requireDeployed("fund"); },
  get dollar() { return requireDeployed("dollar"); },
  // GrabitNavFeed: the same registry record in the Chainlink AggregatorV3Interface, for other contracts.
  get feed() { return requireDeployed("feed"); },
  // GrabitMag7Pool (the MAG7/dUSD market) and GrabitNavArbitrage, which closes its gap to the NAV.
  get pool() { return requireDeployed("pool"); },
  get arbitrage() { return requireDeployed("arbitrage"); },
  // GrabitLendingMarket: dUSD loans against MAG7 valued at the fund's NAV.
  get lending() { return requireDeployed("lending"); },
  // The arbitrage keeper's wallet (relayer/src/keeper.ts): no role on any contract, test ETH and demo dollars only.
  get keeper() { return requireDeployed("keeper"); },
  faucetUrl: "https://docs.base.org/base-chain/tools/network-faucets",
};

export const FUND_MIN_INVESTMENT_MICROS = 10_000_000n;
export const FUND_CLAIM_MICROS = 10_000_000_000n;
/** Price tolerance for the minimum-output limit: 1%, well above a five-minute NAV move. */
export const FUND_SLIPPAGE_BPS = 100n;

export const FUND_SELECTORS = {
  claim: "0x4e71d92d",
  approve: "0x095ea7b3",
  balanceOf: "0x70a08231",
  allowance: "0xdd62ed3e",
  nextClaimAt: "0x11a163e9",
  invest: "0xd87aa643",
  redeem: "0x7cbc2373",
  totalSupply: "0x18160ddd",
  investorCount: "0xd7e64c00",
  currentNav: "0xc5c25216",
} as const;

export const POOL_SELECTORS = {
  getReserves: "0x0902f1ac",
  buy: "0x40993b26",
  sell: "0xd3c9727c",
} as const;

/** GrabitMag7Pool's fee to liquidity providers, in basis points. */
export const POOL_FEE_BPS = 30n;
/** Pool orders expire this long after the wallet signs them. */
export const POOL_ORDER_SECONDS = 600;

export const FUND_EVENTS = {
  invested: "0x67bdca1ea1476f51b861369ec435902e65ace4e0b24955f5c21a7293fd053bf0",
  redeemed: "0x8b21d3b09c941202aae6703f703103df5365b7988b1c3e28674cf965bd8205f1",
} as const;

export const POOL_EVENTS = {
  bought: "0xa9a40dec7a304e5915d11358b968c1e8d365992abf20f82285d1df1b30c8e24c",
  sold: "0xbac9694ac0daa55169abd117086fe32c89401d9a3b15dd1d34e55e0aa4e47a9d",
} as const;

/** Custom errors of the fund, the demo dollar and the pool, by selector, in the words a customer needs. */
export const FUND_ERRORS: Record<string, string> = {
  "0x854f3dd0": "You already received demo dollars in the last 24 hours.",
  "0x860b82a9": "The minimum order is $10.",
  "0x27053676": "No NAV has been recorded yet. Try again in a few minutes.",
  "0x220d4d06": "The latest NAV record is over an hour old. Orders at the NAV reopen with the next record.",
  "0x8199f5f3": "The price changed before your order was confirmed. Review the order again.",
  "0xf4d678b8": "Your balance is too low for this order.",
  "0x13be252b": "Approve the tokens before placing this order.",
  "0xab35696f": "Orders are paused right now.",
  "0x2c5211c6": "Enter an amount greater than zero.",
  "0x203d82d8": "The order expired before it was confirmed. Review it again.",
  "0xbb55fd27": "The pool has no liquidity right now.",
};

export type TransactionCall = { to: string; data: string };
export const word = (value: bigint) => {
  if (value < 0n || value >= 1n << 256n) throw new Error("Amount out of range.");
  return value.toString(16).padStart(64, "0");
};
export const addressWord = (address: string) => {
  if (!/^0x[0-9a-f]{40}$/i.test(address)) throw new Error("Invalid address.");
  return address.slice(2).toLowerCase().padStart(64, "0");
};

export const fundCalls = {
  claim: (): TransactionCall => ({ to: FUND_DEPLOYMENT.dollar, data: FUND_SELECTORS.claim }),
  approve: (dollarsMicros: bigint): TransactionCall => ({ to: FUND_DEPLOYMENT.dollar, data: `${FUND_SELECTORS.approve}${addressWord(FUND_DEPLOYMENT.fund)}${word(dollarsMicros)}` }),
  invest: (dollarsMicros: bigint, minSharesMicros: bigint): TransactionCall => ({ to: FUND_DEPLOYMENT.fund, data: `${FUND_SELECTORS.invest}${word(dollarsMicros)}${word(minSharesMicros)}` }),
  redeem: (sharesMicros: bigint, minDollarsMicros: bigint): TransactionCall => ({ to: FUND_DEPLOYMENT.fund, data: `${FUND_SELECTORS.redeem}${word(sharesMicros)}${word(minDollarsMicros)}` }),
};

/** Orders on the MAG7/dUSD pool. The pool pulls demo dollars (buying) or MAG7 (selling) approved to it. */
export const poolCalls = {
  approveDollars: (dollarsMicros: bigint): TransactionCall => ({ to: FUND_DEPLOYMENT.dollar, data: `${FUND_SELECTORS.approve}${addressWord(FUND_DEPLOYMENT.pool)}${word(dollarsMicros)}` }),
  approveShares: (sharesMicros: bigint): TransactionCall => ({ to: FUND_DEPLOYMENT.fund, data: `${FUND_SELECTORS.approve}${addressWord(FUND_DEPLOYMENT.pool)}${word(sharesMicros)}` }),
  buy: (dollarsMicros: bigint, minSharesMicros: bigint, deadline: number): TransactionCall => ({ to: FUND_DEPLOYMENT.pool, data: `${POOL_SELECTORS.buy}${word(dollarsMicros)}${word(minSharesMicros)}${word(BigInt(deadline))}` }),
  sell: (sharesMicros: bigint, minDollarsMicros: bigint, deadline: number): TransactionCall => ({ to: FUND_DEPLOYMENT.pool, data: `${POOL_SELECTORS.sell}${word(sharesMicros)}${word(minDollarsMicros)}${word(BigInt(deadline))}` }),
};

/** The contract's own arithmetic: shares = dollars × 10^6 / NAV, dollars = shares × NAV / 10^6, rounded down. */
export const sharesFor = (dollarsMicros: bigint, navMicros: bigint) => navMicros > 0n ? dollarsMicros * 1_000_000n / navMicros : 0n;
export const dollarsFor = (sharesMicros: bigint, navMicros: bigint) => sharesMicros * navMicros / 1_000_000n;
export const withSlippage = (quote: bigint) => quote * (10_000n - FUND_SLIPPAGE_BPS) / 10_000n;

export type PoolReserves = { sharesMicros: bigint; dollarsMicros: bigint };

/** The pool's own arithmetic (GrabitMag7Pool._amountOut): constant product after the 0.3% fee, rounded down; 0 when it cannot trade. */
export function poolAmountOut(amountIn: bigint, reserveIn: bigint, reserveOut: bigint): bigint {
  if (amountIn <= 0n || reserveIn <= 0n || reserveOut <= 0n) return 0n;
  const inAfterFee = amountIn * (10_000n - POOL_FEE_BPS);
  return inAfterFee * reserveOut / (reserveIn * 10_000n + inAfterFee);
}

export type Venue = "fund" | "pool";
/** What each venue gives for an order now (null where it cannot take it) and the better one. */
export type OrderRoute = { fund: bigint | null; pool: bigint | null; best: Venue | null };

/**
 * Routes an order to the better of the fund, at the NAV recorded on Base Sepolia, and the MAG7/dUSD
 * pool, at its price after the fee and the order's own price impact. Buying, `amount` is demo
 * dollars and the quotes are MAG7; selling, the reverse. The fund takes no buy under $10 and
 * nothing without a usable NAV. A tie goes to the fund.
 */
export function routeOrder(side: "buy" | "sell", amount: bigint, navMicros: bigint | null, pool: PoolReserves): OrderRoute {
  const fundQuote = navMicros === null || navMicros <= 0n || amount <= 0n || (side === "buy" && amount < FUND_MIN_INVESTMENT_MICROS) ? 0n
    : side === "buy" ? sharesFor(amount, navMicros) : dollarsFor(amount, navMicros);
  const poolQuote = side === "buy" ? poolAmountOut(amount, pool.dollarsMicros, pool.sharesMicros) : poolAmountOut(amount, pool.sharesMicros, pool.dollarsMicros);
  const fund = fundQuote > 0n ? fundQuote : null;
  const onPool = poolQuote > 0n ? poolQuote : null;
  const best: Venue | null = fund === null ? (onPool === null ? null : "pool") : onPool !== null && onPool > fund ? "pool" : "fund";
  return { fund, pool: onPool, best };
}

/** Demo-dollar micros per MAG7 for a trade of `dollarsMicros` against `sharesMicros`; 0 without shares. */
export const pricePerShare = (dollarsMicros: bigint, sharesMicros: bigint) => sharesMicros > 0n ? dollarsMicros * 1_000_000n / sharesMicros : 0n;

export type Rpc = (method: string, params: unknown[]) => Promise<unknown>;
type RpcOptions = { fetcher?: typeof fetch; signal?: AbortSignal };

export function fundRpc(options: RpcOptions = {}): Rpc {
  let id = 0;
  return async (method, params) => {
    const requestId = ++id;
    const response = await (options.fetcher ?? rpcFetch)(FUND_DEPLOYMENT.rpcUrl, {
      method: "POST", headers: { "Content-Type": "application/json" },
      signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(12_000)]) : AbortSignal.timeout(12_000),
      body: JSON.stringify({ jsonrpc: "2.0", id: requestId, method, params }),
    });
    if (!response.ok) throw new Error("Base Sepolia is temporarily unavailable.");
    const body = await response.json() as { id?: unknown; result?: unknown; error?: { message?: unknown; data?: unknown } };
    if (body.error) throw Object.assign(new Error(typeof body.error.message === "string" ? body.error.message : "Base Sepolia rejected the request."), { data: body.error.data });
    if (body.id !== requestId || body.result === undefined) throw new Error("Base Sepolia returned an invalid response.");
    return body.result;
  };
}

export const hexBlock = (block: number) => `0x${block.toString(16)}`;
export function quantity(value: unknown): bigint {
  if (typeof value !== "string" || !/^0x[0-9a-f]{1,64}$/i.test(value)) throw new Error("Base Sepolia returned an invalid value.");
  return BigInt(value);
}
export function words(value: unknown, count: number): bigint[] {
  if (typeof value !== "string" || !/^0x[0-9a-f]*$/i.test(value) || value.length < 2 + 64 * count) throw new Error("Base Sepolia returned an invalid value.");
  return Array.from({ length: count }, (_, index) => BigInt(`0x${value.slice(2 + index * 64, 2 + (index + 1) * 64)}`));
}
export const call = (rpc: Rpc, to: string, data: string, block: string) => rpc("eth_call", [{ to, data }, block]);

/**
 * Runs `read` at `block`, retrying while the load-balanced public RPC answers from a node
 * that has not seen that block yet. Reverts are returned at once.
 */
export async function atBlock<T>(read: () => Promise<T>, attempts = 8): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try { return await read(); } catch (error) {
      const name = (error as { name?: unknown })?.name;
      if (attempt >= attempts || isRevert(error) || name === "AbortError" || name === "TimeoutError") throw error;
      await new Promise(resolve => setTimeout(resolve, 1_000));
    }
  }
}

export type FundNav = { navMicros: bigint; effectiveAt: string } | { navMicros: null; reason: string };
export type FundAccount = {
  block: number;
  gasWei: bigint;
  dollarsMicros: bigint;
  /** Demo dollars approved to the fund. */
  allowanceMicros: bigint;
  /** Demo dollars and MAG7 approved to the pool. */
  poolDollarAllowanceMicros: bigint;
  poolShareAllowanceMicros: bigint;
  nextClaimAt: number;
  sharesMicros: bigint;
  nav: FundNav;
  pool: PoolReserves;
};

export async function readNav(rpc: Rpc, block: string): Promise<FundNav> {
  try {
    const [nav, effectiveAt] = words(await call(rpc, FUND_DEPLOYMENT.fund, FUND_SELECTORS.currentNav, block), 2);
    return { navMicros: nav, effectiveAt: new Date(Number(effectiveAt) * 1000).toISOString() };
  } catch (error) {
    if (!isRevert(error)) throw error;
    return { navMicros: null, reason: fundErrorMessage(error) };
  }
}

/**
 * The block to read at: the latest the RPC reports, but never below `minBlock`, the newest block
 * this page has seen (a receipt's), so a lagging node cannot show balances from before it.
 */
export async function readBlock(rpc: Rpc, minBlock = 0): Promise<number> {
  if (quantity(await rpc("eth_chainId", [])) !== BigInt(FUND_DEPLOYMENT.chainId)) throw new Error("The network does not match Base Sepolia.");
  return Math.max(Number(quantity(await rpc("eth_blockNumber", []))), minBlock);
}

/** Everything the order panel needs for one wallet, read at one block. */
export async function readFundAccount(account: string, options: { rpc?: Rpc; minBlock?: number } = {}): Promise<FundAccount> {
  const rpc = options.rpc ?? fundRpc();
  const owner = addressWord(account);
  const block = await readBlock(rpc, options.minBlock);
  const tag = hexBlock(block);
  return atBlock(async () => {
    const pool = addressWord(FUND_DEPLOYMENT.pool);
    const [gas, dollars, allowance, poolDollarAllowance, poolShareAllowance, nextClaim, shares, nav, [poolShares, poolDollars]] = await Promise.all([
      rpc("eth_getBalance", [account, tag]).then(quantity),
      call(rpc, FUND_DEPLOYMENT.dollar, `${FUND_SELECTORS.balanceOf}${owner}`, tag).then(value => words(value, 1)[0]),
      call(rpc, FUND_DEPLOYMENT.dollar, `${FUND_SELECTORS.allowance}${owner}${addressWord(FUND_DEPLOYMENT.fund)}`, tag).then(value => words(value, 1)[0]),
      call(rpc, FUND_DEPLOYMENT.dollar, `${FUND_SELECTORS.allowance}${owner}${pool}`, tag).then(value => words(value, 1)[0]),
      call(rpc, FUND_DEPLOYMENT.fund, `${FUND_SELECTORS.allowance}${owner}${pool}`, tag).then(value => words(value, 1)[0]),
      call(rpc, FUND_DEPLOYMENT.dollar, `${FUND_SELECTORS.nextClaimAt}${owner}`, tag).then(value => words(value, 1)[0]),
      call(rpc, FUND_DEPLOYMENT.fund, `${FUND_SELECTORS.balanceOf}${owner}`, tag).then(value => words(value, 1)[0]),
      readNav(rpc, tag),
      call(rpc, FUND_DEPLOYMENT.pool, POOL_SELECTORS.getReserves, tag).then(value => words(value, 2)),
    ]);
    return {
      block, gasWei: gas, dollarsMicros: dollars, allowanceMicros: allowance, poolDollarAllowanceMicros: poolDollarAllowance, poolShareAllowanceMicros: poolShareAllowance,
      nextClaimAt: Number(nextClaim), sharesMicros: shares, nav, pool: { sharesMicros: poolShares, dollarsMicros: poolDollars },
    };
  });
}

export type PoolMarket = {
  block: number;
  sharesMicros: bigint;
  dollarsMicros: bigint;
  /** Mid price in demo-dollar micros per MAG7, before the 0.3% fee; 0 while the pool is empty. */
  priceMicros: bigint;
  navMicros: bigint | null;
  /** The mid price against the NAV in parts per million (-2700 is 0.27% below); null without both. */
  premiumPpm: bigint | null;
};

/** The MAG7 pool's reserves, mid price and gap to the NAV, read at one block. */
export async function readPoolMarket(options: { rpc?: Rpc } = {}): Promise<PoolMarket> {
  const rpc = options.rpc ?? fundRpc();
  const block = await readBlock(rpc);
  const tag = hexBlock(block);
  return atBlock(async () => {
    const [[shares, dollars], nav] = await Promise.all([
      call(rpc, FUND_DEPLOYMENT.pool, POOL_SELECTORS.getReserves, tag).then(value => words(value, 2)),
      readNav(rpc, tag),
    ]);
    const priceMicros = shares > 0n ? dollars * 1_000_000n / shares : 0n;
    const premiumPpm = nav.navMicros && priceMicros > 0n ? (priceMicros - nav.navMicros) * 1_000_000n / nav.navMicros : null;
    return { block, sharesMicros: shares, dollarsMicros: dollars, priceMicros, navMicros: nav.navMicros, premiumPpm };
  });
}

/** "0.27% below NAV" or "0.15% above NAV", truncated to the basis point, so "at the NAV" under one. */
export function describePremium(premiumPpm: bigint): string {
  const size = premiumPpm < 0n ? -premiumPpm : premiumPpm;
  if (size < 100n) return "at the NAV";
  const percent = `${size / 10_000n}.${(size % 10_000n / 100n).toString().padStart(2, "0")}%`;
  return `${percent} ${premiumPpm < 0n ? "below" : "above"} NAV`;
}

export type FundTotals = { block: number; sharesMicros: bigint; investors: number };

/** Engine state key where each cycle keeps the last wallet totals it read, as a fallback. */
export const STATE_WALLET_SHARES = "stocks:wallet-shares";
export type StoredWalletTotals = { sharesMicros: string; investors: number; block: number; readAt: string };

export function parseStoredWalletTotals(value: string | null | undefined): StoredWalletTotals | null {
  if (!value) return null;
  try {
    const stored = JSON.parse(value) as StoredWalletTotals;
    return /^\d{1,40}$/.test(stored.sharesMicros) && Number.isSafeInteger(stored.investors) && stored.investors >= 0 && Number.isSafeInteger(stored.block) && typeof stored.readAt === "string" ? stored : null;
  } catch { return null; }
}

/** MAG7 issued on chain and the number of wallets holding it, read at one block. */
export async function readFundTotals(options: { rpc?: Rpc } = {}): Promise<FundTotals> {
  const rpc = options.rpc ?? fundRpc();
  const block = await readBlock(rpc);
  const tag = hexBlock(block);
  return atBlock(async () => {
    const [supply, investors] = await Promise.all([
      call(rpc, FUND_DEPLOYMENT.fund, FUND_SELECTORS.totalSupply, tag).then(value => words(value, 1)[0]),
      call(rpc, FUND_DEPLOYMENT.fund, FUND_SELECTORS.investorCount, tag).then(value => words(value, 1)[0]),
    ]);
    if (investors > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("Base Sepolia returned an invalid value.");
    return { block, sharesMicros: supply, investors: Number(investors) };
  });
}

/** The latest block's timestamp in seconds: the clock a pool order's deadline is checked against. */
export async function readChainTime(options: { rpc?: Rpc } = {}): Promise<number> {
  const rpc = options.rpc ?? fundRpc();
  const block = await rpc("eth_getBlockByNumber", ["latest", false]) as { timestamp?: unknown } | null;
  return Number(quantity(block?.timestamp));
}

/** Dry-runs a call from `from`, so a revert shows its reason before the wallet opens. Returns what the call would return. */
export async function simulateFundCall(from: string, request: TransactionCall, options: { rpc?: Rpc; minBlock?: number } = {}): Promise<unknown> {
  const rpc = options.rpc ?? fundRpc();
  addressWord(from);
  const tag = hexBlock(await readBlock(rpc, options.minBlock));
  return atBlock(() => rpc("eth_call", [{ from, to: request.to, data: request.data }, tag]));
}

export type FundReceipt = { hash: string; block: number; status: "success" | "reverted"; logs: Array<{ address: string; topics: string[]; data: string }> };

/**
 * The newest block in which this page has seen each wallet's transaction mined. The public RPC is
 * load-balanced, and a node that has not reached that block still counts the transaction as unsent:
 * on 7 October a range position's second step was numbered with the nonce its first step had just
 * used, and refused ("nonce too low"). `walletFee` numbers and estimates a wallet's next transaction
 * at this block or later.
 */
const minedBlocks = new Map<string, number>();
export function walletMinedBlock(wallet: string): number { return minedBlocks.get(wallet.toLowerCase()) ?? 0; }
function noteMined(wallet: unknown, block: number) {
  if (typeof wallet !== "string" || !/^0x[0-9a-f]{40}$/i.test(wallet)) return;
  if (block > walletMinedBlock(wallet)) minedBlocks.set(wallet.toLowerCase(), block);
}

export const TRANSACTION_NEVER_ARRIVED = "Your wallet’s transaction never reached Base Sepolia. If your wallet shows it as pending, cancel it, then try again.";

/**
 * Polls the public RPC until the transaction is mined. A transaction no node has heard of
 * `unseenMs` after it was sent was dropped on its way (a wallet's node can drop one without an
 * error), and is reported as that rather than waited for.
 */
export async function waitForFundReceipt(hash: string, options: { rpc?: Rpc; timeoutMs?: number; intervalMs?: number; unseenMs?: number } = {}): Promise<FundReceipt> {
  if (!/^0x[0-9a-f]{64}$/i.test(hash)) throw new Error("The wallet returned an invalid transaction hash.");
  const rpc = options.rpc ?? fundRpc();
  const started = Date.now();
  const deadline = started + (options.timeoutMs ?? 120_000);
  const unseenUntil = started + (options.unseenMs ?? 45_000);
  let seen = false;
  for (;;) {
    let receipt: Record<string, unknown> | null = null;
    try { receipt = await rpc("eth_getTransactionReceipt", [hash]) as Record<string, unknown> | null; } catch { /* A lagging node or a timeout: poll again. */ }
    if (receipt) {
      const logs = Array.isArray(receipt.logs) ? receipt.logs as Array<{ address: string; topics: string[]; data: string }> : [];
      const block = Number(quantity(receipt.blockNumber));
      noteMined(receipt.from, block);
      return { hash: hash.toLowerCase(), block, status: receipt.status === "0x1" ? "success" : "reverted", logs };
    }
    if (!seen) {
      // Only an answer that the node has no such transaction counts; a failed read proves nothing.
      let known: unknown;
      try { known = await rpc("eth_getTransactionByHash", [hash]); } catch { /* Poll again. */ }
      if (known) seen = true;
      else if (known === null && Date.now() > unseenUntil) throw new Error(TRANSACTION_NEVER_ARRIVED);
    }
    if (Date.now() > deadline) throw new Error("Base Sepolia has not confirmed the transaction yet. Check it on Basescan.");
    await new Promise(resolve => setTimeout(resolve, options.intervalMs ?? 1_500));
  }
}

export type FundFill = { side: "invest" | "redeem"; investor: string; dollarsMicros: bigint; sharesMicros: bigint; navMicros: bigint; navEffectiveAt: string };

/** The Invested or Redeemed event the fund emitted in a receipt. */
export function fundFill(receipt: FundReceipt): FundFill | null {
  for (const log of receipt.logs) {
    if (typeof log.address !== "string" || log.address.toLowerCase() !== FUND_DEPLOYMENT.fund) continue;
    const topic = log.topics?.[0]?.toLowerCase();
    if (topic !== FUND_EVENTS.invested && topic !== FUND_EVENTS.redeemed) continue;
    const investor = `0x${String(log.topics[1]).slice(-40)}`.toLowerCase();
    const [first, second, nav, effectiveAt] = words(log.data, 4);
    return topic === FUND_EVENTS.invested
      ? { side: "invest", investor, dollarsMicros: first, sharesMicros: second, navMicros: nav, navEffectiveAt: new Date(Number(effectiveAt) * 1000).toISOString() }
      : { side: "redeem", investor, sharesMicros: first, dollarsMicros: second, navMicros: nav, navEffectiveAt: new Date(Number(effectiveAt) * 1000).toISOString() };
  }
  return null;
}

export type PoolFill = { side: "buy" | "sell"; trader: string; dollarsMicros: bigint; sharesMicros: bigint };

/** The Bought or Sold event the pool emitted in a receipt. */
export function poolFill(receipt: FundReceipt): PoolFill | null {
  for (const log of receipt.logs) {
    if (typeof log.address !== "string" || log.address.toLowerCase() !== FUND_DEPLOYMENT.pool) continue;
    const topic = log.topics?.[0]?.toLowerCase();
    if (topic !== POOL_EVENTS.bought && topic !== POOL_EVENTS.sold) continue;
    const trader = `0x${String(log.topics[1]).slice(-40)}`.toLowerCase();
    const [first, second] = words(log.data, 2);
    return topic === POOL_EVENTS.bought
      ? { side: "buy", trader, dollarsMicros: first, sharesMicros: second }
      : { side: "sell", trader, sharesMicros: first, dollarsMicros: second };
  }
  return null;
}

/** Revert data carried by a wallet or RPC error, wherever the provider put it. */
export function revertData(error: unknown): string | null {
  const seen = new Set<unknown>();
  const visit = (value: unknown): string | null => {
    if (!value || seen.has(value)) return null;
    if (typeof value === "string") return /^0x[0-9a-f]{8}/i.test(value) ? value : null;
    if (typeof value !== "object") return null;
    seen.add(value);
    const record = value as Record<string, unknown>;
    for (const key of ["data", "error", "cause", "originalError"]) { const found = visit(record[key]); if (found) return found; }
    if (typeof record.message === "string") { const match = /0x[0-9a-f]{8}(?:[0-9a-f]{64})*/i.exec(record.message); if (match && /revert/i.test(record.message)) return match[0]; }
    return null;
  };
  return visit(error);
}

export function isRevert(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String((error as { message?: unknown })?.message ?? "");
  return Boolean(revertData(error)) || /execution reverted|revert/i.test(message);
}

/** A customer-facing reason for a failed wallet request, transaction or read. */
export function fundErrorMessage(error: unknown): string {
  const record = (error ?? {}) as { code?: unknown; message?: unknown };
  const message = typeof record.message === "string" ? record.message : "";
  if (record.code === 4001 || /user (rejected|denied|cancel)/i.test(message)) return "You cancelled the request in your wallet.";
  if (/insufficient funds|gas required exceeds|not enough (eth|gas)/i.test(message)) return "You need test ETH on Base Sepolia to pay the network fee.";
  const data = revertData(error);
  if (data) return FUND_ERRORS[data.slice(0, 10).toLowerCase()] ?? "The contract rejected this order.";
  if (/revert/i.test(message)) return "The contract rejected this order.";
  return message && message.length < 160 ? message : "The request could not be completed. Check your wallet and try again.";
}

/** EIP-3085 parameters for wallet_addEthereumChain. */
export const FUND_WALLET_CHAIN = {
  chainId: `0x${FUND_DEPLOYMENT.chainId.toString(16)}`,
  chainName: FUND_DEPLOYMENT.name,
  rpcUrls: [FUND_DEPLOYMENT.rpcUrl],
  nativeCurrency: FUND_DEPLOYMENT.nativeCurrency,
  blockExplorerUrls: [FUND_DEPLOYMENT.explorerUrl],
};

export const fundExplorer = {
  tx: (hash: string) => `${FUND_DEPLOYMENT.explorerUrl}/tx/${hash}`,
  address: (address: string) => `${FUND_DEPLOYMENT.explorerUrl}/address/${address}`,
  token: (address: string) => `${FUND_DEPLOYMENT.explorerUrl}/token/${address}`,
};
