import type { CoinGecko } from "./coingecko.js";

/** Tokens that are never the subject of an alert: they are the other side of the pool. */
export const QUOTE_MINTS = new Set([
  "So11111111111111111111111111111111111111112", // wSOL
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", // USDC
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", // USDT
]);

export type FeedSource = "new_pools" | "trending_pools" | "rising_pools";

/** One pool sighting, normalised to what triage needs. Numbers are USD unless named otherwise. */
export interface Candidate {
  mint: string;
  symbol: string;
  name: string;
  pool: string;
  dex: string | null;
  source: FeedSource;
  poolCreatedAt: string | null;
  ageHours: number | null;
  liquidityUsd: number;
  fdvUsd: number | null;
  marketCapUsd: number | null;
  volumeH1: number;
  volumeH24: number;
  txH1: number;
  buyersH1: number | null;
  sellersH1: number | null;
  priceChangeH1: number | null;
  priceChangeH24: number | null;
  sourceUrl: string;
}

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const mintOf = (id: unknown) => (typeof id === "string" ? id.replace(/^solana_/, "") : "");

/** Turn a GeckoTerminal-style pools response into candidates, one per pool, for the non-quote token. */
export function parsePools(body: any, source: FeedSource, sourceUrl: string, now = Date.now()): Candidate[] {
  const tokens = new Map<string, any>();
  for (const inc of body?.included ?? []) if (inc?.type === "token") tokens.set(inc.id, inc.attributes ?? {});

  const out: Candidate[] = [];
  for (const p of body?.data ?? []) {
    const a = p?.attributes ?? {};
    const r = p?.relationships ?? {};
    const baseId = r.base_token?.data?.id;
    const quoteId = r.quote_token?.data?.id;
    // The subject is the base token, unless the base is SOL/USDC/USDT and the quote is not.
    let subjectId = baseId;
    if (QUOTE_MINTS.has(mintOf(baseId)) && quoteId && !QUOTE_MINTS.has(mintOf(quoteId))) subjectId = quoteId;
    const mint = mintOf(subjectId);
    if (!mint || QUOTE_MINTS.has(mint)) continue;

    const t = tokens.get(subjectId) ?? {};
    const created = typeof a.pool_created_at === "string" ? a.pool_created_at : null;
    const tx = a.transactions?.h1 ?? {};
    out.push({
      mint,
      symbol: t.symbol ?? String(a.name ?? "").split("/")[0]?.trim() ?? "?",
      name: t.name ?? a.name ?? mint,
      pool: a.address ?? String(p.id ?? "").replace(/^solana_/, ""),
      dex: r.dex?.data?.id ?? null,
      source,
      poolCreatedAt: created,
      ageHours: created ? Math.max(0, (now - Date.parse(created)) / 3_600_000) : null,
      liquidityUsd: num(a.reserve_in_usd) ?? 0,
      fdvUsd: num(a.fdv_usd),
      marketCapUsd: num(a.market_cap_usd),
      volumeH1: num(a.volume_usd?.h1) ?? 0,
      volumeH24: num(a.volume_usd?.h24) ?? 0,
      txH1: (num(tx.buys) ?? 0) + (num(tx.sells) ?? 0),
      buyersH1: num(tx.buyers),
      sellersH1: num(tx.sellers),
      priceChangeH1: num(a.price_change_percentage?.h1),
      priceChangeH24: num(a.price_change_percentage?.h24),
      sourceUrl,
    });
  }
  return out;
}

/** Fetch the three feeds. A failing feed is reported, not fatal, so one outage doesn't stop the scout. */
export async function fetchCandidates(cg: CoinGecko, now = Date.now()) {
  const errors: string[] = [];
  const all: Candidate[] = [];
  const feeds: [FeedSource, () => Promise<{ url: string; data: unknown }>][] = [
    ["new_pools", () => cg.newPools(1)],
    ["trending_pools", () => cg.trendingPools("1h", 1)],
    ["rising_pools", () => cg.risingPools(1)],
  ];
  for (const [source, load] of feeds) {
    try {
      const r = await load();
      all.push(...parsePools(r.data, source, r.url, now));
    } catch (e) {
      errors.push(`${source}: ${(e as Error).message}`);
    }
  }
  return { candidates: all, errors };
}
