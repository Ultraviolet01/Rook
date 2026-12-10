/**
 * Market data for one token's page in the app: price, 24h change, a chart, and the main stats.
 * All from CoinGecko's on-chain API (3 calls, cached by the caller).
 */
import type { CoinGecko } from "./coingecko.js";

export interface TokenMarket {
  mint: string;
  name: string | null;
  symbol: string | null;
  image: string | null;
  price: number | null;
  change24h: number | null;
  marketCap: number | null;
  fdv: number | null;
  liquidity: number | null;
  volume24h: number | null;
  poolCreatedAt: string | null;
  dex: string | null;
  /** Closing prices, oldest first: hourly for the last day, daily for the last month. */
  chart: { day: [number, number][]; month: [number, number][] };
}

type AnyObj = Record<string, any>;
const num = (v: unknown) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

export async function tokenMarket(cg: Pick<CoinGecko, "onchainToken" | "onchainPoolOhlcv">, mint: string): Promise<TokenMarket> {
  const r = (await cg.onchainToken(mint)).data as AnyObj;
  const a = (r?.data?.attributes ?? {}) as AnyObj;
  const poolId = (r?.data?.relationships?.top_pools?.data?.[0]?.id ?? "") as string;
  const pool = poolId.replace(/^solana_/, "");
  const p = ((r?.included ?? []) as AnyObj[]).find((x) => x.id === poolId) ?? {};
  const pa = (p.attributes ?? {}) as AnyObj;
  const candles = async (tf: "hour" | "day", limit: number): Promise<[number, number][]> => {
    if (!pool) return [];
    try {
      const o = (await cg.onchainPoolOhlcv(pool, tf, limit)).data as AnyObj;
      const list = (o?.data?.attributes?.ohlcv_list ?? []) as number[][];
      return list.map((c) => [c[0], Number(c[4])] as [number, number]).filter(([, v]) => Number.isFinite(v)).reverse();
    } catch {
      return [];
    }
  };
  const [day, month] = await Promise.all([candles("hour", 24), candles("day", 30)]);
  const image = typeof a.image_url === "string" && /^https:\/\//.test(a.image_url) ? a.image_url : null;
  return {
    mint,
    name: a.name ?? null,
    symbol: a.symbol ?? null,
    image,
    price: num(a.price_usd),
    change24h: num(pa.price_change_percentage?.h24),
    marketCap: num(a.market_cap_usd),
    fdv: num(a.fdv_usd),
    liquidity: num(a.total_reserve_in_usd),
    volume24h: num(a.volume_usd?.h24),
    poolCreatedAt: typeof pa.pool_created_at === "string" ? pa.pool_created_at : null,
    dex: (p.relationships?.dex?.data?.id as string | undefined) ?? null,
    chart: { day, month },
  };
}
