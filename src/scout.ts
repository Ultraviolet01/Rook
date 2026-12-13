import { investigate } from "./agent.js";
import { AiGuard } from "./ai-guard.js";
import type { EvidenceLedger } from "./evidence.js";
import { prescreen } from "./prescreen.js";
import { SolanaRpc } from "./solana.js";
import { CoinGecko } from "./coingecko.js";
import type { Config } from "./config.js";
import { fetchCandidates, type Candidate } from "./feeds.js";
import { saveMemo } from "./report.js";
import { MEMO_PENDING, Store } from "./store.js";
import { DEFAULT_RULES, triage, type Decision, type Trigger, type TriageRules } from "./triage.js";

export interface CycleDeps {
  store: Store;
  fetch: () => Promise<{ candidates: Candidate[]; errors: string[] }>;
  research?: (c: Candidate, d: Decision) => Promise<ResearchOutcome>;
  /**
   * Safety checks without AI, run before research. When they show the token can't become an alert,
   * Claude isn't called: the token waits for a user to press Research.
   */
  prescreen?: (c: Candidate) => Promise<{ ok: boolean; reasons: string[]; retryMinutes: number; ledger?: EvidenceLedger }>;
  /** Why AI research is paused right now (e.g. no Claude credit), or null. Triage and pre-screen still run. */
  aiPaused?: () => string | null;
  /**
   * While AI research is paused, sends the alert from the pre-screen's evidence alone, with the AI memo pending.
   * Only tokens that cleared triage and every safety check get here; the memo is written once Claude answers.
   */
  alertWithoutMemo?: (c: Candidate, d: Decision, ledger: EvidenceLedger) => Promise<ResearchOutcome>;
  rules?: TriageRules;
  now?: () => number;
  log?: (line: string) => void;
}

/** Marks a token that passed triage but failed the pre-screen, so Claude wasn't run on it. */
export const ON_DEMAND = "no AI research: it couldn't become an alert, press Research to run it anyway";

/** A pre-screen that threw (a data source was down) is retried soon: an outage isn't a safety finding. */
const PRESCREEN_ERROR_RETRY_MIN = 10;

/** Decision reasons for a token that cleared the safety checks while AI research was paused. */
export const ALERTED_NO_MEMO = "AI research paused: alerted on the safety checks, AI memo pending";
export const MEMO_FOLLOW_UP = "writing the AI memo for an alert sent while AI research was paused";
/** How long an alert sent without a memo still gets its memo once Claude is back. */
const MEMO_BACKLOG_HOURS = 24;

export interface ResearchOutcome {
  verdict: string | null;
  approved: boolean;
  gateReasons: string[];
  memoDir: string;
  issues: number;
}

export interface CycleResult {
  decisions: Decision[];
  errors: string[];
  researched: { mint: string; verdict: string | null; approved: boolean; memoDir?: string; error?: string }[];
}

/** One watch → triage → (research) cycle. Every sighting and decision is stored with its reasons. */
export async function runCycle(d: CycleDeps): Promise<CycleResult> {
  const now = d.now ?? Date.now;
  const log = d.log ?? (() => {});
  const rules = d.rules ?? DEFAULT_RULES;
  const at = new Date(now()).toISOString();

  const { candidates, errors } = await d.fetch();
  for (const e of errors) log(`feed error: ${e}`);
  for (const c of candidates) d.store.recordSighting(c, at);

  const decisions = triage(candidates, rules, {
    hoursSinceResearch: (m) => d.store.hoursSinceResearch(m, now()),
    researchedLastHour: d.store.researchedSince(new Date(now() - 3_600_000).toISOString()),
  });
  // Evidence of tokens that passed the safety checks, so they can still be alerted if Claude is down.
  const screened = new Map<string, EvidenceLedger>();
  const researched: CycleResult["researched"] = [];
  const iso = () => new Date(now()).toISOString();
  /** Alert from the safety checks alone. Returns false when it can't (no evidence, or sending failed). */
  const alertNoMemo = async (dec: Decision, runId?: number): Promise<boolean> => {
    const c = dec.candidate;
    const ledger = screened.get(c.mint);
    if (!d.alertWithoutMemo || !ledger) return false;
    const id = runId ?? d.store.startRun(c.mint, dec.trigger, iso());
    try {
      const r = await d.alertWithoutMemo(c, dec, ledger);
      d.store.finishRun(id, iso(), { status: "done", ...r, gateReasons: [MEMO_PENDING, ...r.gateReasons], memoDir: r.memoDir || undefined });
      researched.push({ mint: c.mint, verdict: r.verdict, approved: r.approved });
      log(`  ${c.symbol}: ${r.verdict ?? "no verdict"} on the safety checks, AI memo pending`);
      return true;
    } catch (e) {
      log(`  ${c.symbol}: alert without memo failed: ${(e as Error).message}`);
      if (runId === undefined) d.store.dropRun(id);
      return false;
    }
  };

  if (d.research && d.prescreen) {
    for (const [i, dec] of decisions.entries()) {
      if (!dec.selected) continue;
      // Screened out recently: wait the time that screen asked for before checking again. A confirmed problem
      // waits hours; a check that couldn't run (RPC or CoinGecko didn't answer) is retried within minutes.
      const prev = d.store.db.prepare("SELECT at, reasons FROM decisions WHERE mint = ? AND reasons LIKE '%re-check after %' ORDER BY at DESC LIMIT 1").get(dec.candidate.mint) as { at: string; reasons: string } | undefined;
      const wait = prev ? Number(/re-check after (\d+) min/.exec(prev.reasons)?.[1] ?? 0) * 60_000 : 0;
      if (prev && now() - Date.parse(prev.at) < wait) {
        const mins = Math.ceil((wait - (now() - Date.parse(prev.at))) / 60_000);
        decisions[i] = { ...dec, selected: false, reasons: [`screened ${Math.round((now() - Date.parse(prev.at)) / 60_000)} min ago, next check in ${mins} min`, ON_DEMAND] };
        continue;
      }
      try {
        const p = await d.prescreen(dec.candidate);
        if (p.ok) {
          if (p.ledger) screened.set(dec.candidate.mint, p.ledger);
          continue;
        }
        decisions[i] = { ...dec, selected: false, reasons: [...p.reasons.map((r) => `safety check: ${r}`), `re-check after ${p.retryMinutes} min`, ON_DEMAND] };
        log(`  ${dec.candidate.symbol}: can't become an alert (${p.reasons.join("; ")}), left for on-demand research`);
      } catch (e) {
        decisions[i] = { ...dec, selected: false, reasons: [`safety check didn't run: ${(e as Error).message}`, `re-check after ${PRESCREEN_ERROR_RETRY_MIN} min`, ON_DEMAND] };
      }
    }
  }
  const pause = d.aiPaused?.() ?? null;
  if (pause) {
    // Claude can't write memos right now. A token that cleared triage and every safety check is still alerted,
    // with its memo pending; one that can't be (no evidence kept) waits for AI research.
    for (const [i, dec] of decisions.entries()) {
      if (!dec.selected) continue;
      decisions[i] = (await alertNoMemo(dec))
        ? { ...dec, reasons: [...dec.reasons, ALERTED_NO_MEMO] }
        : { ...dec, selected: false, reasons: [...dec.reasons, `AI research paused: ${pause}`] };
    }
    log(`scout: AI research paused (${pause}); triage and safety checks still ran, alerts go out with the memo pending`);
  }
  for (const dec of decisions) d.store.recordDecision(dec, at);
  log(`scout: ${candidates.length} token(s) seen, ${decisions.filter((x) => x.selected).length} picked for research`);

  if (d.research && !pause) {
    // Memos owed for alerts sent while Claude was down, within what's left of the hourly research budget.
    const room = rules.maxResearchPerHour - d.store.researchedSince(new Date(now() - 3_600_000).toISOString()) - decisions.filter((x) => x.selected).length;
    for (const b of d.store.memoBacklog(new Date(now() - MEMO_BACKLOG_HOURS * 3_600_000).toISOString(), room)) {
      const seen = d.store.lastSeen(b.mint);
      if (!seen) continue;
      const dec: Decision = { candidate: seen.candidate, trigger: b.trigger as Trigger | null, passed: true, score: 0, reasons: seen.reasons.length ? seen.reasons : [MEMO_FOLLOW_UP], selected: true };
      const runId = d.store.startRun(b.mint, b.trigger, iso());
      try {
        log(`writing the AI memo for ${seen.candidate.symbol} (${b.mint}), alerted while AI research was paused`);
        const r = await d.research(seen.candidate, dec);
        d.store.finishRun(runId, iso(), { status: "done", ...r, memoDir: r.memoDir || undefined });
        researched.push({ mint: b.mint, verdict: r.verdict, approved: r.approved, memoDir: r.memoDir });
      } catch (e) {
        if ((e as Error).name === "AiUnavailable") {
          // Still down: this memo stays owed, and the run never happened.
          d.store.dropRun(runId);
          break;
        }
        d.store.finishRun(runId, iso(), { status: "failed", error: (e as Error).message });
        researched.push({ mint: b.mint, verdict: null, approved: false, error: (e as Error).message });
      }
    }
  }
  if (d.research) {
    // While paused, the picked tokens were already alerted above (or left waiting): no AI run this cycle.
    const queue = pause ? [] : decisions.filter((x) => x.selected);
    for (const [qi, dec] of queue.entries()) {
      const c = dec.candidate;
      const runId = d.store.startRun(c.mint, dec.trigger, new Date(now()).toISOString());
      try {
        log(`researching ${c.symbol} (${c.mint}) · ${dec.trigger}`);
        const r = await d.research(c, dec);
        d.store.finishRun(runId, new Date(now()).toISOString(), { status: "done", ...r, memoDir: r.memoDir || undefined });
        researched.push({ mint: c.mint, verdict: r.verdict, approved: r.approved, memoDir: r.memoDir });
        log(`  → ${r.verdict ?? "no verdict"} · ${r.approved ? "gate approved" : `gate rejected: ${r.gateReasons.join("; ")}`} · ${r.memoDir}`);
      } catch (e) {
        const msg = (e as Error).message;
        if ((e as Error).name === "AiUnavailable") {
          // Claude stopped answering mid-cycle (credit, key, rate limit). That's not a finding about the token:
          // this token and the rest of the queue cleared triage and the safety checks, so they're alerted with
          // the memo pending. One that can't be alerted is stored as paused, not failed, and waits for AI research.
          const pausedAt = new Date(now()).toISOString();
          for (const [k, q] of queue.slice(qi).entries()) {
            const sent = await alertNoMemo(q, k === 0 ? runId : undefined);
            if (k === 0 && !sent) d.store.finishRun(runId, pausedAt, { status: "paused", error: msg });
            d.store.recordDecision(
              sent ? { ...q, reasons: [...q.reasons, ALERTED_NO_MEMO] } : { ...q, selected: false, reasons: [...q.reasons, "AI research paused: temporarily unavailable"] },
              pausedAt,
            );
          }
          log(`  ${msg} ${queue.length - qi} token(s) cleared the safety checks; alerts go out with the AI memo pending.`);
          break;
        }
        d.store.finishRun(runId, new Date(now()).toISOString(), { status: "failed", error: msg });
        researched.push({ mint: c.mint, verdict: null, approved: false, error: msg });
        log(`  ✗ research failed: ${msg}`);
      }
    }
  }
  return { decisions, errors, researched };
}

const pad = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s.padEnd(n));

export function formatDecisions(ds: Decision[]): string {
  const rows = ds.map((d) => {
    const c = d.candidate;
    const mark = d.selected ? "▶" : d.passed ? "·" : "✗";
    return `${mark} ${pad(c.symbol, 10)} ${pad(d.trigger ?? "-", 11)} ${String(d.score).padStart(5)}  ${pad(c.mint, 44)}  ${d.reasons.join("; ")}`;
  });
  const sel = ds.filter((d) => d.selected).length;
  const ok = ds.filter((d) => d.passed).length;
  return [`${ds.length} tokens · ${ok} passed triage · ${sel} selected for research`, "  symbol     trigger     score  mint", ...rows].join("\n");
}

/** Context handed to the research agent so it knows why this token was picked. */
export function researchPrompt(c: Candidate, d: Decision) {
  const why = d.trigger === "new_launch" ? `a new launch (pool ${c.pool} on ${c.dex ?? "a DEX"})` : `showing traction (${d.reasons.join("; ")})`;
  return `${c.mint} — ${c.name} (${c.symbol}). Rook's scout flagged it as ${why}.`;
}

/**
 * The safeguards every automatic research route shares (the bot's scout and `rook scout --research`):
 * the no-AI pre-screen, and the Claude circuit breaker so a credit or rate-limit failure pauses AI research
 * instead of failing on every token.
 */
export function autoResearchGuards(cg: CoinGecko, rpc: SolanaRpc, ai: AiGuard): Pick<CycleDeps, "prescreen" | "aiPaused"> {
  return { prescreen: (c) => prescreen(c.mint, { cg, rpc }), aiPaused: () => ai.paused?.message ?? null };
}

export async function runScout(cfg: Config, opts: { once: boolean; research: boolean; intervalSec: number; dbPath?: string }) {
  const cg = new CoinGecko(cfg);
  const store = new Store(opts.dbPath ?? process.env.ROOK_DB ?? "data/rook.db");
  const ai = new AiGuard(Date.now, (l) => console.error(l));
  const deps: CycleDeps = {
    store,
    fetch: () => fetchCandidates(cg),
    log: (l) => console.error(l),
    ...(opts.research ? autoResearchGuards(cg, new SolanaRpc(cfg.solanaRpc), ai) : {}),
    research: opts.research
      ? async (c, d) => {
          const r = await ai.run(() => investigate(researchPrompt(c, d), cfg));
          const { dir } = saveMemo(c.mint, r);
          return { verdict: r.gate.verdict, approved: r.gate.approved, gateReasons: r.gate.reasons, memoDir: dir, issues: r.issues.length };
        }
      : undefined,
  };

  const interval = Math.max(30, Number.isFinite(opts.intervalSec) ? opts.intervalSec : 60);
  let stop = false;
  process.once("SIGINT", () => { stop = true; console.error("stopping after this cycle…"); });
  do {
    const started = Date.now();
    try {
      const r = await runCycle(deps);
      console.log(`\n[${new Date().toISOString()}] ${formatDecisions(r.decisions)}`);
    } catch (e) {
      console.error(`cycle failed: ${(e as Error).message}`);
    }
    if (opts.once || stop) break;
    const wait = Math.max(0, interval * 1000 - (Date.now() - started));
    await new Promise((res) => setTimeout(res, wait));
  } while (!stop);
  store.close();
}
