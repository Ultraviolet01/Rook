import { evaluate, formulaNumbers, formulaVars, parseFormula } from "./formula.js";
import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import type { CoinGecko } from "./coingecko.js";
import type { EvidenceLedger } from "./evidence.js";
import type { SolanaRpc } from "./solana.js";
import { round } from "./solana.js";
import { computeSignals, type Candle } from "./signals.js";

const MAX_RESULT_CHARS = 14_000;
const solAddress = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/, "not a base58 Solana address");

export interface ToolDeps {
  cg: CoinGecko;
  rpc: SolanaRpc;
  ledger: EvidenceLedger;
}

interface ToolDef<S extends z.ZodTypeAny> {
  name: string;
  description: string;
  schema: S;
  jsonSchema: Anthropic.Tool["input_schema"];
  run: (input: z.infer<S>, d: ToolDeps) => Promise<{ source: string; data: unknown }>;
}

function def<S extends z.ZodTypeAny>(t: ToolDef<S>) {
  return t;
}

const addressInput = {
  type: "object" as const,
  properties: { address: { type: "string", description: "Solana token mint address (base58)" } },
  required: ["address"],
  additionalProperties: false,
};
const poolInput = {
  type: "object" as const,
  properties: { pool: { type: "string", description: "Solana pool address (base58), from token pools" } },
  required: ["pool"],
  additionalProperties: false,
};

// --- slimmers keep tool results small and focused; the full response URL is kept as the source ---

function slimCoin(d: any) {
  const md = d?.market_data ?? {};
  return {
    id: d?.id, symbol: d?.symbol, name: d?.name, categories: d?.categories,
    platforms: d?.platforms, market_cap_rank: d?.market_cap_rank,
    price_usd: md.current_price?.usd, market_cap_usd: md.market_cap?.usd,
    fully_diluted_valuation_usd: md.fully_diluted_valuation?.usd, total_volume_usd: md.total_volume?.usd,
    price_change_pct_24h: md.price_change_percentage_24h, price_change_pct_7d: md.price_change_percentage_7d,
    price_change_pct_30d: md.price_change_percentage_30d, ath_usd: md.ath?.usd,
    ath_change_pct: md.ath_change_percentage?.usd, ath_date: md.ath_date?.usd,
    circulating_supply: md.circulating_supply, total_supply: md.total_supply, max_supply: md.max_supply,
    last_updated: d?.last_updated,
    links: {
      homepage: (d?.links?.homepage ?? []).filter(Boolean).slice(0, 2),
      twitter: d?.links?.twitter_screen_name || null,
      telegram: d?.links?.telegram_channel_identifier || null,
      github: (d?.links?.repos_url?.github ?? []).filter(Boolean).slice(0, 2),
    },
    community: d?.community_data ? {
      twitter_followers: d.community_data.twitter_followers ?? null,
      telegram_users: d.community_data.telegram_channel_user_count ?? null,
      reddit_subscribers: d.community_data.reddit_subscribers ?? null,
    } : null,
    watchlist_users: d?.watchlist_portfolio_users ?? null,
    sentiment_votes_up_pct: d?.sentiment_votes_up_percentage ?? null,
  };
}

function slimSearch(d: any) {
  return {
    coins: (d?.coins ?? []).slice(0, 8).map((c: any) => ({
      id: c.id, name: c.name, symbol: c.symbol, market_cap_rank: c.market_cap_rank,
    })),
  };
}

function slimChart(d: any) {
  const prices: [number, number][] = d?.prices ?? [];
  const vols: [number, number][] = d?.total_volumes ?? [];
  // Downsample to at most ~30 points so the model sees the shape without a huge payload.
  const step = Math.max(1, Math.ceil(prices.length / 30));
  return {
    prices_usd: prices.filter((_, i) => i % step === 0 || i === prices.length - 1)
      .map(([t, p]) => [new Date(t).toISOString().slice(0, 10), p]),
    volumes_usd: vols.filter((_, i) => i % step === 0 || i === vols.length - 1)
      .map(([t, v]) => [new Date(t).toISOString().slice(0, 10), v]),
  };
}

function slimPools(d: any) {
  return (d?.data ?? []).slice(0, 10).map((p: any) => ({
    pool: p.attributes?.address, name: p.attributes?.name, dex: p.relationships?.dex?.data?.id,
    created_at: p.attributes?.pool_created_at, reserve_usd: p.attributes?.reserve_in_usd,
    volume_usd_24h: p.attributes?.volume_usd?.h24, price_change_pct_24h: p.attributes?.price_change_percentage?.h24,
    transactions_24h: p.attributes?.transactions?.h24, base_token_price_usd: p.attributes?.base_token_price_usd,
    locked_liquidity_pct: p.attributes?.locked_liquidity_percentage ?? null,
    // CoinGecko gives these for the pool's base token; base_token says which token that is.
    market_cap_usd: p.attributes?.market_cap_usd ?? null, fdv_usd: p.attributes?.fdv_usd ?? null,
    base_token: p.relationships?.base_token?.data?.id ?? null,
  }));
}

/** Who is trading: concentration of buy volume and same-block buys (bundles). */
export function tradeClusters(trades: any[]) {
  const buys = trades.filter((t) => t.kind === "buy");
  const byWallet = new Map<string, number>();
  for (const t of buys) byWallet.set(t.tx_from_address, (byWallet.get(t.tx_from_address) ?? 0) + Number(t.volume_in_usd ?? 0));
  const total = [...byWallet.values()].reduce((a, b) => a + b, 0);
  const top = [...byWallet.values()].sort((a, b) => b - a);
  const share = (n: number) => (total > 0 ? round((top.slice(0, n).reduce((a, b) => a + b, 0) / total) * 100, 1) : null);
  const perBlock = new Map<number, Set<string>>();
  for (const t of buys) {
    const s = perBlock.get(t.block_number) ?? new Set<string>();
    s.add(t.tx_from_address);
    perBlock.set(t.block_number, s);
  }
  const bundled = [...perBlock.values()].filter((s) => s.size >= 3);
  return {
    unique_wallets: new Set(trades.map((t) => t.tx_from_address)).size,
    unique_buyers: byWallet.size,
    top1_buy_share_pct: share(1), top5_buy_share_pct: share(5),
    blocks_with_3plus_buyers: bundled.length,
    max_buyers_in_one_block: Math.max(0, ...[...perBlock.values()].map((s) => s.size)),
  };
}

function truncate(data: unknown): unknown {
  const s = JSON.stringify(data);
  if (s.length <= MAX_RESULT_CHARS) return data;
  return { truncated: true, note: `Result cut to ${MAX_RESULT_CHARS} chars`, partial_json: s.slice(0, MAX_RESULT_CHARS) };
}

/** Literal numbers a calculate formula may contain: unit conversions only. Every other number must come from the evidence. */
const CONSTANTS = new Set([1, 24, 60, 100, 1000, 365]);

/** Read a number from the evidence by reference, e.g. "E3.pools[0].reserve_usd". Numeric strings count. */
export function resolveRef(ledger: ToolDeps["ledger"], ref: string): number {
  const m = ref.match(/^(E\d+)(.*)$/);
  const ev = m ? ledger.get(m[1]) : undefined;
  if (!m || !ev) throw new Error(`unknown evidence id in ${ref}`);
  let cur: unknown = ev.data;
  for (const [, key, idx] of m[2].matchAll(/\.([A-Za-z0-9_]+)|\[(\d+)\]/g)) {
    if (cur === null || typeof cur !== "object") throw new Error(`${ref}: nothing at that path`);
    cur = key !== undefined ? (cur as Record<string, unknown>)[key] : (cur as unknown[])[Number(idx)];
  }
  const n = typeof cur === "number" ? cur : typeof cur === "string" && cur.trim() !== "" ? Number(cur) : NaN;
  if (!Number.isFinite(n)) throw new Error(`${ref} is not a number in the evidence`);
  return n;
}

export const TOOLS = [
  def({
    name: "coingecko_search",
    description: "Search CoinGecko for a coin by name, ticker or keyword. Returns CoinGecko coin ids. Use it when the user gives a ticker or name instead of a mint address.",
    schema: z.object({ query: z.string().min(1).max(80) }),
    jsonSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"], additionalProperties: false },
    run: async ({ query }, d) => { const r = await d.cg.search(query); return { source: r.url, data: slimSearch(r.data) }; },
  }),
  def({
    name: "coingecko_coin",
    description: "Market data for a listed coin by CoinGecko id: price, market cap, FDV, volume, 24h/7d/30d change, ATH, supply, categories and contract addresses (platforms.solana is the mint).",
    schema: z.object({ id: z.string().min(1).max(100) }),
    jsonSchema: { type: "object", properties: { id: { type: "string", description: "CoinGecko coin id, e.g. 'jupiter-exchange-solana'" } }, required: ["id"], additionalProperties: false },
    run: async ({ id }, d) => { const r = await d.cg.coin(id); return { source: r.url, data: slimCoin(r.data) }; },
  }),
  def({
    name: "coingecko_price_history",
    description: "Daily USD price and volume history for a listed coin (CoinGecko id), downsampled to ~30 points.",
    schema: z.object({ id: z.string().min(1).max(100), days: z.number().int().min(1).max(365) }),
    jsonSchema: { type: "object", properties: { id: { type: "string" }, days: { type: "integer", description: "Number of days, 1 to 365" } }, required: ["id", "days"], additionalProperties: false },
    run: async ({ id, days }, d) => { const r = await d.cg.coinMarketChart(id, days); return { source: r.url, data: slimChart(r.data) }; },
  }),
  def({
    name: "onchain_token",
    description: "CoinGecko on-chain (GeckoTerminal) data for any Solana token by mint, listed or not: on-chain price, FDV, market cap, 24h volume, total reserve and top pools.",
    schema: z.object({ address: solAddress }),
    jsonSchema: addressInput,
    run: async ({ address }, d) => { const r = await d.cg.onchainToken(address); return { source: r.url, data: (r.data as any)?.data?.attributes ?? r.data }; },
  }),
  def({
    name: "onchain_token_info",
    description: "Token metadata and security from CoinGecko: mint/freeze authority, GT score, holder count and distribution, socials, description.",
    schema: z.object({ address: solAddress }),
    jsonSchema: addressInput,
    run: async ({ address }, d) => { const r = await d.cg.onchainTokenInfo(address); return { source: r.url, data: (r.data as any)?.data?.attributes ?? r.data }; },
  }),
  def({
    name: "onchain_token_pools",
    description: "Top 10 DEX pools for a Solana token: DEX, pool age, liquidity (reserve_usd), 24h volume, transactions and locked_liquidity_pct (share of LP locked or burned; null = unknown).",
    schema: z.object({ address: solAddress }),
    jsonSchema: addressInput,
    run: async ({ address }, d) => {
      const r = await d.cg.onchainTokenPools(address);
      const pools = slimPools(r.data);
      // The list omits the LP lock share; read it for the top pool from the pool endpoint.
      if (pools[0]?.pool) {
        try {
          const p = await d.cg.onchainPool(pools[0].pool);
          pools[0].locked_liquidity_pct = (p.data as any)?.data?.attributes?.locked_liquidity_percentage ?? null;
        } catch { /* keep null = unknown */ }
      }
      return { source: r.url, data: pools };
    },
  }),
  def({
    name: "onchain_top_holders",
    description: "Top holder wallets for a Solana token from CoinGecko, with labels where known. Needs a paid (Analyst) plan.",
    schema: z.object({ address: solAddress }),
    jsonSchema: addressInput,
    run: async ({ address }, d) => { const r = await d.cg.onchainTopHolders(address); return { source: r.url, data: (r.data as any)?.data?.attributes ?? r.data }; },
  }),
  def({
    name: "onchain_pool_ohlcv",
    description: "Daily OHLCV candles for one pool (last 30 days). Use the top pool from onchain_token_pools.",
    schema: z.object({ pool: solAddress }),
    jsonSchema: poolInput,
    run: async ({ pool }, d) => {
      const r = await d.cg.onchainPoolOhlcv(pool, "day", 30);
      const list: number[][] = (r.data as any)?.data?.attributes?.ohlcv_list ?? [];
      return {
        source: r.url,
        data: { columns: ["date", "open", "high", "low", "close", "volume_usd"], rows: list.map(([t, ...rest]) => [new Date(t * 1000).toISOString().slice(0, 10), ...rest]) },
      };
    },
  }),
  def({
    name: "technical_signals",
    description: "Technical signals computed in code from a pool's candles: trend vs 7/20-bar averages, change over 1/7/all bars, distance from high and low, volatility, max drawdown and volume trend. Uses daily candles, or hourly ones when the pool is under a week old. Cite these instead of reading charts yourself.",
    schema: z.object({ pool: solAddress }),
    jsonSchema: poolInput,
    run: async ({ pool }, d) => {
      let r = await d.cg.onchainPoolOhlcv(pool, "day", 30);
      let tf: "day" | "hour" = "day";
      let list: Candle[] = (r.data as any)?.data?.attributes?.ohlcv_list ?? [];
      if (list.length < 7) {
        r = await d.cg.onchainPoolOhlcv(pool, "hour", 72);
        tf = "hour";
        list = (r.data as any)?.data?.attributes?.ohlcv_list ?? [];
      }
      const s = computeSignals(list, tf);
      if (!s) throw new Error("not enough candles to compute signals");
      return { source: r.url, data: s };
    },
  }),
  def({
    name: "find_categories",
    description: "Find CoinGecko category ids matching a word (e.g. 'meme', 'ai', 'depin', 'solana'). Use the token's description, name or listed categories to choose the query.",
    schema: z.object({ query: z.string().min(2).max(40) }),
    jsonSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"], additionalProperties: false },
    run: async ({ query }, d) => {
      const r = await d.cg.categoriesList();
      const q = query.toLowerCase();
      const hits = ((r.data as any[]) ?? []).filter((c) => `${c.category_id} ${c.name}`.toLowerCase().includes(q)).slice(0, 15);
      return { source: r.url, data: { query, matches: hits.map((c) => ({ id: c.category_id, name: c.name })) } };
    },
  }),
  def({
    name: "category_comparables",
    description: "Narrative context and comparables for a CoinGecko category id: the category's market cap, 24h change and volume, plus its top 10 coins by market cap with price, market cap, volume and 24h/7d change.",
    schema: z.object({ category_id: z.string().min(1).max(100) }),
    jsonSchema: { type: "object", properties: { category_id: { type: "string", description: "From find_categories, e.g. 'solana-meme-coins'" } }, required: ["category_id"], additionalProperties: false },
    run: async ({ category_id }, d) => {
      const [cats, mk] = await Promise.all([d.cg.categories(), d.cg.marketsByCategory(category_id, 10)]);
      const cat = ((cats.data as any[]) ?? []).find((c) => c.id === category_id);
      return {
        source: `${mk.url} + ${cats.url}`,
        data: {
          category: cat ? { id: cat.id, name: cat.name, market_cap_usd: cat.market_cap, market_cap_change_pct_24h: cat.market_cap_change_24h, volume_usd_24h: cat.volume_24h } : { id: category_id, note: "category stats not found" },
          comparables: ((mk.data as any[]) ?? []).map((c) => ({
            id: c.id, symbol: c.symbol, name: c.name, price_usd: c.current_price, market_cap_usd: c.market_cap, fdv_usd: c.fully_diluted_valuation,
            volume_usd_24h: c.total_volume, change_pct_24h: c.price_change_percentage_24h_in_currency ?? c.price_change_percentage_24h, change_pct_7d: c.price_change_percentage_7d_in_currency,
          })),
        },
      };
    },
  }),
  def({
    name: "onchain_pool_trades",
    description: "Recent trades (up to 300) in one pool: buy/sell counts and USD volume, plus clustering: unique wallets, top wallets' share of buy volume, and buys packed into the same block (a bundle sign).",
    schema: z.object({ pool: solAddress }),
    jsonSchema: poolInput,
    run: async ({ pool }, d) => {
      const r = await d.cg.onchainPoolTrades(pool);
      const trades = ((r.data as any)?.data ?? []).map((t: any) => t.attributes);
      const sum = (k: string) => round(trades.filter((t: any) => t.kind === k).reduce((s: number, t: any) => s + Number(t.volume_in_usd ?? 0), 0), 2);
      return {
        source: r.url,
        data: {
          trades_sampled: trades.length,
          first_trade_at: trades.at(-1)?.block_timestamp, last_trade_at: trades[0]?.block_timestamp,
          buys: trades.filter((t: any) => t.kind === "buy").length, sells: trades.filter((t: any) => t.kind === "sell").length,
          buy_volume_usd: sum("buy"), sell_volume_usd: sum("sell"),
          clustering: tradeClusters(trades),
        },
      };
    },
  }),
  def({
    name: "solana_mint_account",
    description: "Read the token's mint account straight from Solana RPC: mint authority, freeze authority, supply, decimals, token program and Token-2022 extensions. Use this to independently verify CoinGecko's security fields.",
    schema: z.object({ address: solAddress }),
    jsonSchema: addressInput,
    run: async ({ address }, d) => { const data = await d.rpc.mint(address); return { source: `${d.rpc.url} getAccountInfo(${address})`, data }; },
  }),
  def({
    name: "solana_largest_accounts",
    description: "Top 20 token accounts for a mint from Solana RPC, with % of supply and the top-10 concentration. Accounts can be pools or exchanges, not individuals.",
    schema: z.object({ address: solAddress }),
    jsonSchema: addressInput,
    run: async ({ address }, d) => {
      const mint = await d.rpc.mint(address);
      const largest = await d.rpc.largestAccounts(address, mint.supply);
      return { source: `${d.rpc.url} getTokenLargestAccounts(${address})`, data: { supply: mint.supply, ...largest } };
    },
  }),
  def({
    name: "solana_holder_breakdown",
    description: "Holder concentration with pools taken out: every token account of the mint (or, if the RPC won't list them, the 20 largest, marked as an estimate) resolved to its owner and sorted into wallets, Pump.fun bonding curves, PumpSwap and other DEX pools, and unclassified accounts. Gives the top 10 wallets' share of supply, whether that covers all holders, the supply held by pools and curves (a token balance, not locked or withdrawable liquidity) and the supply that couldn't be classified.",
    schema: z.object({ address: solAddress }),
    jsonSchema: addressInput,
    run: async ({ address }, d) => {
      const b = await d.rpc.holderBreakdown(address);
      return { source: `${d.rpc.url} getTokenLargestAccounts(${address}) + getMultipleAccounts (owners)`, data: b };
    },
  }),
  def({
    name: "deployer_profile",
    description: "Who launched the token: the developer wallet CoinGecko records, its share of supply, launchpad graduation, honeypot flag, and from Solana RPC the wallet's SOL balance, how many transactions it has and when its oldest one in the last 1000 was. A brand-new or very busy launcher wallet is a risk sign.",
    schema: z.object({ address: solAddress }),
    jsonSchema: addressInput,
    run: async ({ address }, d) => {
      const r = await d.cg.onchainTokenInfo(address);
      const a = (r.data as any)?.data?.attributes ?? {};
      const dev: string | null = a.developer_address ?? null;
      const base = {
        developer_address: dev, developer_holding_pct: a.developer_holding_percentage ?? null,
        launchpad: a.launchpad_details ?? null, is_honeypot: a.is_honeypot ?? null,
        socials: { websites: a.websites ?? [], twitter: a.twitter_handle ?? null, telegram: a.telegram_handle ?? null, discord: a.discord_url ?? null },
      };
      if (!dev) return { source: r.url, data: { ...base, note: "CoinGecko records no developer wallet" } };
      // Public RPCs often refuse 1000-signature pages; fall back to 200, and keep the CoinGecko facts if both fail.
      let sigs: { blockTime: number | null }[] = [];
      let limit = 1000;
      try { sigs = await d.rpc.signatures(dev, 1000); } catch {
        limit = 200;
        try { sigs = await d.rpc.signatures(dev, 200); } catch (e) {
          return { source: r.url, data: { ...base, note: `wallet history unavailable from Solana RPC (${(e as Error).message.slice(0, 80)})` } };
        }
      }
      const sol = await d.rpc.solBalance(dev).catch(() => null);
      const times = sigs.map((s) => s.blockTime).filter((t): t is number => typeof t === "number");
      const oldest = times.length ? Math.min(...times) : null;
      return {
        source: `${r.url} + ${d.rpc.url} getSignaturesForAddress(${dev})`,
        data: {
          ...base, developer_sol_balance: sol,
          developer_tx_count: sigs.length,
          developer_tx_count_is_capped: sigs.length >= limit, // true: the wallet has at least this many transactions
          developer_oldest_tx_seen: oldest ? new Date(oldest * 1000).toISOString() : null,
          developer_wallet_age_days_at_least: oldest ? round((Date.now() / 1000 - oldest) / 86400, 1) : null,
        },
      };
    },
  }),
  def({
    name: "calculate",
    description: "Compute a derived figure (ratio, percentage, difference) from values already in the evidence. You name each input by its evidence field (e.g. E3.pools[0].reserve_usd); Rook reads the value itself, so the inputs can't be typed in. Recorded as evidence. Always use this instead of mental arithmetic.",
    schema: z.object({
      formula: z.string().min(1).max(200),
      label: z.string().min(1).max(120),
      operands: z.array(z.object({ name: z.string().regex(/^[a-h]$/), ref: z.string().regex(/^E\d+(\.[A-Za-z0-9_]+|\[\d+\])+$/).max(160) })).min(1).max(8),
    }),
    jsonSchema: {
      type: "object",
      properties: {
        formula: { type: "string", description: "Arithmetic over operand names a-h, e.g. '(a / b) * 100'. The only literal numbers allowed are 1, 24, 60, 100, 1000 and 365 (unit conversions)." },
        label: { type: "string", description: "What the result means, e.g. 'liquidity as % of market cap'" },
        operands: {
          type: "array",
          description: "Each operand names one field in the evidence, e.g. {name:'a', ref:'E5.pools[0].reserve_usd'}",
          items: { type: "object", properties: { name: { type: "string", description: "a to h" }, ref: { type: "string", description: "E<id> then a field path, e.g. E3.market_data.market_cap" } }, required: ["name", "ref"], additionalProperties: false },
        },
      },
      required: ["formula", "label", "operands"],
      additionalProperties: false,
    },
    run: async ({ formula, label, operands }, d) => {
      const values: Record<string, number> = {};
      for (const o of operands) {
        if (o.name in values) throw new Error(`operand ${o.name} given twice`);
        values[o.name] = resolveRef(d.ledger, o.ref);
      }
      // One grammar for computing and for checking: parse once (numbers, operands a-h, + - * / and brackets),
      // then evaluate the tree. No string is ever turned into code.
      const tree = parseFormula(formula);
      for (const n of formulaVars(tree)) {
        if (!/^[a-h]$/.test(n)) throw new Error(`unknown name ${n} in formula; operands are a to h`);
        if (!(n in values)) throw new Error(`formula uses ${n} but no operand ${n} was given`);
      }
      for (const lit of formulaNumbers(tree))
        if (!CONSTANTS.has(Number(lit))) throw new Error(`the number ${lit} isn't allowed in a formula; reference it from the evidence as an operand`);
      const result = evaluate(tree, values);
      if (!Number.isFinite(result)) throw new Error("formula did not produce a finite number");
      const inputs = operands.map((o) => ({ name: o.name, ref: o.ref, value: values[o.name] }));
      return { source: `calculate(${formula}) with ${operands.map((o) => `${o.name}=${o.ref}`).join(", ")}`, data: { label, formula, inputs, result } };
    },
  }),
];

export const toolDefinitions: Anthropic.Tool[] = TOOLS.map((t) => ({
  name: t.name,
  description: t.description,
  input_schema: t.jsonSchema,
  strict: true,
}));

/** Run one tool call. Errors come back as text so the model can adapt (e.g. a paid endpoint on a demo key). */
export async function runTool(name: string, input: unknown, deps: ToolDeps): Promise<{ content: string; isError: boolean }> {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) return { content: `Unknown tool ${name}`, isError: true };
  const parsed = tool.schema.safeParse(input);
  if (!parsed.success) return { content: `Invalid input: ${parsed.error.message}`, isError: true };
  try {
    const { source, data } = await (tool.run as (i: unknown, d: ToolDeps) => Promise<{ source: string; data: unknown }>)(parsed.data, deps);
    const ev = deps.ledger.add(name, source, data);
    return { content: JSON.stringify({ evidence_id: ev.id, source, data: truncate(data) }), isError: false };
  } catch (err) {
    return { content: `Tool failed: ${(err as Error).message}`, isError: true };
  }
}
