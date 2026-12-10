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
        holdings: [{ mint: "A", symbol: "BONKR", amount: 1.2e6, valueUsd: 600, verdict: "Strong early signals", cost: { status: "complete", costUsd: 400, pnlUsd: 200, pnlPct: 50 } }],
      } },
      memos: [{ mint: "A", symbol: "BONKR", memoId: "m1", approved: true, verdict: "Strong early signals", status: "done", startedAt: "2026-12-10T00:00:00Z" }], alerts: [], watchlist: [],
      scout: { last24h: { tokensSeen: 1, passedTriage: 1, researched: 1, approved: 1, heldBack: 0 } },
      settings: { verdicts: ["Strong early signals"], watchHoldings: false, highRiskOnHeld: true, walletScan: "allowed" },
      telegram: { connected: false },
    };
    const html = appPage("ready", o);
    for (const t of ["Portfolio", "$1,000.00", "+$200.00", "Unrealized profit", "BONKR", "1.2M", "Strong early signals", "/memo/m1", "Paid $400.00", "Save changes", "Verdicts that alert"]) expect(html).toContain(t);
  });
});
