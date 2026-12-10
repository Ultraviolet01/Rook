import type { Config } from "./config.js";
import { getJson, type FetchLike } from "./http.js";

/** Thin CoinGecko client. Returns raw JSON plus the public URL (without the key) for citation. */
export class CoinGecko {
  constructor(private cfg: Config, private f: FetchLike = fetch) {}

  async get(path: string, params: Record<string, string | number | undefined> = {}) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined) qs.set(k, String(v));
    const url = `${this.cfg.coingeckoBase}${path}${qs.size ? `?${qs}` : ""}`;
    const headers: Record<string, string> = {};
    if (this.cfg.coingeckoKey) headers[this.cfg.coingeckoHeader] = this.cfg.coingeckoKey;
    const data = await getJson(this.f, url, headers);
    return { url, data };
  }

  search(query: string) {
    return this.get("/search", { query });
  }
  coin(id: string) {
    return this.get(`/coins/${encodeURIComponent(id)}`, {
      localization: "false", tickers: "false", community_data: "true", developer_data: "false", sparkline: "false",
    });
  }
  coinMarketChart(id: string, days: number) {
    return this.get(`/coins/${encodeURIComponent(id)}/market_chart`, { vs_currency: "usd", days });
  }
  onchainToken(address: string) {
    return this.get(`/onchain/networks/solana/tokens/${address}`, { include: "top_pools" });
  }
  onchainTokenInfo(address: string) {
    return this.get(`/onchain/networks/solana/tokens/${address}/info`);
  }
  onchainTokenPools(address: string) {
    return this.get(`/onchain/networks/solana/tokens/${address}/pools`, { sort: "h24_volume_usd_liquidity_desc" });
  }
  onchainTopHolders(address: string) {
    return this.get(`/onchain/networks/solana/tokens/${address}/top_holders`);
  }
  onchainPoolOhlcv(pool: string, timeframe: "day" | "hour", limit: number) {
    return this.get(`/onchain/networks/solana/pools/${pool}/ohlcv/${timeframe}`, { limit });
  }
  onchainPool(pool: string) {
    return this.get(`/onchain/networks/solana/pools/${pool}`);
  }
  onchainPoolTrades(pool: string) {
    return this.get(`/onchain/networks/solana/pools/${pool}/trades`);
  }
  /** SOL/USD prices between two unix times (CoinGecko returns hourly points for ranges of 1–90 days). */
  solPriceRange(fromSec: number, toSec: number) {
    return this.get("/coins/solana/market_chart/range", { vs_currency: "usd", from: Math.floor(fromSec), to: Math.ceil(toSec) });
  }
  /** The hourly candle at or before a unix time, for one pool. */
  poolCandleBefore(pool: string, tsSec: number) {
    return this.get(`/onchain/networks/solana/pools/${pool}/ohlcv/hour`, { before_timestamp: Math.ceil(tsSec), limit: 1 });
  }
  /** USD prices and 24h change for up to 30 Solana tokens in one call. */
  tokenPrices(addresses: string[]) {
    return this.get(`/onchain/simple/networks/solana/token_price/${addresses.join(",")}`, { include_24hr_price_change: "true" });
  }
  /** Name and symbol for up to 30 Solana tokens in one call. */
  tokensMulti(addresses: string[]) {
    return this.get(`/onchain/networks/solana/tokens/multi/${addresses.join(",")}`);
  }
  newPools(page = 1) {
    return this.get("/onchain/networks/solana/new_pools", { include: "base_token,quote_token", page });
  }
  /** Older Solana pools (72h+) with real liquidity and volume, sorted by 1h price gain: catches a pickup before it trends. */
  risingPools(page = 1) {
    return this.get("/onchain/pools/megafilter", {
      networks: "solana", sort: "h1_price_change_percentage_desc", reserve_in_usd_min: 15000,
      pool_created_hour_min: 72, h24_volume_usd_min: 20000, include: "base_token,quote_token", page,
    });
  }
  trendingPools(duration: "5m" | "1h" | "6h" | "24h" = "1h", page = 1) {
    return this.get("/onchain/networks/solana/trending_pools", { include: "base_token,quote_token", duration, page });
  }
  categories() {
    return this.get("/coins/categories");
  }
  categoriesList() {
    return this.get("/coins/categories/list");
  }
  marketsByCategory(category: string, perPage = 10) {
    return this.get("/coins/markets", { vs_currency: "usd", category, order: "market_cap_desc", per_page: perPage, page: 1, price_change_percentage: "24h,7d" });
  }
}
