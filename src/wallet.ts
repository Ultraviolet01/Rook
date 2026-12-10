import type { CoinGecko } from "./coingecko.js";
import { WSOL_MINT, type SolanaRpc } from "./solana.js";
import type { Verdict } from "./verdict.js";

/**
 * Wallet analytics for a connected wallet: what it holds, what that is worth, how it moved in 24h,
 * how concentrated it is, and how much of it sits in tokens Rook rated High risk or never checked.
 * Balances come from Solana; prices from CoinGecko. Read-only: nothing here can move funds.
 */

export interface Holding {
  mint: string;
  symbol: string | null;
  name: string | null;
  amount: number;
  priceUsd: number | null;
  valueUsd: number | null;
  /** Share of the priced portfolio, in percent. */
  sharePct: number | null;
  change24hPct: number | null;
  verdict: Verdict | null;
  researchedAt: string | null;
  /** What the wallet paid and the unrealized profit, when traced (see pnl.ts). */
  cost?: import("./pnl.js").CostBasis;
}

export interface WalletAnalytics {
  owner: string;
  asOf: string;
  totalUsd: number;
  change24hUsd: number | null;
  change24hPct: number | null;
  solBalance: number;
  tokenCount: number;
  /** Tokens CoinGecko has no price for (often spam or dust). Counted, not valued. */
  unpricedCount: number;
  /** Tokens beyond the pricing limit, not looked up at all (very large wallets only). */
  notCheckedCount: number;
  /** Top holdings by value, SOL included. */
  holdings: Holding[];
  concentration: { topHoldingPct: number | null; top3Pct: number | null };
  risk: {
    /** Value per Rook verdict, plus "Not researched". */
    byVerdict: Record<string, { usd: number; pct: number; count: number }>;
    highRiskPct: number;
    notResearchedPct: number;
  };
  sources: string[];
  /** Unrealized profit since buying, over holdings with a complete history. */
  pnl?: import("./pnl.js").PnlSummary;
}

export interface WalletDeps {
  rpc: SolanaRpc;
  cg: CoinGecko;
  /** Rook's latest verdict for each mint it has researched and approved. */
  verdicts: (mints: string[]) => Map<string, { verdict: string; at: string }>;
  now?: () => number;
}

const BATCH = 30;
const chunks = <T>(xs: T[], n: number) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));
const num = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null);
const round = (n: number, dp = 2) => Math.round(n * 10 ** dp) / 10 ** dp;

export async function analyzeWallet(owner: string, d: WalletDeps, o: { top?: number; maxPriced?: number } = {}): Promise<WalletAnalytics> {
  const top = o.top ?? 25;
  const sources: string[] = [];
  const [sol, tokens] = await Promise.all([d.rpc.solBalance(owner), d.rpc.walletTokens(owner)]);
  sources.push(`${d.rpc.url} getBalance(${owner})`, `${d.rpc.url} getTokenAccountsByOwner(${owner})`);

  // SOL is priced through wrapped SOL. Price at most maxPriced tokens (largest balances first) to bound API use.
  const all = [{ mint: WSOL_MINT, amount: sol, isSol: true }, ...tokens.filter((t) => t.mint !== WSOL_MINT).map((t) => ({ ...t, isSol: false }))];
  const wsol = tokens.find((t) => t.mint === WSOL_MINT);
  if (wsol) all[0].amount += wsol.amount;
  const toPrice = all.slice(0, 1).concat(all.slice(1).sort((a, b) => b.amount - a.amount).slice(0, (o.maxPriced ?? 600) - 1));

  const price = new Map<string, number>();
  const change = new Map<string, number>();
  for (const batch of chunks(toPrice.map((t) => t.mint), BATCH)) {
    try {
      const r = await d.cg.tokenPrices(batch);
      sources.push(r.url);
      const a = (r.data as any)?.data?.attributes ?? {};
      for (const [m, p] of Object.entries(a.token_prices ?? {})) if (num(p) !== null) price.set(m, num(p)!);
      for (const [m, c] of Object.entries(a.h24_price_change_percentage ?? {})) if (num(c) !== null) change.set(m, num(c)!);
    } catch {
      // A failed batch leaves those tokens unpriced; they are counted, never guessed.
    }
  }

  const valued = all
    .map((t) => ({ ...t, priceUsd: price.get(t.mint) ?? null }))
    .map((t) => ({ ...t, valueUsd: t.priceUsd !== null ? t.amount * t.priceUsd : null }));
  const totalUsd = valued.reduce((s, t) => s + (t.valueUsd ?? 0), 0);
  const ranked = valued.filter((t) => t.valueUsd !== null && t.valueUsd > 0).sort((a, b) => b.valueUsd! - a.valueUsd!);
  const shown = ranked.slice(0, top);

  // Names for the holdings shown.
  const meta = new Map<string, { symbol: string | null; name: string | null }>([[WSOL_MINT, { symbol: "SOL", name: "Solana" }]]);
  for (const batch of chunks(shown.map((t) => t.mint).filter((m) => !meta.has(m)), BATCH)) {
    try {
      const r = await d.cg.tokensMulti(batch);
      sources.push(r.url);
      for (const t of ((r.data as any)?.data ?? []) as any[]) meta.set(t.attributes?.address, { symbol: t.attributes?.symbol ?? null, name: t.attributes?.name ?? null });
    } catch {
      // Names are cosmetic; values stand without them.
    }
  }

  const verdicts = d.verdicts(ranked.map((t) => t.mint));
  const pct = (v: number) => (totalUsd > 0 ? round((v / totalUsd) * 100) : 0);

  // 24h change of the priced portfolio, from each token's own 24h change.
  let before = 0;
  let after = 0;
  for (const t of ranked) {
    const c = change.get(t.mint);
    if (c === undefined || c <= -100) continue;
    after += t.valueUsd!;
    before += t.valueUsd! / (1 + c / 100);
  }
  const change24hUsd = before > 0 ? round(after - before) : null;

  const byVerdict: WalletAnalytics["risk"]["byVerdict"] = {};
  for (const t of ranked) {
    const key = t.isSol ? "SOL" : (verdicts.get(t.mint)?.verdict ?? "Not researched");
    const b = (byVerdict[key] ??= { usd: 0, pct: 0, count: 0 });
    b.usd += t.valueUsd!;
    b.count++;
  }
  for (const b of Object.values(byVerdict)) {
    b.usd = round(b.usd);
    b.pct = pct(b.usd);
  }

  return {
    owner,
    asOf: new Date((d.now ?? Date.now)()).toISOString(),
    totalUsd: round(totalUsd),
    change24hUsd,
    change24hPct: before > 0 ? round(((after - before) / before) * 100) : null,
    solBalance: round(sol, 6),
    tokenCount: tokens.length,
    unpricedCount: toPrice.filter((t) => !t.isSol && !price.has(t.mint)).length,
    notCheckedCount: all.length - toPrice.length,
    holdings: shown.map((t) => ({
      mint: t.mint,
      symbol: meta.get(t.mint)?.symbol ?? null,
      name: meta.get(t.mint)?.name ?? null,
      amount: t.amount,
      priceUsd: t.priceUsd,
      valueUsd: round(t.valueUsd!),
      sharePct: pct(t.valueUsd!),
      change24hPct: change.has(t.mint) ? round(change.get(t.mint)!) : null,
      verdict: t.isSol ? null : ((verdicts.get(t.mint)?.verdict as Verdict) ?? null),
      researchedAt: t.isSol ? null : (verdicts.get(t.mint)?.at ?? null),
    })),
    concentration: {
      topHoldingPct: ranked[0] ? pct(ranked[0].valueUsd!) : null,
      top3Pct: ranked.length ? pct(ranked.slice(0, 3).reduce((s, t) => s + t.valueUsd!, 0)) : null,
    },
    risk: {
      byVerdict,
      highRiskPct: byVerdict["High risk"]?.pct ?? 0,
      notResearchedPct: byVerdict["Not researched"]?.pct ?? 0,
    },
    sources,
  };
}

const usd = (n: number) => `$${n.toLocaleString("en-US", { maximumFractionDigits: n >= 100 ? 0 : 2 })}`;

/** Telegram text for /portfolio. */
export function renderPortfolio(a: WalletAnalytics, esc: (s: string) => string): string {
  const ch = a.change24hPct !== null ? ` · 24h ${a.change24hPct >= 0 ? "+" : ""}${a.change24hPct}% (${a.change24hUsd! >= 0 ? "+" : "−"}${usd(Math.abs(a.change24hUsd!))})` : "";
  const lines = [`<b>👛 ${esc(a.owner.slice(0, 4))}…${esc(a.owner.slice(-4))} · ${usd(a.totalUsd)}</b>${ch}`, ""];
  for (const h of a.holdings.slice(0, 8)) {
    const v = h.verdict ? ` · ${h.verdict}` : h.symbol === "SOL" ? "" : " · not researched";
    lines.push(`${esc(h.symbol ?? h.mint.slice(0, 4))} ${usd(h.valueUsd ?? 0)} (${h.sharePct}%)${v}`);
  }
  if (a.holdings.length > 8) lines.push(`…and ${a.holdings.length - 8} more`);
  lines.push("", `Largest holding: ${a.concentration.topHoldingPct ?? 0}% of the portfolio · top 3: ${a.concentration.top3Pct ?? 0}%`);
  if (a.risk.highRiskPct > 0) lines.push(`⚠ ${a.risk.highRiskPct}% is in tokens Rook rated ✕ High risk`);
  if (a.risk.notResearchedPct > 0) lines.push(`${a.risk.notResearchedPct}% is in tokens Rook hasn't researched. /check any of them.`);
  if (a.unpricedCount) lines.push(`${a.unpricedCount} token(s) have no price on CoinGecko (often spam or dust) and aren't counted.`);
  if (a.notCheckedCount) lines.push(`${a.notCheckedCount} more token(s) weren't priced: the wallet holds more than Rook checks at once.`);
  lines.push("", `<i>Balances from Solana · prices by CoinGecko · ${a.asOf.slice(11, 16)} UTC. Read-only.</i>`);
  return lines.join("\n");
}
