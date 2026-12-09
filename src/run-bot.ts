import { investigate } from "./agent.js";
import { Bot, toCard, type MemoCard } from "./bot.js";
import { CoinGecko } from "./coingecko.js";
import type { Config } from "./config.js";
import { fetchCandidates } from "./feeds.js";
import { saveMemo } from "./report.js";
import { runCycle, researchPrompt } from "./scout.js";
import { Store } from "./store.js";
import { TelegramClient, TelegramError } from "./telegram.js";

/** Plain-language names for research steps shown while /check runs. */
const STEP: Record<string, string> = {
  onchain_token: "Pool and liquidity",
  onchain_token_pools: "Pools",
  solana_mint_account: "Mint and freeze authority (on-chain)",
  solana_largest_accounts: "Largest accounts (on-chain)",
  onchain_top_holders: "Holder concentration",
  onchain_token_info: "Token info",
  onchain_pool_ohlcv: "Price history",
  onchain_pool_trades: "Recent trades",
  technical_signals: "Price signals",
  category_comparables: "Comparing with similar tokens",
};

export interface BotRunOptions {
  /** Also run the scout and broadcast approved memos. */
  scout: boolean;
  scoutIntervalSec: number;
  watchIntervalSec: number;
  dbPath?: string;
}

export async function runBot(cfg: Config, opts: BotRunOptions) {
  const token = process.env.TELEGRAM_BOT_TOKEN ?? "";
  const api = new TelegramClient(token);
  const cg = new CoinGecko(cfg);
  const store = new Store(opts.dbPath ?? process.env.ROOK_DB ?? "data/rook.db");
  const webUrl = process.env.ROOK_WEB_URL || undefined;
  const log = (l: string) => console.error(`[${new Date().toISOString()}] ${l}`);

  const research = async (prompt: string, mint: string, onStep?: (s: string) => void): Promise<MemoCard> => {
    const seen = new Set<string>();
    const r = await investigate(prompt, cfg, {
      onEvent: (e) => {
        if (e.type === "tool" && e.ok && STEP[e.name] && !seen.has(e.name)) {
          seen.add(e.name);
          onStep?.(STEP[e.name]);
        }
        if (e.type === "repair") onStep?.("Checking every figure against its source");
      },
    });
    saveMemo(mint, r);
    return toCard(mint, r);
  };

  const bot = new Bot({
    api,
    store,
    webUrl,
    log,
    research: (mint, onStep) => research(mint, mint, onStep),
    liquidity: async (mint) => {
      const r = await cg.onchainToken(mint);
      const v = Number((r.data as any)?.data?.attributes?.total_reserve_in_usd);
      return Number.isFinite(v) ? v : null;
    },
  });

  let stop = false;
  process.once("SIGINT", () => {
    stop = true;
    log("stopping…");
  });

  const every = (sec: number, fn: () => Promise<void>) => {
    const tick = async () => {
      if (stop) return;
      try {
        await fn();
      } catch (e) {
        log(`task failed: ${(e as Error).message}`);
      }
      if (!stop) setTimeout(tick, sec * 1000);
    };
    setTimeout(tick, 1000);
  };

  if (opts.scout) {
    every(Math.max(30, opts.scoutIntervalSec), async () => {
      await runCycle({
        store,
        fetch: () => fetchCandidates(cg),
        log,
        research: async (c, d) => {
          const card = await research(researchPrompt(c, d), c.mint);
          const sent = await bot.broadcast(card);
          log(`${card.symbol}: ${card.verdict ?? "no verdict"} · ${card.approved ? `sent to ${sent} chat(s)` : "held back by gate"}`);
          return { verdict: card.verdict, approved: card.approved, gateReasons: card.gateReasons, memoDir: "", issues: 0 };
        },
      });
    });
  }
  every(Math.max(300, opts.watchIntervalSec), async () => {
    const r = await bot.checkWatches();
    if (r.checked) log(`watchlist: checked ${r.checked} token(s), ${r.alerts} drain alert(s)`);
  });

  log(`Rook bot running${opts.scout ? " with scout" : ""}. Ctrl+C to stop.`);
  let offset = 0;
  while (!stop) {
    try {
      const updates = await api.updates(offset, 25);
      for (const u of updates) {
        offset = u.update_id + 1;
        // Handle each update without blocking polling: /check can take a minute.
        bot.handle(u).catch((e) => log(`update ${u.update_id} failed: ${(e as Error).message}`));
      }
    } catch (e) {
      const wait = e instanceof TelegramError && e.retryAfter ? e.retryAfter : 5;
      log(`polling error: ${(e as Error).message}; retrying in ${wait}s`);
      await new Promise((r) => setTimeout(r, wait * 1000));
    }
  }
  store.close();
}
