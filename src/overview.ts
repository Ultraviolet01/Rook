import type { Store, ChatSettings, WatchRow } from "./store.js";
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
  scout: { last24h: ReturnType<Store["scoutStats"]> };
  settings: ChatSettings;
  /** Whether alerts can reach this account on Telegram. */
  telegram: { connected: boolean };
}

export interface OverviewDeps {
  store: Store;
  /** Analytics for a wallet; cached by the caller. */
  analyze?: (owner: string) => Promise<WalletAnalytics>;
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
    scout: { last24h: d.store.scoutStats(new Date(now - 86_400_000).toISOString()) },
    settings: d.store.settings(chatId),
    telegram: { connected: d.store.isTelegramChat(chatId) },
  };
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
