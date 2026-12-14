import { describe, expect, it } from "vitest";
import { parsePools } from "../src/feeds.js";
import { ALERTED_NO_MEMO, runCycle } from "../src/scout.js";
import { MEMO_PENDING, Store } from "../src/store.js";
import { DEFAULT_RULES, evaluate, spikeRatio, triage } from "../src/triage.js";
import { MINT_A, MINT_B, MINT_C, NOW, newPools, trendingPools } from "./fixtures/pools.js";

const cands = () => [...parsePools(newPools, "new_pools", "u1", NOW), ...parsePools(trendingPools, "trending_pools", "u2", NOW)];
const fresh = { hoursSinceResearch: () => null, researchedLastHour: 0 };

describe("parsePools", () => {
  it("normalises pools and picks the non-SOL side as the subject", () => {
    const c = cands();
    expect(c.map((x) => x.mint)).toEqual([MINT_A, MINT_B, MINT_C]);
    expect(c[0]).toMatchObject({ symbol: "AAA", liquidityUsd: 84000, volumeH1: 52000, txH1: 235, buyersH1: 88, dex: "raydium" });
    expect(c[0].ageHours).toBeCloseTo(3);
    expect(c[1].symbol).toBe("BBB");
  });
  it("tolerates missing fields", () => {
    expect(parsePools({ data: [{ attributes: {}, relationships: {} }] }, "new_pools", "u", NOW)).toEqual([]);
    expect(parsePools(null, "new_pools", "u", NOW)).toEqual([]);
  });
});

describe("triage", () => {
  it("passes a healthy new launch and explains why", () => {
    const d = evaluate(cands()[0], DEFAULT_RULES, fresh);
    expect(d).toMatchObject({ passed: true, trigger: "new_launch" });
    expect(d.reasons.join(" ")).toMatch(/liquidity \$84,000/);
  });
  it("rejects wash trading: many trades from very few buyers", () => {
    const c = { ...cands()[0], txH1: 5983, buyersH1: 22 }; // shape seen in live data
    const d = evaluate(c, DEFAULT_RULES, fresh);
    expect(d.passed).toBe(false);
    expect(d.reasons.join(" ")).toMatch(/272 trades per buyer in 1h looks like wash trading/);
  });
  it("doesn't research a token whose buyer count is missing", () => {
    const d = evaluate({ ...cands()[0], buyersH1: null }, DEFAULT_RULES, fresh);
    expect(d.passed).toBe(false);
    expect(d.reasons.join(" ")).toMatch(/buyer count unavailable/);
  });
  it("rejects thin liquidity with the failing rule", () => {
    const d = evaluate(cands()[1], DEFAULT_RULES, fresh);
    expect(d.passed).toBe(false);
    expect(d.reasons.join(" ")).toMatch(/liquidity \$4,200 < \$15,000/);
  });
  it("treats older trending tokens as traction and computes the spike", () => {
    const c = cands()[2];
    expect(spikeRatio(c)).toBeCloseTo(410000 / (1900000 / 24));
    expect(evaluate(c, DEFAULT_RULES, fresh)).toMatchObject({ passed: true, trigger: "traction" });
  });
  it("rejects an older token without traction", () => {
    const c = { ...cands()[2], source: "new_pools" as const, volumeH1: 50000, volumeH24: 1900000 };
    expect(evaluate(c, DEFAULT_RULES, fresh).reasons.join(" ")).toMatch(/no traction/);
  });
  it("a rising (not trending) older token needs a volume spike", () => {
    const base = { ...cands()[2], source: "rising_pools" as const };
    expect(evaluate({ ...base, volumeH1: 410000, volumeH24: 1900000 }, DEFAULT_RULES, fresh)).toMatchObject({ passed: true, trigger: "traction" });
    expect(evaluate({ ...base, volumeH1: 50000, volumeH24: 1900000 }, DEFAULT_RULES, fresh).reasons.join(" ")).toMatch(/no traction/);
  });
  it("reserves a slot for a rising token even when higher scores fill the budget", () => {
    const strong = (i: number) => ({ ...cands()[2], mint: `T${i}`, source: "trending_pools" as const, liquidityUsd: 5_000_000 });
    const rising = { ...cands()[2], mint: "R1", source: "rising_pools" as const, volumeH1: 410000, volumeH24: 1900000 };
    const ds = triage([strong(1), strong(2), rising], { ...DEFAULT_RULES, maxResearchPerHour: 2 }, fresh);

    expect(ds.find((d) => d.candidate.mint === "R1")!.selected).toBe(true);
    expect(ds.filter((d) => d.selected)).toHaveLength(2);
  });
  it("honours the cooldown", () => {
    const d = evaluate(cands()[0], DEFAULT_RULES, { hoursSinceResearch: () => 2, researchedLastHour: 0 });
    expect(d.reasons.join(" ")).toMatch(/cooldown/);
  });
  it("selects by score within the hourly budget", () => {
    const ds = triage(cands(), { ...DEFAULT_RULES, maxResearchPerHour: 1 }, fresh);
    expect(ds.filter((d) => d.selected).map((d) => d.candidate.mint)).toEqual([MINT_C]);
    expect(ds.find((d) => d.candidate.mint === MINT_A)!.reasons).toContain("hourly research budget used");
  });
});

describe("runCycle", () => {
  it("stores sightings and decisions, researches selected tokens, then respects cooldown", async () => {
    const store = new Store(":memory:");
    let t = NOW;
    const researched: string[] = [];
    const deps = {
      store,
      now: () => t,
      fetch: async () => ({ candidates: cands(), errors: [] }),
      research: async (c: { mint: string }) => { researched.push(c.mint); return { verdict: "Worth watching", approved: true, gateReasons: [], memoDir: "m", issues: 0 }; },
    };
    const r1 = await runCycle(deps);
    expect(researched.sort()).toEqual([MINT_A, MINT_C].sort());
    expect(r1.researched.every((x) => x.verdict === "Worth watching")).toBe(true);

    t += 10 * 60_000; // ten minutes later: both are cooling down
    const r2 = await runCycle(deps);
    expect(r2.decisions.filter((d) => d.selected)).toEqual([]);
    expect(researched).toHaveLength(2);

    const n = store.db.prepare("SELECT COUNT(*) AS n FROM decisions").get() as { n: number };
    expect(Number(n.n)).toBe(6);
    store.close();
  });

  it("records a failed research run and does not count it toward cooldown", async () => {
    const store = new Store(":memory:");
    const r = await runCycle({
      store, now: () => NOW,
      fetch: async () => ({ candidates: [cands()[0]], errors: ["trending_pools: HTTP 429"] }),
      research: async () => { throw new Error("boom"); },
    });
    expect(r.errors).toEqual(["trending_pools: HTTP 429"]);
    expect(r.researched[0]).toMatchObject({ mint: MINT_A, error: "boom" });
    expect(store.hoursSinceResearch(MINT_A, NOW)).toBeNull();
    store.close();
  });

  it("runs Claude only on tokens that pass the safety pre-screen; the rest wait for on-demand research", async () => {
    const store = new Store(":memory:");
    let t = NOW;
    const researched: string[] = [], screened: string[] = [];
    const deps = {
      store, now: () => t,
      fetch: async () => ({ candidates: cands(), errors: [] }),
      prescreen: async (c: { mint: string }) => { screened.push(c.mint); return c.mint === MINT_A ? { ok: true, reasons: [], retryMinutes: 0 } : { ok: false, reasons: ["mint authority is live"], retryMinutes: 360 }; },
      research: async (c: { mint: string }) => { researched.push(c.mint); return { verdict: "Worth watching", approved: true, gateReasons: [], memoDir: "m", issues: 0 }; },
    };
    const r = await runCycle(deps);
    expect(researched).toEqual([MINT_A]);
    const c = r.decisions.find((x) => x.candidate.mint === MINT_C)!;
    expect(c).toMatchObject({ passed: true, selected: false });
    expect(c.reasons[0]).toBe("safety check: mint authority is live");
    expect(store.trail(MINT_C).decision!.reasons.at(-1)).toMatch(/^no AI research/);
    // An hour later it isn't re-screened (6h wait) and still isn't researched.
    t += 3_600_000; screened.length = 0;
    await runCycle(deps);
    expect(screened).not.toContain(MINT_C);
    expect(researched).toEqual([MINT_A]);
    store.close();
  });

  it("keeps scouting when AI research is paused, and stops a cycle's research when Claude fails mid-way", async () => {
    const { AiUnavailable } = await import("../src/ai-guard.js");
    const store = new Store(":memory:");
    let calls = 0;
    const r = await runCycle({
      store, now: () => NOW,
      fetch: async () => ({ candidates: cands(), errors: [] }),
      aiPaused: () => "temporarily unavailable",
      research: async () => { calls++; return { verdict: null, approved: false, gateReasons: [], memoDir: "", issues: 0 }; },
    });
    expect(calls).toBe(0);
    expect(r.decisions.filter((d) => d.passed).every((d) => !d.selected && d.reasons.at(-1)!.startsWith("AI research paused"))).toBe(true);

    const store2 = new Store(":memory:");
    const r2 = await runCycle({
      store: store2, now: () => NOW,
      fetch: async () => ({ candidates: cands(), errors: [] }),
      research: async () => { calls++; throw new AiUnavailable(NOW + 1, "credit"); },
    });
    expect(calls).toBe(1); // the second selected token isn't tried
    expect(r2.researched).toEqual([]);
    // The outage isn't a finding about the tokens: no failed run, and every token that was queued keeps its
    // triage result, marked as waiting for AI research.
    expect(store2.db.prepare("SELECT status FROM research_runs").all().map((x: any) => x.status)).toEqual(["paused"]);
    const queued = r2.decisions.filter((d) => d.selected).map((d) => d.candidate.mint);
    expect(queued.length).toBeGreaterThan(1);
    for (const m of queued) {
      const t = store2.trail(m).decision!;
      expect([t.passed, t.selected, t.reasons.at(-1)]).toEqual([true, false, "AI research paused: temporarily unavailable"]);
    }
    expect(store2.activity(new Date(NOW - 3_600_000).toISOString()).filter((a) => queued.includes(a.mint)).map((a) => a.state))
      .toEqual(queued.map(() => "waiting"));
    store.close(); store2.close();
  });

  it("still alerts tokens that cleared every safety check while AI is paused, and doesn't go back for their memos", async () => {
    const store = new Store(":memory:");
    let t = NOW, down = true;
    const alerted: string[] = [], researched: string[] = [];
    const deps = {
      store, now: () => t,
      fetch: async () => ({ candidates: cands(), errors: [] }),
      prescreen: async () => ({ ok: true, reasons: [], retryMinutes: 0, ledger: {} as never }),
      aiPaused: () => (down ? "temporarily unavailable" : null),
      alertWithoutMemo: async (c: { mint: string }) => { alerted.push(c.mint); return { verdict: "Worth watching", approved: true, gateReasons: [], memoDir: "", issues: 0, calledAt: { usd: 80_878, kind: "FDV" as const } }; },
      research: async (c: { mint: string }) => { researched.push(c.mint); return { verdict: "Worth watching", approved: true, gateReasons: [], memoDir: `memos/${c.mint}`, issues: 0 }; },
    };
    const r = await runCycle(deps);
    const picked = r.decisions.filter((d) => d.selected).map((d) => d.candidate.mint);
    expect(picked.length).toBeGreaterThan(1);
    expect(alerted.sort()).toEqual([...picked].sort());
    expect(researched).toEqual([]); // no AI call while paused
    for (const m of picked) expect(store.trail(m).decision!.reasons.at(-1)).toBe(ALERTED_NO_MEMO);
    const runs = store.db.prepare("SELECT status, approved, memo_dir, gate_reasons FROM research_runs").all() as any[];
    expect(runs.map((x) => [x.status, x.approved, x.memo_dir])).toEqual(picked.map(() => ["done", 1, null]));
    expect(runs.every((x) => JSON.parse(x.gate_reasons)[0] === MEMO_PENDING)).toBe(true);
    // The valuation at the call is saved, so the alerts page and later cards can show it.
    expect(store.db.prepare("SELECT called_usd, called_kind FROM research_runs").all().map((x: any) => [x.called_usd, x.called_kind])).toEqual(picked.map(() => [80_878, "FDV"]));
    const act = store.activity(new Date(NOW - 3_600_000).toISOString()).filter((a) => picked.includes(a.mint));
    expect(act.map((a) => [a.state, a.detail])).toEqual(picked.map(() => ["alerted", "Worth watching · AI memo pending"]));

    // Claude is back: those alerts stay as sent, with no memo run for them.
    t += 10 * 60_000; down = false;
    await runCycle(deps);
    expect(researched.filter((m) => picked.includes(m))).toEqual([]);
    expect(store.activity(new Date(NOW - 3_600_000).toISOString()).filter((a) => picked.includes(a.mint)).map((a) => a.detail))
      .toEqual(picked.map(() => "Worth watching · AI memo pending"));
    store.close();
  });

  it("alerts the rest of the queue with the memo pending when Claude fails mid-cycle", async () => {
    const { AiUnavailable } = await import("../src/ai-guard.js");
    const store = new Store(":memory:");
    let calls = 0;
    const alerted: string[] = [];
    const r = await runCycle({
      store, now: () => NOW,
      fetch: async () => ({ candidates: cands(), errors: [] }),
      prescreen: async () => ({ ok: true, reasons: [], retryMinutes: 0, ledger: {} as never }),
      alertWithoutMemo: async (c) => { alerted.push(c.mint); return { verdict: "Worth watching", approved: true, gateReasons: [], memoDir: "", issues: 0 }; },
      research: async () => { calls++; throw new AiUnavailable(NOW + 1, "credit"); },
    });
    const queued = r.decisions.filter((d) => d.selected).map((d) => d.candidate.mint);
    expect(calls).toBe(1);
    expect(alerted.sort()).toEqual([...queued].sort());
    // One run per token, each a sent alert: no failed or paused rows.
    expect(store.db.prepare("SELECT status FROM research_runs").all().map((x: any) => x.status)).toEqual(queued.map(() => "done"));
    for (const m of queued) expect(store.trail(m).decision!.reasons.at(-1)).toBe(ALERTED_NO_MEMO);
    store.close();
  });

  it("retries a pre-screen that couldn't run within minutes, not hours", async () => {
    const store = new Store(":memory:");
    let t = NOW, down = true;
    const screened: string[] = [], researched: string[] = [];
    const deps = {
      store, now: () => t,
      fetch: async () => ({ candidates: cands(), errors: [] }),
      prescreen: async (c: { mint: string }) => { screened.push(c.mint); if (down) throw new Error("RPC timeout"); return { ok: true, reasons: [], retryMinutes: 0 }; },
      research: async (c: { mint: string }) => { researched.push(c.mint); return { verdict: "Worth watching", approved: true, gateReasons: [], memoDir: "m", issues: 0 }; },
    };
    await runCycle(deps);
    expect(researched).toEqual([]);
    expect(store.trail(MINT_A).decision!.reasons).toContain("re-check after 10 min");
    t += 5 * 60_000; screened.length = 0;
    await runCycle(deps); // still inside the 10-minute wait
    expect(screened).toEqual([]);
    t += 6 * 60_000; down = false;
    await runCycle(deps); // the source is back: screened again and researched
    expect(researched.sort()).toEqual([MINT_A, MINT_C].sort());
    store.close();
  });
});
