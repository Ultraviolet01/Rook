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
CREATE INDEX IF NOT EXISTS idx_sightings_mint ON sightings (mint, seen_at);
`;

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
    f: { status: "done" | "failed"; verdict?: string | null; approved?: boolean; gateReasons?: string[]; memoDir?: string; issues?: number; error?: string },
  ) {
    this.db
      .prepare("UPDATE research_runs SET finished_at = ?, status = ?, verdict = ?, memo_dir = ?, issues = ?, error = ?, approved = ?, gate_reasons = ? WHERE id = ?")
      .run(at, f.status, f.verdict ?? null, f.memoDir ?? null, f.issues ?? null, f.error ?? null,
        f.approved === undefined ? null : f.approved ? 1 : 0, f.gateReasons ? JSON.stringify(f.gateReasons) : null, id);
  }

  /** Hours since the latest research run for this mint (any status but failed), or null. */
  hoursSinceResearch(mint: string, now = Date.now()): number | null {
    const row = this.db
      .prepare("SELECT started_at FROM research_runs WHERE mint = ? AND status != 'failed' ORDER BY started_at DESC LIMIT 1")
      .get(mint) as { started_at: string } | undefined;
    return row ? (now - Date.parse(row.started_at)) / 3_600_000 : null;
  }

  researchedSince(iso: string): number {
    const row = this.db.prepare("SELECT COUNT(*) AS n FROM research_runs WHERE started_at >= ? AND status != 'failed'").get(iso) as { n: number };
    return Number(row.n);
  }

  close() {
    this.db.close();
  }
}
