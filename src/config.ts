import "dotenv/config";

export interface Config {
  coingeckoKey: string;
  coingeckoBase: string;
  coingeckoHeader: string;
  solanaRpc: string;
  anchorRpc: string;
  anchorKeypairPath: string;
  model: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const plan = (env.COINGECKO_PLAN ?? "pro").trim().toLowerCase();
  const isDemo = plan === "demo";
  return {
    coingeckoKey: env.COINGECKO_API_KEY ?? "",
    coingeckoBase: isDemo ? "https://api.coingecko.com/api/v3" : "https://pro-api.coingecko.com/api/v3",
    coingeckoHeader: isDemo ? "x-cg-demo-api-key" : "x-cg-pro-api-key",
    solanaRpc: env.SOLANA_RPC_URL ?? "https://api.mainnet-beta.solana.com",
    anchorRpc: env.ANCHOR_RPC_URL ?? "https://api.devnet.solana.com",
    anchorKeypairPath: env.ANCHOR_KEYPAIR_PATH ?? "./anchor.keypair.json",
    model: env.ROOK_MODEL ?? "claude-haiku-5-5",
  };
}
