/**
 * Cost basis and unrealized profit for a wallet's holdings, rebuilt from on-chain history.
 *
 * For each token we read the wallet's token-account transactions, find what the wallet paid
 * (SOL, wrapped SOL, USDC or USDT going out in the same transaction), price SOL at that time
 * with CoinGecko, and keep an average cost. Sells reduce the cost in proportion.
 * A figure is only marked "complete" when every move of the token was seen and explained and
 * the tracked amount matches the balance; otherwise we say the history is incomplete rather than guess.
 */
import type { SolanaRpc, ParsedTx } from "./solana.js";
import type { CoinGecko } from "./coingecko.js";
import type { WalletAnalytics } from "./wallet.js";

const SOL = "So11111111111111111111111111111111111111112";
const STABLES = new Set([
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", // USDC
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", // USDT
]);

export interface CostBasis {
  /** complete: every move explained; partial: some history missing or unpriced; none: nothing found. */
  status: "complete" | "partial" | "none";
  costUsd: number | null;
  pnlUsd: number | null;
  pnlPct: number | null;
  firstBuyAt: string | null;
}

export interface PnlDeps {
  rpc: Pick<SolanaRpc, "tokenAccounts" | "signatures" | "transaction">;
  cg: Pick<CoinGecko, "solPriceRange" | "onchainTokenPools" | "poolCandleBefore">;
  /** Holdings to trace, most valuable first. */
  maxHoldings?: number;
  /** Transactions read per token. */
  maxTx?: number;
  deadlineMs?: number;
  now?: () => number;
}

/** The movement of one wallet in one transaction. */
export interface Move {
  t: number;
  token: number;
  sol: number; // native + wrapped, signed, fee excluded
  stable: number; // signed
}

export function moveOf(tx: ParsedTx, owner: string, mint: string): Move | null {
  if (!tx.meta || tx.meta.err || !tx.blockTime) return null;
  const sum = (rows: NonNullable<NonNullable<ParsedTx["meta"]>["preTokenBalances"]> | undefined, f: (m: string) => boolean) =>
    (rows ?? []).filter((r) => r.owner === owner && f(r.mint)).reduce((s, r) => s + (r.uiTokenAmount.uiAmount ?? 0), 0);
  const delta = (f: (m: string) => boolean) => sum(tx.meta!.postTokenBalances, f) - sum(tx.meta!.preTokenBalances, f);
  const keys = tx.transaction.message.accountKeys.map((k) => (typeof k === "string" ? k : k.pubkey));
  const i = keys.indexOf(owner);
  let lamports = i >= 0 ? tx.meta.postBalances[i] - tx.meta.preBalances[i] : 0;
  if (i === 0) lamports += tx.meta.fee; // the fee isn't part of the price
  return {
    t: tx.blockTime,
    token: delta((m) => m === mint),
    sol: lamports / 1e9 + delta((m) => m === SOL),
    stable: delta((m) => STABLES.has(m)),
  };
}

/** Average-cost accounting over moves, oldest first. */
export function accumulate(moves: Move[], solUsdAt: (t: number) => number | null, tokenUsdAt: (t: number) => number | null = () => null) {
  let qty = 0;
  let cost = 0;
  let unexplained = false;
  let firstBuy: number | null = null;
  for (const m of moves) {
    if (Math.abs(m.token) < 1e-12) continue;
    if (m.token > 0) {
      let paid: number | null = null;
      if (m.stable < -0.01) paid = -m.stable;
      else if (m.sol < -0.001) {
        const p = solUsdAt(m.t);
        paid = p === null ? null : -m.sol * p;
      }
      if (paid === null) {
        // Paid with another token, or received by transfer: value it at the market price then.
        const p = tokenUsdAt(m.t);
        if (p !== null) paid = m.token * p;
      }
      if (paid === null) unexplained = true; // a transfer in, an airdrop, or an unpriced buy
      else {
        cost += paid;
        firstBuy ??= m.t;
      }
      qty += m.token;
    } else {
      const out = Math.min(-m.token, qty);
      if (qty > 0) cost *= (qty - out) / qty;
      qty -= out;
    }
  }
  return { qty, cost, unexplained, firstBuy };
}

function nearest(series: [number, number][], tMs: number): number | null {
  if (!series.length) return null;
  let lo = 0;
  let hi = series.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (series[mid][0] < tMs) lo = mid + 1;
    else hi = mid;
  }
  const a = series[Math.max(0, lo - 1)];
  const b = series[lo];
  const best = Math.abs(a[0] - tMs) < Math.abs(b[0] - tMs) ? a : b;
  return Math.abs(best[0] - tMs) <= 2 * 86_400_000 ? best[1] : null;
}

/** Cost basis for each traced holding, keyed by mint. SOL itself is skipped. */
export async function costBasis(owner: string, a: WalletAnalytics, d: PnlDeps): Promise<Map<string, CostBasis>> {
  const now = d.now ?? Date.now;
  const stop = now() + (d.deadlineMs ?? 25_000);
  const maxTx = d.maxTx ?? 40;
  const targets = a.holdings.filter((h) => h.mint !== SOL && h.valueUsd !== null && h.valueUsd >= 1).slice(0, d.maxHoldings ?? 8);
  const traced: { mint: string; moves: Move[]; capped: boolean; prices?: Map<number, number> }[] = [];

  for (const h of targets) {
    if (now() > stop) break;
    try {
      const accounts = await retry(() => d.rpc.tokenAccounts(owner, h.mint));
      const sigs = new Map<string, number>();
      let capped = false;
      for (const acc of accounts) {
        const s = await retry(() => d.rpc.signatures(acc, maxTx));
        if (s.length >= maxTx) capped = true;
        for (const x of s) sigs.set(x.signature, x.blockTime ?? 0);
      }
      const list = [...sigs.keys()].slice(0, maxTx);
      const moves: Move[] = [];
      for (let i = 0; i < list.length && now() <= stop; i += 3) {
        const txs = await Promise.all(list.slice(i, i + 3).map((s) => retry(() => d.rpc.transaction(s)).catch(() => null)));
        for (const tx of txs) {
          const m = tx && moveOf(tx, owner, h.mint);
          if (m) moves.push(m);
          else if (!tx) capped = true;
        }
      }
      if (moves.length < list.length && now() > stop) capped = true;
      moves.sort((x, y) => x.t - y.t);
      // Market price at each buy not paid in SOL or stables, from the token's main pool.
      const prices = new Map<number, number>();
      const need = moves.filter((m) => m.token > 0 && !(m.stable < -0.01) && !(m.sol < -0.001)).slice(0, 10);
      if (need.length) {
        try {
          const pools = (await d.cg.onchainTokenPools(h.mint)).data as { data?: { attributes?: { address?: string } }[] };
          const pool = pools.data?.[0]?.attributes?.address;
          if (pool)
            for (const m of need) {
              const c = (await d.cg.poolCandleBefore(pool, m.t + 3600)).data as { data?: { attributes?: { ohlcv_list?: number[][] } } };
              const row = c.data?.attributes?.ohlcv_list?.[0];
              if (row && Math.abs(row[0] - m.t) <= 7200) prices.set(m.t, row[4]);
            }
        } catch {
          /* left unpriced: the figure is marked partial */
        }
      }
      traced.push({ mint: h.mint, moves, capped, prices });
    } catch {
      traced.push({ mint: h.mint, moves: [], capped: true });
    }
  }

  // One SOL price series covers every buy in the wallet.
  const times = traced.flatMap((t) => t.moves.map((m) => m.t));
  let series: [number, number][] = [];
  if (times.length) {
    try {
      const r = (await d.cg.solPriceRange(Math.min(...times) - 3600, Math.max(...times) + 3600)).data as { prices?: [number, number][] };
      series = r.prices ?? [];
    } catch {
      series = [];
    }
  }

  const out = new Map<string, CostBasis>();
  for (const t of traced) {
    const h = targets.find((x) => x.mint === t.mint)!;
    const acc = accumulate(t.moves, (s) => nearest(series, s * 1000), (s) => t.prices?.get(s) ?? null);
    const matches = h.amount > 0 && Math.abs(acc.qty - h.amount) <= Math.max(h.amount * 0.02, 1e-9);
    const status: CostBasis["status"] = !t.moves.length || acc.firstBuy === null ? "none" : !acc.unexplained && !t.capped && matches ? "complete" : "partial";
    const costUsd = status === "none" ? null : round(acc.cost);
    const pnlUsd = status === "complete" && h.valueUsd !== null ? round(h.valueUsd - acc.cost) : null;
    out.set(t.mint, {
      status,
      costUsd,
      pnlUsd,
      pnlPct: pnlUsd !== null && acc.cost > 0 ? round((pnlUsd / acc.cost) * 100, 1) : null,
      firstBuyAt: acc.firstBuy ? new Date(acc.firstBuy * 1000).toISOString() : null,
    });
  }
  return out;
}

export interface PnlSummary {
  /** Unrealized profit over the holdings with a complete history. */
  pnlUsd: number | null;
  pnlPct: number | null;
  costUsd: number | null;
  /** Share of portfolio value the figure covers, in percent. */
  coveredPct: number;
}

export function summarize(a: WalletAnalytics, basis: Map<string, CostBasis>): PnlSummary {
  let cost = 0;
  let value = 0;
  for (const h of a.holdings) {
    const b = basis.get(h.mint);
    if (b?.status === "complete" && h.valueUsd !== null && b.costUsd !== null) {
      cost += b.costUsd;
      value += h.valueUsd;
    }
  }
  if (!value) return { pnlUsd: null, pnlPct: null, costUsd: null, coveredPct: 0 };
  return {
    pnlUsd: round(value - cost),
    pnlPct: cost > 0 ? round(((value - cost) / cost) * 100, 1) : null,
    costUsd: round(cost),
    coveredPct: a.totalUsd ? Math.round((value / a.totalUsd) * 100) : 0,
  };
}

const round = (n: number, dp = 2) => Math.round(n * 10 ** dp) / 10 ** dp;

/** Public RPCs rate-limit bursts: one retry after a short pause. */
async function retry<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch {
    await new Promise((r) => setTimeout(r, 600));
    return fn();
  }
}
