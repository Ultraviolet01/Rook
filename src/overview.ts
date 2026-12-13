import type { Store, ChatSettings, WatchRow, ActivityRow } from "./store.js";
import type { MemoSummary } from "./ui.js";
import type { WalletAnalytics } from "./wallet.js";

/**
 * The overview: one object with everything a signed-in user's home screen needs.
 * Served as JSON at /api/overview so any UI can render it.
 */
export interface Overview {
  generatedAt: string;
  wallet: { address: string | null; analytics: WalletAnalytics | null; error: string | null };
  watchlist: (WatchRow & { verdict: string | null })[];
  alerts: { mint: string; symbol: string | null; kind: string; sentAt: string }[];
  memos: { mint: string; symbol: string | null; verdict: string | null; approved: boolean | null; status: string; startedAt: string; trigger: string | null; memoId: string | null }[];
  scout: { last24h: ReturnType<Store["scoutStats"]>; lastHour: ReturnType<Store["scoutStats"]> };
  /** Alerts screen: approved memos with a verdict this account alerts on (last 7 days), plus its liquidity-drain alerts. */
  feed: {
    mint: string; symbol: string | null; at: string; kind: "memo" | "drain"; memoId: string | null; memo: MemoSummary | null;
    /** The gated verdict stored with the run. Alerts sent from the safety checks alone have this but no memo yet. */
    verdict: string | null;
    /** Market cap (or FDV) when Rook made the call; null for alerts from before this was recorded. */
    calledAt: { usd: number; kind: "market cap" | "FDV" } | null;
  }[];
  /** Latest memo for each holding Rook has researched, by mint. */
  holdingMemos: Record<string, { memoId: string; verdict: string | null; approved: boolean; at: string }>;
  /** Whether this server can research a token on request. */
  canResearch: boolean;
  /** Agent activity screen, last 24 hours. */
  activity: ActivityRow[];
  settings: ChatSettings;
  /** Whether alerts can reach this account on Telegram. */
  telegram: { connected: boolean };
}

export interface OverviewDeps {
  store: Store;
  /** Analytics for a wallet; cached by the caller. */
  analyze?: (owner: string) => Promise<WalletAnalytics>;
  /** Reads a memo's summary by id, for the alert cards. */
  memoSummary?: (memoId: string) => MemoSummary | null;
  canResearch?: boolean;
  now?: () => number;
}

export async function buildOverview(chatId: number, d: OverviewDeps): Promise<Overview> {
  const now = (d.now ?? Date.now)();
  const address = d.store.wallet(chatId);
  let analytics: WalletAnalytics | null = null;
  let error: string | null = null;
  const scan = d.store.settings(chatId).walletScan;
  if (address && d.analyze && (scan === undefined || scan === "allowed")) {
    try {
      analytics = await d.analyze(address);
    } catch (e) {
      error = `Couldn't load wallet data right now: ${(e as Error).message}`;
    }
  }
  return {
    generatedAt: new Date(now).toISOString(),
    wallet: { address, analytics, error },
    watchlist: d.store.watches(chatId).map((w) => ({ ...w, verdict: w.last_verdict })),
    alerts: d.store.recentAlerts(chatId).map((a) => ({ mint: a.mint, symbol: a.symbol, kind: a.kind, sentAt: a.sent_at })),
    memos: d.store.recentRuns(20).map((r) => ({
      mint: r.mint,
      symbol: r.symbol,
      verdict: r.verdict,
      approved: r.approved === null ? null : r.approved === 1,
      status: r.status,
      startedAt: r.started_at,
      trigger: r.trigger,
      memoId: r.memo_dir ? r.memo_dir.split(/[\\/]/).pop()! : null,
    })),
    scout: { last24h: d.store.scoutStats(new Date(now - 86_400_000).toISOString()), lastHour: d.store.scoutStats(new Date(now - 3_600_000).toISOString()) },
    feed: alertFeed(chatId, d, now),
    holdingMemos: Object.fromEntries(d.store.latestMemos((analytics?.holdings ?? []).map((h) => h.mint))),
    canResearch: Boolean(d.canResearch),
    activity: d.store.activity(new Date(now - 86_400_000).toISOString(), 40),
    settings: d.store.settings(chatId),
    telegram: { connected: d.store.isTelegramChat(chatId) },
  };
}

function alertFeed(chatId: number, d: OverviewDeps, now: number): Overview["feed"] {
  const settings = d.store.settings(chatId);
  const id = (dir: string | null) => (dir ? dir.split(/[\\/]/).pop()! : null);
  const memos = d.store
    .approvedRuns(new Date(now - 7 * 86_400_000).toISOString(), 40)
    .filter((r) => r.verdict && settings.verdicts.includes(r.verdict))
    .map((r) => {
      const memoId = id(r.memo_dir);
      return { mint: r.mint, symbol: r.symbol, at: r.started_at, kind: "memo" as const, memoId, memo: memoId && d.memoSummary ? d.memoSummary(memoId) : null, verdict: r.verdict,
        calledAt: r.called_usd !== null && r.called_usd !== undefined ? { usd: r.called_usd, kind: r.called_kind === "FDV" ? ("FDV" as const) : ("market cap" as const) } : null };
    });
  const drains = d.store
    .recentAlerts(chatId)
    .filter((a) => a.kind === "drain")
    .map((a) => ({ mint: a.mint, symbol: a.symbol, at: a.sent_at, kind: "drain" as const, memoId: null, memo: null, verdict: null, calledAt: null }));
  return [...memos, ...drains].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 30);
}

/** Small time-based cache so repeated page loads don't re-price a wallet every time. */
export function cached<T>(ttlMs: number, fn: (key: string) => Promise<T>, now: () => number = Date.now) {
  const hits = new Map<string, { at: number; value: Promise<T> }>();
  return (key: string): Promise<T> => {
    const h = hits.get(key);
    if (h && now() - h.at < ttlMs) return h.value;
    const value = fn(key);
    hits.set(key, { at: now(), value });
    value.catch(() => hits.delete(key));
    return value;
  };
}
