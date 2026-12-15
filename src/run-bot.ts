import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { investigate } from "./agent.js";
import { AiGuard, AiUnavailable } from "./ai-guard.js";
import { anchorHash, explorerUrl, loadKeypair, verifyAnchor } from "./anchor.js";
import { Bot, checksCard, checksReceipt, COMMANDS, toCard, type MemoCard } from "./bot.js";
import { CoinGecko } from "./coingecko.js";
import type { Config } from "./config.js";
import { fetchCandidates } from "./feeds.js";
import { memoHash, saveMemo } from "./report.js";
import { SolanaRpc } from "./solana.js";
import { createWeb } from "./web.js";
import { cached } from "./overview.js";
import { analyzeWallet } from "./wallet.js";
import { costBasis, summarize } from "./pnl.js";
import { autoResearchGuards, runCycle, researchPrompt } from "./scout.js";
import { Store } from "./store.js";
import { TelegramClient, TelegramError } from "./telegram.js";

/** Plain-language names for research steps shown while /check runs. */
const STEP: Record<string, string> = {
  onchain_token: "Pool and liquidity",
  onchain_token_pools: "Pools",
  solana_mint_account: "Mint and freeze authority (on-chain)",
  solana_largest_accounts: "Largest accounts (on-chain)",
  solana_holder_breakdown: "Holder breakdown (on-chain)",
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
  api.setCommands(COMMANDS.map(([command, , description]) => ({ command, description: description.replace(/&lt;|&gt;/g, "") })))
    .catch((e) => log(`setMyCommands failed: ${(e as Error).message}`));
  const cg = new CoinGecko(cfg);
  const store = new Store(opts.dbPath ?? process.env.ROOK_DB ?? "data/rook.db");
  const webUrl = process.env.ROOK_WEB_URL || undefined;
  const log = (l: string) => console.error(`[${new Date().toISOString()}] ${l}`);

  const rpc = new SolanaRpc(cfg.solanaRpc);
  // Anchor every approved memo when a funded keypair is present (devnet by default). ROOK_ANCHOR=off disables it.
  const anchorOn = process.env.ROOK_ANCHOR !== "off" && existsSync(cfg.anchorKeypairPath);
  const payer = anchorOn ? await loadKeypair(cfg.anchorKeypairPath) : null;

  // If Claude can't serve requests (no credit, bad key, overload), AI research pauses; nothing else stops.
  const ai = new AiGuard(Date.now, log);
  // Operational errors (Claude, CoinGecko, RPC, Telegram) are handled where they happen. Anything that still
  // escapes is a bug: the process may be in a bad state, so log it, close the database cleanly and exit with an
  // error. The platform restarts the app (Fly restart policy "always"); state lives in SQLite, so it resumes.
  const fatal = (what: string) => (e: unknown) => {
    log(`fatal ${what}: ${(e as Error)?.stack ?? e}; shutting down for a clean restart`);
    stop = true;
    try { store.close(); } catch {}
    setTimeout(() => process.exit(1), 200).unref();
  };
  process.on("uncaughtException", fatal("uncaught exception"));
  process.on("unhandledRejection", fatal("unhandled rejection"));

  const research = async (prompt: string, mint: string, onStep?: (s: string) => void, record = true, trigger = "check"): Promise<MemoCard> => {
    // Scout runs are recorded by runCycle; /check runs are recorded here.
    const runId = record ? store.startRun(mint, trigger, new Date().toISOString()) : null;
    const seen = new Set<string>();
    let r: Awaited<ReturnType<typeof investigate>>;
    try {
      r = await ai.run(() => investigate(prompt, cfg, {
      onEvent: (e) => {
        if (e.type === "tool" && e.ok && STEP[e.name] && !seen.has(e.name)) {
          seen.add(e.name);
          onStep?.(STEP[e.name]);
        }
        if (e.type === "repair") onStep?.("Checking every figure against its source");
      },
    }));
    } catch (e) {
      // An AI outage (no credit, bad key, rate limit) isn't a finding about the token: store it as paused, not failed.
      if (runId !== null) store.finishRun(runId, new Date().toISOString(), { status: e instanceof AiUnavailable ? "paused" : "failed", error: (e as Error).message });
      throw e;
    }
    const { dir, report, evidence } = saveMemo(mint, r);
    const card = toCard(mint, r, basename(dir));
    if (payer && card.approved) {
      try {
        const hash = memoHash(report, evidence);
        const signature = await anchorHash(hash, cfg.anchorRpc, payer);
        writeFileSync(join(dir, "anchor.json"), JSON.stringify({ signature, hash, rpc: cfg.anchorRpc, signer: payer.publicKey.toBase58() }, null, 2));
        card.anchored = true;
      } catch (e) {
        log(`anchoring ${mint} failed: ${(e as Error).message}`); // the memo is still sent, just without the proof line
      }
    }
    if (runId !== null) store.finishRun(runId, new Date().toISOString(), { status: "done", verdict: card.verdict, approved: card.approved, gateReasons: card.gateReasons, memoDir: dir, issues: r.issues.length, calledAt: card.calledAt });
    return card;
  };

  // Wallet analytics are cached for a minute: they price the whole wallet.
  const basisFor = cached(10 * 60_000, async (owner) => costBasis(owner, await analyzeWallet(owner, { rpc, cg, verdicts: (m) => store.latestVerdicts(m) }), { rpc, cg }));
  const analyze = cached(60_000, async (owner) => {
    const a = await analyzeWallet(owner, { rpc, cg, verdicts: (m) => store.latestVerdicts(m) });
    const basis = await basisFor(owner).catch(() => new Map());
    for (const h of a.holdings) { const b = basis.get(h.mint); if (b) h.cost = b; }
    a.pnl = summarize(a, basis);
    return a;
  });

  const bot = new Bot({
    api,
    store,
    webUrl,
    log,
    research: (mint, onStep) => research(mint, mint, onStep),
    holding: (owner, mint) => rpc.holding(owner, mint),
    analyze: (owner) => analyze(owner),
    liquidity: async (mint) => {
      // Same measure as the memo: summed pool liquidity, so the drain baseline and the card agree.
      const r = await cg.onchainTokenPools(mint);
      const pools: any[] = (r.data as any)?.data ?? [];
      const vals = pools.slice(0, 10).map((p) => Number(p?.attributes?.reserve_in_usd)).filter(Number.isFinite);
      return vals.length ? vals.reduce((a, b) => a + b, 0) : null;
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
        // Claude only runs on tokens that could become alerts; the rest wait for a user's Research tap.
        ...autoResearchGuards(cg, rpc, ai),
        research: async (c, d) => {
          const card = await research(researchPrompt(c, d), c.mint, undefined, false);
          const sent = await bot.broadcast(card);
          log(`${card.symbol}: ${card.verdict ?? "no verdict"} · ${card.approved ? `sent to ${sent} chat(s)` : "held back by gate"}`);
          return { verdict: card.verdict, approved: card.approved, gateReasons: card.gateReasons, memoDir: card.memoId ? join("memos", card.memoId) : "", issues: 0, calledAt: card.calledAt };
        },
        // Claude is down: the token cleared triage and every safety check, so the alert goes out now, without a memo.
        alertWithoutMemo: async (c, _d, ledger) => {
          const card = checksCard(c.mint, ledger, c.symbol);
          if (payer && card.approved) {
            try {
              const receipt = checksReceipt(card);
              const hash = createHash("sha256").update(receipt).digest("hex");
              const dir = join("memos", `${c.mint.replace(/[^A-Za-z0-9]+/g, "-").slice(0, 48)}-${new Date().toISOString().replace(/[:.]/g, "-")}-checks`);
              mkdirSync(dir, { recursive: true });
              writeFileSync(join(dir, "receipt.json"), receipt);
              writeFileSync(join(dir, "evidence.json"), JSON.stringify(ledger.all(), null, 2));
              const signature = await anchorHash(hash, cfg.anchorRpc, payer);
              writeFileSync(join(dir, "anchor.json"), JSON.stringify({ signature, hash, rpc: cfg.anchorRpc, signer: payer.publicKey.toBase58() }, null, 2));
              card.anchored = true;
              card.proofUrl = explorerUrl(signature, cfg.anchorRpc);
            } catch (e) {
              log(`anchoring checks for ${c.mint} failed: ${(e as Error).message}`);
            }
          }
          const sent = await bot.broadcast(card);
          log(`${card.symbol}: ${card.verdict} on the safety checks, AI memo pending · ${card.approved ? `sent to ${sent} chat(s)` : "held back"}`);
          return { verdict: card.verdict, approved: card.approved, gateReasons: card.gateReasons, memoDir: "", issues: 0, calledAt: card.calledAt };
        },
      });
    });
  }
  every(Math.max(300, opts.watchIntervalSec), async () => {
    const r = await bot.checkWatches();
    if (r.checked) log(`watchlist: checked ${r.checked} token(s), ${r.alerts} drain alert(s)`);
  });

  if (webUrl) {
    const port = Number(process.env.PORT ?? 8787);
    createWeb({
      store,
      origin: webUrl,
      botUrl: process.env.ROOK_BOT_URL || undefined,
      onWalletLinked: (chat, address) => bot.walletLinked(chat, address),
      verifyAnchor,
      analyze: (owner) => analyze(owner),
      cg,
      research: (mint, onStep, trigger) => research(mint, mint, onStep, true, trigger),
    }).listen(port, () => log(`web app on :${port} (public URL ${webUrl})`));
  } else {
    log("ROOK_WEB_URL is empty: wallet connect and memo pages are off");
  }
  log(`anchoring ${payer ? `on (${cfg.anchorRpc})` : "off (no keypair; run rook keygen)"}`);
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
