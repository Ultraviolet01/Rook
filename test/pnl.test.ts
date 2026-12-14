import { describe, it, expect } from "vitest";
import { accumulate, moveOf, summarize, type Move } from "../src/pnl.js";
import { appPage } from "../src/app-ui.js";

const O = "Owner1111111111111111111111111111111111111";
describe("cost basis", () => {
  it("reads a SOL buy from a parsed transaction, fee excluded", () => {
    const tx = {
      blockTime: 100,
      meta: { err: null, fee: 5000, preBalances: [2e9, 0], postBalances: [1e9 - 5000, 0],
        preTokenBalances: [], postTokenBalances: [{ owner: O, mint: "M", uiTokenAmount: { uiAmount: 500 } }] },
      transaction: { message: { accountKeys: [{ pubkey: O }, "X"] } },
    };
    expect(moveOf(tx as any, O, "M")).toEqual({ t: 100, token: 500, sol: -1, stable: 0 });
  });
  it("averages cost and reduces it on sells", () => {
    const moves: Move[] = [
      { t: 1, token: 100, sol: -1, stable: 0 }, // 1 SOL at $100
      { t: 2, token: 100, sol: 0, stable: -300 }, // $300 in USDC
      { t: 3, token: -100, sol: 2, stable: 0 }, // sell half
    ];
    const r = accumulate(moves, () => 100);
    expect(r.qty).toBe(100);
    expect(r.cost).toBe(200);
    expect(r.unexplained).toBe(false);
  });
  it("values token-for-token buys at the market price, and flags what it can't price", () => {
    expect(accumulate([{ t: 1, token: 10, sol: 0, stable: 0 }], () => 100, () => 2).cost).toBe(20);
    expect(accumulate([{ t: 1, token: 10, sol: 0, stable: 0 }], () => 100).unexplained).toBe(true);
  });
  it("totals only holdings with a complete history", () => {
    const a = { totalUsd: 1000, holdings: [{ mint: "A", valueUsd: 600 }, { mint: "B", valueUsd: 400 }] } as any;
    const s = summarize(a, new Map([["A", { status: "complete", costUsd: 400, pnlUsd: 200, pnlPct: 50, firstBuyAt: null }], ["B", { status: "partial", costUsd: 10, pnlUsd: null, pnlPct: null, firstBuyAt: null }]]) as any);
    expect(s).toEqual({ pnlUsd: 200, pnlPct: 50, costUsd: 400, coveredPct: 60 });
  });
});

describe("portfolio screen", () => {
  it("shows total value, unrealized profit and each holding's gain", () => {
    const o: any = {
      wallet: { address: "Wa11et1111111111111111111111111111111111111", error: null, analytics: {
        totalUsd: 1000, change24hPct: 3.1, tokenCount: 2, unpricedCount: 0,
        pnl: { pnlUsd: 200, pnlPct: 50, costUsd: 400, coveredPct: 60 },
        holdings: [{ mint: "W", symbol: "WIF", amount: 120, valueUsd: 400, verdict: null }, { mint: "A", symbol: "BONKR", amount: 1.2e6, valueUsd: 600, verdict: "Strong early signals", cost: { status: "complete", costUsd: 400, pnlUsd: 200, pnlPct: 50 } }],
      } },
      memos: [{ mint: "A", symbol: "BONKR", memoId: "m1", approved: true, verdict: "Strong early signals", status: "done", startedAt: "2026-12-10T00:00:00Z" }], alerts: [], watchlist: [],
      scout: { last24h: { tokensSeen: 1284, passedTriage: 1, researched: 1, approved: 3, heldBack: 0, researchedAll: 41 }, lastHour: { tokensSeen: 1284, researchedAll: 41, approved: 3 } },
      feed: [
        { mint: "A", symbol: "BONKR", at: "2026-12-10T14:02:00Z", kind: "memo", memoId: "m1", memo: { verdict: "Strong early signals", why: "Deep liquidity, authorities revoked.", price: 0.000412, change24h: 18.4, spark: [1, 2, 3, 2, 4], poolCreatedAt: "2026-12-10T08:00:00Z", dex: "raydium", sources: 12 } },
        { mint: "D", symbol: "WOOF", at: "2026-12-10T13:00:00Z", kind: "drain", memoId: null, memo: null },
      ],
      activity: [
        { mint: "A", symbol: "BONKR", at: "2026-12-10T14:02:00Z", state: "alerted", detail: "Strong early signals", verdict: "Strong early signals", memoId: "m1" },
        { mint: "Z", symbol: "ZAPP", at: "2026-12-10T13:55:00Z", state: "dropped", detail: "Liquidity < $20K", verdict: null, memoId: null },
      ],
      settings: { verdicts: ["Strong early signals"], watchHoldings: false, highRiskOnHeld: true, walletScan: "allowed" },
      telegram: { connected: false },
      holdingMemos: { A: { memoId: "m1", verdict: "Strong early signals", approved: true, at: "2026-12-10T14:02:00Z" } },
      canResearch: true,
    };
    const html = appPage("ready", o);
    for (const t of ["Portfolio", "$1,000.00", "+$200.00", "Unrealized profit", "BONKR", "1.2M", "Strong early signals", "/memo/m1", "Paid $400.00", "Save changes", "Verdicts that alert", 'href="/token/W"', "Research this ›", "Raydium", "+18.4%", "12 sources", "Open memo", "Deep liquidity", "Liquidity dropped", "1,284 Seen", "41 Researched", "3 Approved", "/token/Z?from=activity", "Disconnect wallet", "Dropped", "Liquidity &lt; $20K", "<svg class=\"spark\""]) expect(html).toContain(t);
  });
  it("files an alert sent before its AI memo under its verdict's filter", () => {
    const o: any = {
      wallet: { address: null, error: null, analytics: null }, memos: [], alerts: [], watchlist: [],
      scout: { last24h: { tokensSeen: 0, passedTriage: 0, researched: 0, approved: 1, heldBack: 0, researchedAll: 0 }, lastHour: { tokensSeen: 0, researchedAll: 0, approved: 1 } },
      feed: [
        { mint: "P", symbol: "PEND", at: "2026-12-10T12:00:00Z", kind: "memo", memoId: null, memo: null, verdict: "Worth watching", calledAt: { usd: 1_240_000, kind: "FDV" } },
        { mint: "Q", symbol: "OLDR", at: "2026-12-10T11:00:00Z", kind: "memo", memoId: "m2", memo: { verdict: "High risk", why: "x", price: null, change24h: null, spark: [], poolCreatedAt: null, dex: null, sources: 3 }, verdict: null },
      ],
      activity: [], settings: { verdicts: ["Worth watching", "High risk"], watchHoldings: false, highRiskOnHeld: true, walletScan: "allowed" },
      telegram: { connected: false }, holdingMemos: {}, canResearch: true,
    };
    const cards = appPage("ready", o).split("<article").slice(1);
    const card = (sym: string) => cards.find((c) => c.includes(`>${sym}<`))!;
    expect(card("PEND")).toMatch(/^[^>]*data-v="watch"/);
    expect(card("PEND")).toContain("Worth watching");
    expect(card("OLDR")).toMatch(/^[^>]*data-v="risk"/);
    // The figure saved with the alert; older alerts say it wasn't recorded rather than showing today's number.
    expect(card("PEND")).toContain("FDV when called: $1.24M");
    expect(card("OLDR")).toContain("Market cap when called: not recorded");
    // A memo-less alert says why it's sparse and links to the token page; chips count their alerts.
    expect(card("PEND")).toContain("AI memo pending");
    expect(card("PEND")).toContain('data-href="/token/P?from=alerts"');
    expect(card("PEND")).toContain("Token details");
    const html = appPage("ready", o);
    expect(html).toContain(">Watch 1<");
    expect(html).toContain(">Strong 0<");
    expect(html).toContain(">All 2<");
  });
});

import { Store } from "../src/store.js";
describe("agent activity feed", () => {
  it("lists research outcomes and triage drops, newest first", () => {
    const s = new Store(":memory:");
    const t = (m: number) => new Date(Date.UTC(2026, 11, 10, 12, m)).toISOString();
    s.recordDecision({ candidate: { mint: "DROP" } as any, trigger: null, passed: false, selected: false, score: 0, reasons: ["liquidity $3,000 < $15,000"] }, t(1));
    const a = s.startRun("OK", "new_pool", t(2));
    s.finishRun(a, t(3), { status: "done", verdict: "Worth watching", memoDir: "/m/OK-1", issues: 0, approved: true, gateReasons: [] });
    const b = s.startRun("HELD", "new_pool", t(4));
    s.finishRun(b, t(5), { status: "done", verdict: "Strong early signals", memoDir: "/m/HELD-1", issues: 2, approved: false, gateReasons: ["2 figures uncited"] });
    const rows = s.activity(t(0));
    expect(rows.map((r) => [r.mint, r.state, r.detail])).toEqual([
      ["HELD", "held", "Gate: 2 figures uncited"],
      ["OK", "alerted", "Worth watching"],
      ["DROP", "dropped", "Liquidity $3,000 < $15,000"],
    ]);
    expect(rows[1].memoId).toBe("OK-1");
  });

  it("saves the market cap when called with each run, and leaves older runs without one", () => {
    const s = new Store(":memory:");
    const t = (m: number) => new Date(Date.UTC(2026, 11, 10, 12, m)).toISOString();
    const a = s.startRun("NEW", "new_pool", t(2));
    s.finishRun(a, t(3), { status: "done", verdict: "Worth watching", memoDir: "", issues: 0, approved: true, gateReasons: [], calledAt: { usd: 84_500, kind: "FDV" } });
    const b = s.startRun("OLD", "new_pool", t(1));
    s.finishRun(b, t(1), { status: "done", verdict: "Worth watching", memoDir: "/m/OLD-1", issues: 0, approved: true, gateReasons: [] });
    expect(s.approvedRuns(t(0)).map((r) => [r.mint, r.called_usd, r.called_kind])).toEqual([["NEW", 84_500, "FDV"], ["OLD", null, null]]);
  });

  it("doesn't show tokens as failed when only the AI research was paused", () => {
    const s = new Store(":memory:");
    const t = (m: number) => new Date(Date.UTC(2026, 11, 10, 12, m)).toISOString();
    const msg = "AI research is temporarily unavailable; it resumes automatically.";
    // Older rows: the outage was stored as a failed run, twice for one token.
    for (const m of [1, 3]) { const id = s.startRun("OLD", "new_launch", t(m)); s.finishRun(id, t(m), { status: "failed", error: msg }); }
    // New rows: stored as paused, then the scout keeps triaging while the AI is out.
    const p = s.startRun("NEW", "new_launch", t(5));
    s.finishRun(p, t(5), { status: "paused", error: msg });
    s.recordDecision({ candidate: { mint: "NEW" } as any, trigger: "new_launch", passed: true, selected: false, score: 9, reasons: ["liquidity ok", "AI research paused: temporarily unavailable"] }, t(6));
    s.recordDecision({ candidate: { mint: "Q" } as any, trigger: "new_launch", passed: true, selected: false, score: 8, reasons: ["liquidity ok", "AI research paused: temporarily unavailable"] }, t(7));
    // A manual Research press during the outage, and a real failure, for contrast.
    const w = s.startRun("WEB", "web:1", t(8));
    s.finishRun(w, t(8), { status: "paused", error: msg });
    const f = s.startRun("BAD", "new_launch", t(9));
    s.finishRun(f, t(9), { status: "failed", error: "CoinGecko returned 500" });
    const rows = s.activity(t(0));
    expect(rows.map((r) => [r.mint, r.state])).toEqual([
      ["BAD", "failed"],
      ["WEB", "paused"],
      ["Q", "waiting"],
      ["NEW", "waiting"],
      ["OLD", "waiting"],
    ]);
    expect(rows.find((r) => r.mint === "NEW")!.detail).toMatch(/AI research paused/);
    expect(s.trail("OLD").run!.status).toBe("paused");
    // Paused runs aren't research: they don't use the hourly budget, the cooldown, or the funnel.
    expect(s.researchedSince(t(0))).toBe(0);
    expect(s.hoursSinceResearch("NEW")).toBeNull();
    const st = s.scoutStats(t(0));
    expect([st.researchedAll, st.failed, st.aiPaused]).toEqual([1, 1, 4]);
  });
});
