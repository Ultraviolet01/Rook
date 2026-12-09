// Synthetic data shaped like /onchain/networks/solana/{new_pools,trending_pools}. Not real market data.
export const NOW = Date.parse("2026-12-10T12:00:00Z");
const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000).toISOString();

export const MINT_A = "AAAAuV4wKPm5GHZ3dZ7y6a2tY2kbx6s9DW1sGQ8qEaaa"; // healthy new launch
export const MINT_B = "BBBBuV4wKPm5GHZ3dZ7y6a2tY2kbx6s9DW1sGQ8qEbbb"; // thin liquidity
export const MINT_C = "CCCCuV4wKPm5GHZ3dZ7y6a2tY2kbx6s9DW1sGQ8qEccc"; // older token, volume spike
const SOL = "So11111111111111111111111111111111111111112";

function pool(addr: string, base: string, quote: string, a: Record<string, unknown>) {
  return {
    id: `solana_${addr}`,
    type: "pool",
    attributes: { address: addr, name: "X / SOL", ...a },
    relationships: { base_token: { data: { id: `solana_${base}` } }, quote_token: { data: { id: `solana_${quote}` } }, dex: { data: { id: "raydium" } } },
  };
}
const token = (mint: string, symbol: string) => ({ id: `solana_${mint}`, type: "token", attributes: { address: mint, symbol, name: `${symbol} Token` } });

export const newPools = {
  data: [
    pool("PoolA111111111111111111111111111111111111111", MINT_A, SOL, {
      pool_created_at: hoursAgo(3), reserve_in_usd: "84000", fdv_usd: "910000",
      volume_usd: { h1: "52000", h24: "160000" }, transactions: { h1: { buys: 140, sells: 95, buyers: 88, sellers: 60 } },
      price_change_percentage: { h1: "12.5", h24: "40.1" },
    }),
    // SOL listed as base: the subject must be the quote side.
    pool("PoolB111111111111111111111111111111111111111", SOL, MINT_B, {
      pool_created_at: hoursAgo(5), reserve_in_usd: "4200",
      volume_usd: { h1: "9000", h24: "30000" }, transactions: { h1: { buys: 60, sells: 20, buyers: 40, sellers: 12 } },
    }),
  ],
  included: [token(MINT_A, "AAA"), token(MINT_B, "BBB")],
};

export const trendingPools = {
  data: [
    pool("PoolC111111111111111111111111111111111111111", MINT_C, SOL, {
      pool_created_at: hoursAgo(24 * 40), reserve_in_usd: "1250000",
      volume_usd: { h1: "410000", h24: "1900000" }, transactions: { h1: { buys: 900, sells: 700, buyers: 420, sellers: 300 } },
    }),
  ],
  included: [token(MINT_C, "CCC")],
};
