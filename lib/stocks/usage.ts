/**
 * MAG7 usage since launch, with the team's and the tests' wallets (lib/stocks/team-wallets.ts) kept
 * apart, so the figures show what other wallets did. The activity cron carries it forward from the
 * rows its index adds (lib/stocks/activity-index.ts), starting from nothing at the fund's
 * deployment. GET /api/v1/mag7/usage serves it.
 */
import { CALL_DESK_KINDS, PUT_DESK_KINDS, type ActivityIndex, type ActivityKind, type MarketActivity } from "./activity";
import { teamWallets } from "./team-wallets";

export const STATE_USAGE = "stocks:usage";

const TRADE_KINDS = new Set<ActivityKind>(["invest", "redeem", "buy", "sell", "arbitrage", "rangeArbitrage", "v4Buy", "v4Sell"]);

type Wallet = { firstAt: string; lastAt: string; actions: number; volumeMicros: string };
export type Usage = {
  /** Blocks counted, inclusive. */
  fromBlock: number;
  toBlock: number;
  /** Wallets outside the team's, by address. */
  wallets: Record<string, Wallet>;
  /** Actions by kind: all wallets, and wallets outside the team's. */
  kinds: Record<string, { all: number; outside: number }>;
  team: { actions: number; volumeMicros: string };
  /**
   * The covered call desk's share of it (absent in usage counted before the desk was indexed): its
   * actions by wallet outside the team's, and the premiums those wallets paid for calls, in micros.
   */
  callDesk?: { wallets: Record<string, number>; premiumsMicros: string };
  /** The cash-secured put desk's, likewise (absent in usage counted before the put desk was indexed). */
  putDesk?: { wallets: Record<string, number>; premiumsMicros: string };
};

/** Usage before the index has counted anything. */
export const EMPTY_USAGE: Usage = { fromBlock: 0, toBlock: 0, wallets: {}, kinds: {}, team: { actions: 0, volumeMicros: "0" } };

const add = (value: string, more: bigint) => (BigInt(value) + more).toString();

/** `usage` with each of `rows` counted: by kind, and under its wallet or the team's (`team`, by address). */
function countRows(usage: Usage, rows: MarketActivity[], team: Record<string, string>): Usage {
  const next: Usage = { ...usage, wallets: { ...usage.wallets }, kinds: { ...usage.kinds }, team: { ...usage.team } };
  for (const row of [...rows].sort((a, b) => a.block - b.block || a.logIndex - b.logIndex)) {
    const volume = TRADE_KINDS.has(row.kind) ? row.dollarsMicros ?? 0n : 0n;
    const ours = row.account in team;
    if (CALL_DESK_KINDS.has(row.kind) && !ours) {
      const desk = next.callDesk ?? { wallets: {}, premiumsMicros: "0" };
      next.callDesk = {
        wallets: { ...desk.wallets, [row.account]: (desk.wallets[row.account] ?? 0) + 1 },
        premiumsMicros: row.kind === "callBuy" ? add(desk.premiumsMicros, row.dollarsMicros ?? 0n) : desk.premiumsMicros,
      };
    }
    if (PUT_DESK_KINDS.has(row.kind) && !ours) {
      const desk = next.putDesk ?? { wallets: {}, premiumsMicros: "0" };
      next.putDesk = {
        wallets: { ...desk.wallets, [row.account]: (desk.wallets[row.account] ?? 0) + 1 },
        premiumsMicros: row.kind === "putBuy" ? add(desk.premiumsMicros, row.dollarsMicros ?? 0n) : desk.premiumsMicros,
      };
    }
    const kind = next.kinds[row.kind] ?? { all: 0, outside: 0 };
    next.kinds[row.kind] = { all: kind.all + 1, outside: kind.outside + (ours ? 0 : 1) };
    if (ours) {
      next.team = { actions: next.team.actions + 1, volumeMicros: add(next.team.volumeMicros, volume) };
      continue;
    }
    const wallet = next.wallets[row.account];
    next.wallets[row.account] = wallet
      ? { firstAt: row.at < wallet.firstAt ? row.at : wallet.firstAt, lastAt: row.at > wallet.lastAt ? row.at : wallet.lastAt, actions: wallet.actions + 1, volumeMicros: add(wallet.volumeMicros, volume) }
      : { firstAt: row.at, lastAt: row.at, actions: 1, volumeMicros: volume.toString() };
  }
  return next;
}

/** The usage with `rows` counted: only rows after `usage.toBlock`, up to `toBlock`. */
export function addUsage(usage: Usage, rows: MarketActivity[], toBlock: number, team: Record<string, string> = teamWallets()): Usage {
  if (toBlock <= usage.toBlock) return usage;
  return { ...countRows(usage, rows.filter(row => row.block > usage.toBlock && row.block <= toBlock), team), toBlock };
}

/** The usage carried forward by the activity index's latest run. */
export const updateUsage = (usage: Usage | null, index: ActivityIndex): Usage => addUsage(usage ?? EMPTY_USAGE, index.rows, index.toBlock);

export function parseUsage(value: unknown): Usage | null {
  if (typeof value !== "string") return null;
  try {
    const usage = JSON.parse(value) as Usage;
    return Number.isInteger(usage.fromBlock) && Number.isInteger(usage.toBlock) && usage.wallets && usage.kinds && usage.team ? usage : null;
  } catch {
    return null;
  }
}

export type UsageSummary = {
  fromBlock: number;
  toBlock: number;
  since: string | null;
  outside: { wallets: number; activeLast7Days: number; actions: number; volumeMicros: string };
  team: { wallets: number; actions: number; volumeMicros: string };
  kinds: Record<string, { all: number; outside: number }>;
  /** The covered call desk: its actions (all wallets, and outside the team's), the wallets outside the team's that used it, and the premiums they paid. */
  callDesk: { actions: number; outsideActions: number; wallets: number; callsBought: number; premiumsMicros: string };
  /** The cash-secured put desk, likewise. */
  putDesk: { actions: number; outsideActions: number; wallets: number; putsBought: number; premiumsMicros: string };
};

export function summarizeUsage(usage: Usage, nowMs: number, team: Record<string, string> = teamWallets()): UsageSummary {
  const wallets = Object.values(usage.wallets);
  const firsts = wallets.map(wallet => wallet.firstAt).sort();
  return {
    fromBlock: usage.fromBlock,
    toBlock: usage.toBlock,
    since: firsts[0] ?? null,
    outside: {
      wallets: wallets.length,
      activeLast7Days: wallets.filter(wallet => Date.parse(wallet.lastAt) >= nowMs - 7 * 86_400_000).length,
      actions: wallets.reduce((sum, wallet) => sum + wallet.actions, 0),
      volumeMicros: wallets.reduce((sum, wallet) => sum + BigInt(wallet.volumeMicros), 0n).toString(),
    },
    team: { wallets: Object.keys(team).length, actions: usage.team.actions, volumeMicros: usage.team.volumeMicros },
    kinds: usage.kinds,
    callDesk: {
      actions: [...CALL_DESK_KINDS].reduce((sum, kind) => sum + (usage.kinds[kind]?.all ?? 0), 0),
      outsideActions: [...CALL_DESK_KINDS].reduce((sum, kind) => sum + (usage.kinds[kind]?.outside ?? 0), 0),
      wallets: Object.keys(usage.callDesk?.wallets ?? {}).length,
      callsBought: usage.kinds.callBuy?.outside ?? 0,
      premiumsMicros: usage.callDesk?.premiumsMicros ?? "0",
    },
    putDesk: {
      actions: [...PUT_DESK_KINDS].reduce((sum, kind) => sum + (usage.kinds[kind]?.all ?? 0), 0),
      outsideActions: [...PUT_DESK_KINDS].reduce((sum, kind) => sum + (usage.kinds[kind]?.outside ?? 0), 0),
      wallets: Object.keys(usage.putDesk?.wallets ?? {}).length,
      putsBought: usage.kinds.putBuy?.outside ?? 0,
      premiumsMicros: usage.putDesk?.premiumsMicros ?? "0",
    },
  };
}

/** Index creators on Base mainnet, from the factory's views: how many indexes, and who made them. */
export type IndexUsage = { total: number; counted: number; creators: string[] };

/**
 * Distinct wallets outside the team's across both chains: those that used the Base Sepolia contracts
 * and those that created an index on Base mainnet, each wallet once.
 */
export function distinctWallets(usage: Usage | null, indexes: IndexUsage | null, team: Record<string, string> = teamWallets()): number {
  return new Set([...Object.keys(usage?.wallets ?? {}), ...(indexes?.creators ?? []).map(creator => creator.toLowerCase()).filter(creator => !(creator in team))]).size;
}
