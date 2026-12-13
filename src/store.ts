import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { DatabaseSync as DB } from "node:sqlite";
import type { Candidate } from "./feeds.js";
import type { Decision } from "./triage.js";

// node:sqlite is built into Node 22+; load it lazily so its experimental warning only shows when used.
const { DatabaseSync } = (await import("node:sqlite")) as typeof import("node:sqlite");

const SCHEMA = `
CREATE TABLE IF NOT EXISTS tokens (
  mint TEXT PRIMARY KEY, symbol TEXT, name TEXT, first_seen TEXT NOT NULL, last_seen TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sightings (
  id INTEGER PRIMARY KEY, mint TEXT NOT NULL, source TEXT NOT NULL, pool TEXT NOT NULL,
  seen_at TEXT NOT NULL, metrics TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS decisions (
  id INTEGER PRIMARY KEY, mint TEXT NOT NULL, at TEXT NOT NULL, trigger TEXT, passed INTEGER NOT NULL,
  selected INTEGER NOT NULL, score REAL NOT NULL, reasons TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS research_runs (
  id INTEGER PRIMARY KEY, mint TEXT NOT NULL, trigger TEXT, started_at TEXT NOT NULL, finished_at TEXT,
  status TEXT NOT NULL, verdict TEXT, memo_dir TEXT, issues INTEGER, error TEXT,
  approved INTEGER, gate_reasons TEXT
);
CREATE INDEX IF NOT EXISTS idx_runs_mint ON research_runs (mint, started_at);
CREATE TABLE IF NOT EXISTS chats (
  chat_id INTEGER PRIMARY KEY, joined_at TEXT NOT NULL, settings TEXT NOT NULL, wallet TEXT
);
CREATE TABLE IF NOT EXISTS watches (
  chat_id INTEGER NOT NULL, mint TEXT NOT NULL, symbol TEXT, added_at TEXT NOT NULL,
  last_verdict TEXT, last_liquidity REAL, last_checked TEXT, PRIMARY KEY (chat_id, mint)
);
CREATE TABLE IF NOT EXISTS mutes (chat_id INTEGER NOT NULL, mint TEXT NOT NULL, PRIMARY KEY (chat_id, mint));
CREATE TABLE IF NOT EXISTS alerts (
  id INTEGER PRIMARY KEY, chat_id INTEGER NOT NULL, mint TEXT NOT NULL, kind TEXT NOT NULL, sent_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_alerts_chat ON alerts (chat_id, sent_at);
CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, chat_id INTEGER NOT NULL, expires_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS tg_links (token TEXT PRIMARY KEY, web_chat INTEGER NOT NULL, expires_at TEXT NOT NULL, used INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS link_tokens (token TEXT PRIMARY KEY, chat_id INTEGER NOT NULL, expires_at TEXT NOT NULL, used INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS sign_ins (
  nonce TEXT PRIMARY KEY, token TEXT NOT NULL, address TEXT NOT NULL, message TEXT NOT NULL, expires_at TEXT NOT NULL, used INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_sightings_mint ON sightings (mint, seen_at);
`;

export interface ChatSettings {
  /** Verdicts that send an alert for newly found tokens. */
  verdicts: string[];
  /** High risk alerts for tokens this chat holds or watches (on by default). */
  highRiskOnHeld: boolean;
  /** Alert when a watched token's liquidity falls by at least drainPct within a check interval. */
  drainAlerts: boolean;
  maxPerHour: number;
  /** Opt-in: keep the linked wallet's main holdings on the watchlist (liquidity drains, High risk). Off by default. */
  watchHoldings: boolean;
  /** Quiet hours in UTC, [start, end). Null disables them. */
  quiet: [number, number] | null;
  /** Web app: whether the user let Rook scan the wallet's holdings. Unset means a Telegram /connect link, which already asked. */
  walletScan?: "pending" | "allowed" | "skipped";
}

/** Triage reasons in plain words for the activity screen. */
export function dropReason(r: string | null): string {
  if (!r) return "Failed triage";
  if (/^too new/.test(r)) return "Too new to judge yet";
  if (/^no traction/.test(r)) return "No real trading yet";
  if (/^1h volume/.test(r)) return "Too little volume in the last hour";
  if (/too old/.test(r)) return "Too old for the new-token feed";
  if (/researched/.test(r)) return "Researched recently";
  if (/^buyer count unavailable/.test(r)) return "No buyer data, so wash trading can't be ruled out";
  return r.charAt(0).toUpperCase() + r.slice(1);
}

/**
 * True when a research run stopped only because Claude couldn't serve requests (no credit, bad key, rate limit).
 * That says nothing about the token itself. New runs are stored as "paused"; older ones were stored as "failed"
 * with the AiUnavailable message, so they're recognised by it.
 */
export function aiPausedRun(status: string, error: string | null): boolean {
  return status === "paused" || (status === "failed" && /AI research is temporarily unavailable/.test(error ?? ""));
}

/** Research runs that count as research (not stopped by an AI outage), as a SQL condition on research_runs. */
const REAL_RUN = "status NOT IN ('failed', 'paused') ";
const NOT_AI_PAUSE = "status != 'paused' AND NOT (status = 'failed' AND IFNULL(error, '') LIKE '%AI research is temporarily unavailable%')";

export interface AgentTrail {
  symbol: string | null;
  decision: { at: string; trigger: string | null; passed: boolean; selected: boolean; score: number; reasons: string[] } | null;
  run: { at: string; finishedAt: string | null; memoId: string | null; status: string; verdict: string | null; approved: boolean | null; gateReasons: string[]; error: string | null } | null;
}

export interface ActivityRow {
  mint: string;
  symbol: string | null;
  at: string;
  /** waiting: passed triage and safety checks, AI research paused. paused: a manual run the AI outage stopped. */
  state: "alerted" | "held" | "researching" | "failed" | "dropped" | "waiting" | "paused";
  detail: string;
  verdict: string | null;
  memoId: string | null;
}

/** Activity line for a token waiting on AI research. */
const WAITING = "Cleared triage · AI research paused, retrying";

/**
 * Stored as the gate reason of an alert sent from the safety checks alone while AI research was paused.
 * The memo is written later, once Claude answers again.
 */
export const MEMO_PENDING = "AI memo pending: alerted on Rook's safety checks while AI research was paused";

/** Web-only accounts get chat ids at or below this; Telegram ids never go this low. */
export const WEB_ID_BASE = -9_000_000_000_000_000;

export const DEFAULT_SETTINGS: ChatSettings = {
  verdicts: ["Strong early signals", "Worth watching"],
  highRiskOnHeld: true,
  drainAlerts: true,
  maxPerHour: 6,
  watchHoldings: false,
  quiet: null,
};

export interface WatchRow {
  chat_id: number;
  mint: string;
  symbol: string | null;
  added_at: string;
  last_verdict: string | null;
  last_liquidity: number | null;
  last_checked: string | null;
  /** 1 when added automatically from the linked wallet's holdings. */
  via_holdings?: number;
}

export class Store {
  readonly db: DB;

  constructor(path = "data/rook.db") {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec(SCHEMA);
    // Databases created before the gate existed get its columns added.
    const cols = (this.db.prepare("PRAGMA table_info(research_runs)").all() as { name: string }[]).map((c) => c.name);
    if (!cols.includes("approved")) this.db.exec("ALTER TABLE research_runs ADD COLUMN approved INTEGER; ALTER TABLE research_runs ADD COLUMN gate_reasons TEXT;");
    const wcols = (this.db.prepare("PRAGMA table_info(watches)").all() as { name: string }[]).map((c) => c.name);
    if (!wcols.includes("via_holdings")) this.db.exec("ALTER TABLE watches ADD COLUMN via_holdings INTEGER NOT NULL DEFAULT 0;");
  }

  /** Make the holdings-based watches match `mints`: add new ones, drop ones no longer held. Manual watches are never touched. */
  syncHoldingWatches(chatId: number, held: { mint: string; symbol: string | null }[], at: string) {
    const keep = new Set(held.map((h) => h.mint));
    for (const w of this.watches(chatId)) if (w.via_holdings && !keep.has(w.mint)) this.unwatch(chatId, w.mint);
    const ins = this.db.prepare(`INSERT INTO watches (chat_id, mint, symbol, added_at, last_checked, via_holdings) VALUES (?, ?, ?, ?, ?, 1)
      ON CONFLICT(chat_id, mint) DO NOTHING`);
    for (const h of held) ins.run(chatId, h.mint, h.symbol, at, at);
  }

  clearHoldingWatches(chatId: number) {
    this.db.prepare("DELETE FROM watches WHERE chat_id = ? AND via_holdings = 1").run(chatId);
  }

  /** Chats that opted in to holdings watching and have a linked wallet. */
  holdingWatchChats(): { chatId: number; wallet: string }[] {
    const rows = this.db.prepare("SELECT chat_id, wallet FROM chats WHERE wallet IS NOT NULL").all() as { chat_id: number; wallet: string }[];
    return rows.filter((r) => this.settings(r.chat_id).watchHoldings).map((r) => ({ chatId: r.chat_id, wallet: r.wallet }));
  }

  recordSighting(c: Candidate, at: string) {
    this.db
      .prepare(`INSERT INTO tokens (mint, symbol, name, first_seen, last_seen) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(mint) DO UPDATE SET last_seen = excluded.last_seen, symbol = excluded.symbol, name = excluded.name`)
      .run(c.mint, c.symbol, c.name, at, at);
    const { mint, source, pool, sourceUrl: _u, symbol: _s, name: _n, ...metrics } = c;
    this.db.prepare("INSERT INTO sightings (mint, source, pool, seen_at, metrics) VALUES (?, ?, ?, ?, ?)").run(mint, source, pool, at, JSON.stringify(metrics));
  }

  recordDecision(d: Decision, at: string) {
    this.db
      .prepare("INSERT INTO decisions (mint, at, trigger, passed, selected, score, reasons) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(d.candidate.mint, at, d.trigger, d.passed ? 1 : 0, d.selected ? 1 : 0, d.score, JSON.stringify(d.reasons));
  }

  startRun(mint: string, trigger: string | null, at: string): number {
    const r = this.db.prepare("INSERT INTO research_runs (mint, trigger, started_at, status) VALUES (?, ?, ?, 'running')").run(mint, trigger, at);
    return Number(r.lastInsertRowid);
  }

  finishRun(
    id: number,
    at: string,
    f: { status: "done" | "failed" | "paused"; verdict?: string | null; approved?: boolean; gateReasons?: string[]; memoDir?: string; issues?: number; error?: string },
  ) {
    this.db
      .prepare("UPDATE research_runs SET finished_at = ?, status = ?, verdict = ?, memo_dir = ?, issues = ?, error = ?, approved = ?, gate_reasons = ? WHERE id = ?")
      .run(at, f.status, f.verdict ?? null, f.memoDir ?? null, f.issues ?? null, f.error ?? null,
        f.approved === undefined ? null : f.approved ? 1 : 0, f.gateReasons ? JSON.stringify(f.gateReasons) : null, id);
  }

  /** Hours since the latest research run for this mint (not failed, not stopped by an AI outage), or null. */
  hoursSinceResearch(mint: string, now = Date.now()): number | null {
    const row = this.db
      .prepare(`SELECT started_at FROM research_runs WHERE mint = ? AND ${REAL_RUN}ORDER BY started_at DESC LIMIT 1`)
      .get(mint) as { started_at: string } | undefined;
    return row ? (now - Date.parse(row.started_at)) / 3_600_000 : null;
  }

  researchedSince(iso: string): number {
    const row = this.db.prepare(`SELECT COUNT(*) AS n FROM research_runs WHERE started_at >= ? AND ${REAL_RUN}`).get(iso) as { n: number };
    return Number(row.n);
  }

  // ---- Telegram chats, watches, mutes, alert log ----

  /** Register a chat with default settings; returns true when it is new. */
  addChat(chatId: number, at: string): boolean {
    const r = this.db.prepare("INSERT OR IGNORE INTO chats (chat_id, joined_at, settings) VALUES (?, ?, ?)").run(chatId, at, JSON.stringify(DEFAULT_SETTINGS));
    return Number(r.changes) > 0;
  }

  isTelegramChat(chatId: number) {
    return chatId > WEB_ID_BASE;
  }

  /** Telegram chats only: web-only accounts have ids at or below WEB_ID_BASE and can't receive messages. */
  chatIds(): number[] {
    return (this.db.prepare("SELECT chat_id FROM chats WHERE chat_id > ? AND wallet IS NOT NULL").all(WEB_ID_BASE) as { chat_id: number }[]).map((r) => Number(r.chat_id));
  }

  /** The account for a wallet: its Telegram chat if one linked it, else a web-only account created on first sign-in. */
  accountForWallet(address: string, at: string): number {
    const row = this.db.prepare("SELECT chat_id FROM chats WHERE wallet = ? ORDER BY chat_id DESC LIMIT 1").get(address) as { chat_id: number } | undefined;
    if (row) return Number(row.chat_id);
    const min = (this.db.prepare("SELECT MIN(chat_id) AS m FROM chats").get() as { m: number | null }).m;
    const id = Math.min(WEB_ID_BASE, (min ?? WEB_ID_BASE + 1) - 1);
    this.db.prepare("INSERT INTO chats (chat_id, joined_at, settings, wallet) VALUES (?, ?, ?, ?)").run(id, at, JSON.stringify({ ...DEFAULT_SETTINGS, walletScan: "pending" }), address);
    return id;
  }

  // ---- Connect Telegram from the web app ----

  createTelegramLink(token: string, webChat: number, expiresAt: string) {
    this.db.prepare("INSERT INTO tg_links (token, web_chat, expires_at) VALUES (?, ?, ?)").run(token, webChat, expiresAt);
  }

  /** Move a web-only account onto a Telegram chat: wallet, settings, watches, mutes, alerts and web sessions. One-time token. */
  connectTelegram(token: string, tgChat: number, at: string): { ok: true; wallet: string | null } | { error: "invalid" | "used" | "expired" } {
    const row = this.db.prepare("SELECT web_chat, expires_at, used FROM tg_links WHERE token = ?").get(token) as { web_chat: number; expires_at: string; used: number } | undefined;
    if (!row) return { error: "invalid" };
    if (row.used) return { error: "used" };
    if (row.expires_at < at) return { error: "expired" };
    const web = Number(row.web_chat);
    const wallet = this.wallet(web);
    const settings = this.settings(web);
    this.db.exec("BEGIN");
    try {
      this.db.prepare("UPDATE tg_links SET used = 1 WHERE token = ?").run(token);
      this.addChat(tgChat, at);
      this.setSettings(tgChat, settings);
      this.db.prepare("UPDATE chats SET wallet = ? WHERE chat_id = ?").run(wallet, tgChat);
      for (const t of ["watches", "mutes"]) {
        this.db.prepare(`UPDATE OR IGNORE ${t} SET chat_id = ? WHERE chat_id = ?`).run(tgChat, web);
        this.db.prepare(`DELETE FROM ${t} WHERE chat_id = ?`).run(web);
      }
      this.db.prepare("UPDATE alerts SET chat_id = ? WHERE chat_id = ?").run(tgChat, web);
      this.db.prepare("UPDATE sessions SET chat_id = ? WHERE chat_id = ?").run(tgChat, web);
      this.db.prepare("DELETE FROM chats WHERE chat_id = ?").run(web);
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
    return { ok: true, wallet };
  }

  /** Mark a web sign-in nonce used. */
  useSignIn(nonce: string) {
    this.db.prepare("UPDATE sign_ins SET used = 1 WHERE nonce = ?").run(nonce);
  }

  settings(chatId: number): ChatSettings {
    const row = this.db.prepare("SELECT settings FROM chats WHERE chat_id = ?").get(chatId) as { settings: string } | undefined;
    return { ...DEFAULT_SETTINGS, ...(row ? (JSON.parse(row.settings) as Partial<ChatSettings>) : {}) };
  }

  setSettings(chatId: number, s: ChatSettings) {
    this.db.prepare("UPDATE chats SET settings = ? WHERE chat_id = ?").run(JSON.stringify(s), chatId);
  }

  watch(chatId: number, mint: string, symbol: string | null, at: string, verdict: string | null, liquidity: number | null) {
    this.db
      .prepare(`INSERT INTO watches (chat_id, mint, symbol, added_at, last_verdict, last_liquidity, last_checked) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(chat_id, mint) DO NOTHING`)
      .run(chatId, mint, symbol, at, verdict, liquidity, at);
  }

  unwatch(chatId: number, mint: string): boolean {
    return Number(this.db.prepare("DELETE FROM watches WHERE chat_id = ? AND mint = ?").run(chatId, mint).changes) > 0;
  }

  watches(chatId?: number): WatchRow[] {
    const q = chatId === undefined ? this.db.prepare("SELECT * FROM watches") : this.db.prepare("SELECT * FROM watches WHERE chat_id = ?");
    return (chatId === undefined ? q.all() : q.all(chatId)) as unknown as WatchRow[];
  }

  updateWatch(chatId: number, mint: string, f: { verdict?: string | null; liquidity?: number | null; at: string }) {
    this.db
      .prepare("UPDATE watches SET last_verdict = COALESCE(?, last_verdict), last_liquidity = COALESCE(?, last_liquidity), last_checked = ? WHERE chat_id = ? AND mint = ?")
      .run(f.verdict ?? null, f.liquidity ?? null, f.at, chatId, mint);
  }

  mute(chatId: number, mint: string) {
    this.db.prepare("INSERT OR IGNORE INTO mutes (chat_id, mint) VALUES (?, ?)").run(chatId, mint);
  }

  isMuted(chatId: number, mint: string): boolean {
    return Boolean(this.db.prepare("SELECT 1 FROM mutes WHERE chat_id = ? AND mint = ?").get(chatId, mint));
  }

  logAlert(chatId: number, mint: string, kind: string, at: string) {
    this.db.prepare("INSERT INTO alerts (chat_id, mint, kind, sent_at) VALUES (?, ?, ?, ?)").run(chatId, mint, kind, at);
  }

  alertsSince(chatId: number, iso: string): number {
    const row = this.db.prepare("SELECT COUNT(*) AS n FROM alerts WHERE chat_id = ? AND sent_at >= ?").get(chatId, iso) as { n: number };
    return Number(row.n);
  }

  /** Latest approved research run for a mint, for /check reuse and memo links. */
  latestRun(mint: string): { started_at: string; verdict: string | null; approved: number | null; memo_dir: string | null } | undefined {
    return this.db
      .prepare("SELECT started_at, verdict, approved, memo_dir FROM research_runs WHERE mint = ? AND status = 'done' ORDER BY started_at DESC LIMIT 1")
      .get(mint) as never;
  }

  // ---- Wallet linking (Sign in with Solana) ----

  createLinkToken(token: string, chatId: number, expiresAt: string) {
    this.db.prepare("INSERT INTO link_tokens (token, chat_id, expires_at) VALUES (?, ?, ?)").run(token, chatId, expiresAt);
  }

  /** The chat a link token belongs to, if it exists, is unused and has not expired. */
  linkToken(token: string, nowIso: string): { chatId: number } | { error: "invalid" | "expired" | "used" } {
    const row = this.db.prepare("SELECT chat_id, expires_at, used FROM link_tokens WHERE token = ?").get(token) as
      | { chat_id: number; expires_at: string; used: number }
      | undefined;
    if (!row) return { error: "invalid" };
    if (row.used) return { error: "used" };
    if (row.expires_at < nowIso) return { error: "expired" };
    return { chatId: Number(row.chat_id) };
  }

  saveSignIn(nonce: string, token: string, address: string, message: string, expiresAt: string) {
    this.db.prepare("INSERT INTO sign_ins (nonce, token, address, message, expires_at) VALUES (?, ?, ?, ?, ?)").run(nonce, token, address, message, expiresAt);
  }

  signIn(nonce: string): { token: string; address: string; message: string; expires_at: string; used: number } | undefined {
    return this.db.prepare("SELECT token, address, message, expires_at, used FROM sign_ins WHERE nonce = ?").get(nonce) as never;
  }

  /** Mark the nonce and link token used and attach the wallet to the chat, all at once. */
  completeSignIn(nonce: string, token: string, chatId: number, address: string) {
    this.db.exec("BEGIN");
    try {
      this.db.prepare("UPDATE sign_ins SET used = 1 WHERE nonce = ?").run(nonce);
      this.db.prepare("UPDATE link_tokens SET used = 1 WHERE token = ?").run(token);
      this.db.prepare("UPDATE chats SET wallet = ? WHERE chat_id = ?").run(address, chatId);
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  wallet(chatId: number): string | null {
    const row = this.db.prepare("SELECT wallet FROM chats WHERE chat_id = ?").get(chatId) as { wallet: string | null } | undefined;
    return row?.wallet ?? null;
  }

  unlinkWallet(chatId: number) {
    this.db.prepare("UPDATE chats SET wallet = NULL WHERE chat_id = ?").run(chatId);
  }

  /** Latest research run that produced a saved memo, by memo folder name. */
  runByMemoId(memoId: string): { mint: string; memo_dir: string; verdict: string | null; approved: number | null } | undefined {
    return this.db
      .prepare("SELECT mint, memo_dir, verdict, approved FROM research_runs WHERE memo_dir LIKE ? ORDER BY started_at DESC LIMIT 1")
      .get(`%${memoId}`) as never;
  }

  // ---- Web sessions (created by a wallet sign-in; only a hash of the cookie is stored) ----

  createSession(tokenHash: string, chatId: number, expiresAt: string) {
    this.db.prepare("INSERT INTO sessions (token_hash, chat_id, expires_at) VALUES (?, ?, ?)").run(tokenHash, chatId, expiresAt);
  }

  sessionChat(tokenHash: string, nowIso: string): number | null {
    const r = this.db.prepare("SELECT chat_id, expires_at FROM sessions WHERE token_hash = ?").get(tokenHash) as { chat_id: number; expires_at: string } | undefined;
    return r && r.expires_at >= nowIso ? Number(r.chat_id) : null;
  }

  deleteSession(tokenHash: string) {
    this.db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(tokenHash);
  }

  // ---- Overview and analytics queries ----

  /** Latest approved verdict per mint, for the given mints. */
  latestVerdicts(mints: string[]): Map<string, { verdict: string; at: string }> {
    const out = new Map<string, { verdict: string; at: string }>();
    if (!mints.length) return out;
    const q = this.db.prepare(
      "SELECT verdict, started_at FROM research_runs WHERE mint = ? AND status = 'done' AND approved = 1 AND verdict IS NOT NULL ORDER BY started_at DESC LIMIT 1",
    );
    for (const m of mints) {
      const r = q.get(m) as { verdict: string; started_at: string } | undefined;
      if (r) out.set(m, { verdict: r.verdict, at: r.started_at });
    }
    return out;
  }

  recentAlerts(chatId: number, limit = 20): { mint: string; kind: string; sent_at: string; symbol: string | null }[] {
    return this.db
      .prepare("SELECT a.mint, a.kind, a.sent_at, t.symbol FROM alerts a LEFT JOIN tokens t ON t.mint = a.mint WHERE a.chat_id = ? ORDER BY a.sent_at DESC LIMIT ?")
      .all(chatId, limit) as never;
  }

  recentRuns(limit = 20): { mint: string; symbol: string | null; trigger: string | null; started_at: string; status: string; verdict: string | null; approved: number | null; memo_dir: string | null }[] {
    return this.db
      .prepare(
        "SELECT r.mint, t.symbol, r.trigger, r.started_at, r.status, r.verdict, r.approved, r.memo_dir FROM research_runs r LEFT JOIN tokens t ON t.mint = r.mint ORDER BY r.started_at DESC LIMIT ?",
      )
      .all(limit) as never;
  }

  /** Latest finished memo per mint (approved or held back), for linking holdings to their memo. */
  latestMemos(mints: string[]): Map<string, { memoId: string; verdict: string | null; approved: boolean; at: string }> {
    const q = this.db.prepare("SELECT memo_dir, verdict, approved, started_at FROM research_runs WHERE mint = ? AND status = 'done' AND memo_dir IS NOT NULL ORDER BY started_at DESC LIMIT 1");
    const out = new Map<string, { memoId: string; verdict: string | null; approved: boolean; at: string }>();
    for (const m of mints) {
      const r = q.get(m) as { memo_dir: string; verdict: string | null; approved: number | null; started_at: string } | undefined;
      if (r) out.set(m, { memoId: r.memo_dir.split(/[\\/]/).pop()!, verdict: r.verdict, approved: r.approved === 1, at: r.started_at });
    }
    return out;
  }

  /** Research runs this account started from the web app in the last hour (rate limit). */
  webResearchCount(sinceIso: string, trigger: string): number {
    return Number((this.db.prepare("SELECT COUNT(*) AS n FROM research_runs WHERE trigger = ? AND started_at >= ?").get(trigger, sinceIso) as { n: number }).n);
  }

  /** Approved memos since a time, newest first: the gated memos the Alerts screen shows. */
  approvedRuns(sinceIso: string, limit = 30): { mint: string; symbol: string | null; started_at: string; verdict: string | null; memo_dir: string | null }[] {
    return this.db
      .prepare(
        "SELECT r.mint, t.symbol, r.started_at, r.verdict, r.memo_dir FROM research_runs r LEFT JOIN tokens t ON t.mint = r.mint WHERE r.status = 'done' AND r.approved = 1 AND r.started_at >= ? ORDER BY r.started_at DESC LIMIT ?",
      )
      .all(sinceIso, limit) as never;
  }

  /** What the agent did, newest first: research runs (alerted, held back, researching, failed) and tokens dropped at triage. */
  activity(sinceIso: string, limit = 30): ActivityRow[] {
    const runs = this.db
      .prepare(
        "SELECT r.mint, t.symbol, r.trigger, r.started_at AS at, r.status, r.verdict, r.approved, r.gate_reasons, r.error, r.memo_dir FROM research_runs r LEFT JOIN tokens t ON t.mint = r.mint WHERE r.started_at >= ? ORDER BY r.started_at DESC LIMIT ?",
      )
      .all(sinceIso, limit) as { mint: string; symbol: string | null; trigger: string | null; at: string; status: string; verdict: string | null; approved: number | null; gate_reasons: string | null; error: string | null; memo_dir: string | null }[];
    const first = (json: string | null) => {
      try {
        const v = JSON.parse(json ?? "[]");
        return Array.isArray(v) && v.length ? String(v[0]) : null;
      } catch {
        return json;
      }
    };
    const out: ActivityRow[] = runs.map((r) => {
      const memoId = r.memo_dir ? r.memo_dir.split(/[\\/]/).pop()! : null;
      // An AI outage stopped this run: the token wasn't judged, so it doesn't show as failed.
      if (aiPausedRun(r.status, r.error)) {
        const manual = r.trigger === "check" || (r.trigger ?? "").startsWith("web:");
        return manual
          ? { mint: r.mint, symbol: r.symbol, at: r.at, state: "paused", detail: "AI research paused, try Research again later", verdict: null, memoId: null }
          : { mint: r.mint, symbol: r.symbol, at: r.at, state: "waiting", detail: WAITING, verdict: null, memoId: null };
      }
      if (r.status === "running") return { mint: r.mint, symbol: r.symbol, at: r.at, state: "researching", detail: "Researching…", verdict: null, memoId: null };
      if (r.status === "failed") return { mint: r.mint, symbol: r.symbol, at: r.at, state: "failed", detail: r.error ? r.error.slice(0, 80) : "Research failed", verdict: null, memoId: null };
      if (r.approved === 1) {
        const pending = !memoId && (r.gate_reasons ?? "").includes(MEMO_PENDING);
        return { mint: r.mint, symbol: r.symbol, at: r.at, state: "alerted", detail: pending ? `${r.verdict ?? "Approved"} · AI memo pending` : r.verdict ?? "Approved", verdict: r.verdict, memoId };
      }
      return { mint: r.mint, symbol: r.symbol, at: r.at, state: "held", detail: `Gate: ${first(r.gate_reasons) ?? "not approved"}`, verdict: r.verdict, memoId };
    });
    // Tokens dropped at triage: the latest decision per token, only if it never went on to research.
    const drops = this.db
      .prepare(
        "SELECT d.mint, t.symbol, MAX(d.at) AS at, d.reasons FROM decisions d LEFT JOIN tokens t ON t.mint = d.mint WHERE d.at >= ? AND d.passed = 0 AND d.mint NOT IN (SELECT mint FROM research_runs WHERE started_at >= ?) GROUP BY d.mint ORDER BY at DESC LIMIT ?",
      )
      .all(sinceIso, sinceIso, Math.min(12, limit)) as { mint: string; symbol: string | null; at: string; reasons: string }[];
    for (const d of drops) out.push({ mint: d.mint, symbol: d.symbol, at: d.at, state: "dropped", detail: dropReason(first(d.reasons)), verdict: null, memoId: null });
    // Tokens that passed triage and the safety checks while AI research was paused: their latest decision,
    // unless a research run started after it.
    const waiting = this.db
      .prepare(
        `SELECT mint, symbol, at FROM (SELECT d.mint, t.symbol, d.at, d.passed, d.selected, d.reasons, MAX(d.id) FROM decisions d LEFT JOIN tokens t ON t.mint = d.mint
         WHERE d.at >= ? GROUP BY d.mint) WHERE passed = 1 AND selected = 0 AND reasons LIKE '%AI research paused%' ORDER BY at DESC LIMIT ?`,
      )
      .all(sinceIso, limit) as { mint: string; symbol: string | null; at: string }[];
    const ranSince = this.db.prepare("SELECT 1 FROM research_runs WHERE mint = ? AND started_at >= ? LIMIT 1");
    for (const d of waiting) {
      if (ranSince.get(d.mint, d.at)) continue;
      out.push({ mint: d.mint, symbol: d.symbol, at: d.at, state: "waiting", detail: WAITING, verdict: null, memoId: null });
    }
    // One "waiting" row per token: the newest. Repeated probes while Claude is down aren't separate events.
    const seenWaiting = new Set<string>();
    return out
      .sort((a, b) => b.at.localeCompare(a.at))
      .filter((r) => {
        if (r.state !== "waiting" && r.state !== "paused") return true;
        if (seenWaiting.has(r.mint)) return false;
        seenWaiting.add(r.mint);
        return true;
      })
      .slice(0, limit);
  }

  /** The agent's latest triage decision and research run for one token, for the token page. */
  trail(mint: string): AgentTrail {
    const arr = (j: string | null) => { try { const v = JSON.parse(j ?? "[]"); return Array.isArray(v) ? v.map(String) : []; } catch { return j ? [j] : []; } };
    const d = this.db.prepare("SELECT at, trigger, passed, selected, score, reasons FROM decisions WHERE mint = ? ORDER BY at DESC, id DESC LIMIT 1").get(mint) as
      | { at: string; trigger: string | null; passed: number; selected: number; score: number; reasons: string } | undefined;
    const r = this.db.prepare("SELECT started_at, finished_at, memo_dir, status, verdict, approved, gate_reasons, error FROM research_runs WHERE mint = ? ORDER BY started_at DESC LIMIT 1").get(mint) as
      | { started_at: string; finished_at: string | null; memo_dir: string | null; status: string; verdict: string | null; approved: number | null; gate_reasons: string | null; error: string | null } | undefined;
    return {
      decision: d ? { at: d.at, trigger: d.trigger, passed: d.passed === 1, selected: d.selected === 1, score: d.score, reasons: arr(d.reasons) } : null,
      symbol: (this.db.prepare("SELECT symbol FROM tokens WHERE mint = ?").get(mint) as { symbol: string | null } | undefined)?.symbol ?? null,
      run: r ? { at: r.started_at, finishedAt: r.finished_at, memoId: r.memo_dir ? r.memo_dir.split(/[\\/]/).pop()! : null, status: aiPausedRun(r.status, r.error) ? "paused" : r.status, verdict: r.verdict, approved: r.approved === null ? null : r.approved === 1, gateReasons: arr(r.gate_reasons), error: r.error } : null,
    };
  }

  /**
   * Alerts sent without a memo while AI research was paused, oldest first, that still need their memo:
   * nothing but AI-outage probes has run on the token since.
   */
  memoBacklog(sinceIso: string, limit: number): { mint: string; trigger: string | null; at: string }[] {
    if (limit <= 0) return [];
    return this.db
      .prepare(
        `SELECT r.mint, r.trigger, r.started_at AS at FROM research_runs r
         WHERE r.status = 'done' AND r.approved = 1 AND r.memo_dir IS NULL AND IFNULL(r.gate_reasons, '') LIKE ? AND r.started_at >= ?
           AND NOT EXISTS (SELECT 1 FROM research_runs x WHERE x.mint = r.mint AND x.id != r.id AND x.started_at >= r.started_at AND ${NOT_AI_PAUSE.replace(/\b(status|error)\b/g, "x.$1")})
         ORDER BY r.started_at ASC LIMIT ?`,
      )
      .all(`%${MEMO_PENDING}%`, sinceIso, limit) as never;
  }

  /** The token as the scout last saw it, rebuilt from its latest sighting, and why triage last picked it. */
  lastSeen(mint: string): { candidate: Candidate; reasons: string[] } | null {
    const t = this.db.prepare("SELECT symbol, name FROM tokens WHERE mint = ?").get(mint) as { symbol: string | null; name: string | null } | undefined;
    const s = this.db.prepare("SELECT source, pool, metrics FROM sightings WHERE mint = ? ORDER BY seen_at DESC, id DESC LIMIT 1").get(mint) as
      | { source: string; pool: string; metrics: string } | undefined;
    if (!t || !s) return null;
    const d = this.db.prepare("SELECT reasons FROM decisions WHERE mint = ? AND selected = 1 ORDER BY at DESC, id DESC LIMIT 1").get(mint) as { reasons: string } | undefined;
    let reasons: string[] = [];
    try {
      reasons = (JSON.parse(d?.reasons ?? "[]") as unknown[]).map(String).filter((r) => !r.startsWith("AI research paused"));
    } catch {}
    const candidate = { ...JSON.parse(s.metrics), mint, symbol: t.symbol ?? "", name: t.name ?? "", source: s.source, pool: s.pool, sourceUrl: "" } as Candidate;
    return { candidate, reasons };
  }

  /** Forget a run that never got going (Claude went down before it started). */
  dropRun(id: number) {
    this.db.prepare("DELETE FROM research_runs WHERE id = ? AND status = 'running'").run(id);
  }

  /** What the scout did since a time: tokens seen, passed triage, researched, approved and held back. */
  scoutStats(sinceIso: string) {
    const one = (sql: string) => Number((this.db.prepare(sql).get(sinceIso) as { n: number }).n);
    return {
      tokensSeen: one("SELECT COUNT(DISTINCT mint) AS n FROM sightings WHERE seen_at >= ?"),
      passedTriage: one("SELECT COUNT(DISTINCT mint) AS n FROM decisions WHERE at >= ? AND passed = 1"),
      researched: one("SELECT COUNT(*) AS n FROM research_runs WHERE started_at >= ? AND status = 'done'"),
      approved: one("SELECT COUNT(*) AS n FROM research_runs WHERE started_at >= ? AND status = 'done' AND approved = 1"),
      heldBack: one("SELECT COUNT(*) AS n FROM research_runs WHERE started_at >= ? AND status = 'done' AND approved = 0"),
      failed: one(`SELECT COUNT(*) AS n FROM research_runs WHERE started_at >= ? AND status = 'failed' AND ${NOT_AI_PAUSE}`),
      /** Runs stopped because Claude couldn't serve requests. They aren't research, so the funnel leaves them out. */
      aiPaused: one(`SELECT COUNT(*) AS n FROM research_runs WHERE started_at >= ? AND NOT (${NOT_AI_PAUSE})`),
      researchedAll: one(`SELECT COUNT(*) AS n FROM research_runs WHERE started_at >= ? AND ${NOT_AI_PAUSE}`),
    };
  }

  close() {
    this.db.close();
  }
}
