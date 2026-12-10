import { describe, expect, it } from "vitest";
import { checkValue, landingPage, memoFacts, memoPage } from "../src/ui.js";

const ev = [
  { id: "E1", tool: "solana_mint_account", source: "rpc", fetchedAt: "t", data: { mintAuthority: null, freezeAuthority: null, extensions: [] } },
  { id: "E2", tool: "onchain_token", source: "cg", fetchedAt: "t", data: { name: "Test", symbol: "TST", price_usd: "0.0031", market_cap_usd: "3100000", volume_usd: { h24: "600000" } } },
  { id: "E3", tool: "onchain_token_pools", source: "cg", fetchedAt: "t", data: [{ reserve_usd: "300000", locked_liquidity_pct: "99.5", price_change_pct_24h: "12" }] },
  { id: "E4", tool: "onchain_pool_trades", source: "cg", fetchedAt: "t", data: { clustering: { top5_buy_share_pct: 41.4, blocks_with_3plus_buyers: 0, unique_buyers: 110 } } },
];
const memo = (gate: string) => `Some note.\n\n# Test (TST): due-diligence memo\n**Verdict:** Worth watching. Clean checks [E1].\n\n---\n\n${gate}\n`;

describe("web UI", () => {
  it("reads every headline figure from the evidence, with its id", () => {
    const f = memoFacts(ev as any);
    expect(f.symbol.value).toBe("TST");
    expect(f.liquidity).toEqual({ value: 300000, ev: "E3" });
    expect(f.lpLockedPct.value).toBe(99.5);
    expect(f.top5BuyerPct.ev).toBe("E4");
    expect(checkValue(f.checks.find((c) => c.id === "mint")!)).toBe("Revoked");
  });
  it("shows an approved memo with its verdict and no model preamble", () => {
    const html = memoPage({ id: "x", mint: "M", report: memo("**Gate: approved** (Worth watching)."), evidence: ev as any, anchored: false });
    expect(html).toContain("Worth watching");
    expect(html).not.toContain("Some note.");
    expect(html).not.toContain("Held back");
  });
  it("marks a held-back memo and hides the swap link", () => {
    const html = memoPage({ id: "x", mint: "M", report: memo("**Gate: not approved.** 1 figure(s) failed."), evidence: ev as any, anchored: false });
    expect(html).toContain("Held back");
    expect(html).not.toContain("jup.ag");
  });
  it("landing is an invitation: no live counters", () => {
    const html = landingPage();
    expect(html).not.toMatch(/right now|Launches seen|Alerts sent|sample memo/i);
    expect(html).toContain('href="/overview"');
  });
});

import { appPage as appPageForJs } from "../src/app-ui.js";
describe("app page script", () => {
  it("is valid JavaScript", () => {
    const scripts = [...appPageForJs("connect", null).matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    expect(scripts.length).toBe(2); // the page's own script, then the shared motion script
    for (const js of scripts) expect(() => new Function(js)).not.toThrow();
  });
});

import { tokenPage } from "../src/app-ui.js";
describe("token page", () => {
  const market = { mint: "MINT1111111111111111111111111111111", name: "Neuralese", symbol: "NEURALESE", image: null, price: 0.0000304, change24h: -64, marketCap: null, fdv: 30471, liquidity: 6692, volume24h: 83031, poolCreatedAt: "2026-06-09T19:19:51Z", dex: "pumpswap", chart: { day: [[1, 1], [2, 2]] as [number, number][], month: [] } };
  const position: any = { mint: market.mint, symbol: "NEURALESE", name: "Neuralese", amount: 25e6, valueUsd: 928.53, priceUsd: 0.00003, change24hPct: -64, verdict: null, cost: { status: "complete", costUsd: 564.32, pnlUsd: 364.21, pnlPct: 64.5, firstBuyAt: "2026-12-10T04:29:53Z" } };
  it("offers research when Rook hasn't looked at the token", () => {
    const html = tokenPage({ mint: market.mint, market, marketError: null, position, memo: null, canResearch: true, address: null });
    for (const t of ["Neuralese", "‹ Portfolio", "Your position", "$928.53", "Paid", "$564.32", "+$364.21", "Rook hasn't researched NEURALESE yet", `data-research="${market.mint}"`, "Liquidity", "$6.7K", "PumpSwap", "1D", "1M"]) expect(html).toContain(t);
    for (const m of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) expect(() => new Function(m[1])).not.toThrow();
  });
  it("shows the verdict, checks and memo link when there is a memo", () => {
    const summary: any = { verdict: "Worth watching", why: "Deep liquidity.", checks: [{ label: "Mint authority", value: "revoked", status: "pass" }], sources: 12, heldReason: null };
    const html = tokenPage({ mint: market.mint, market, marketError: null, position: null, memo: { memoId: "m1", at: new Date().toISOString(), approved: true, summary }, canResearch: true, address: null });
    for (const t of ["Worth watching", "Deep liquidity.", "Mint authority", "revoked", "/memo/m1", "12 sources"]) expect(html).toContain(t);
    expect(html).not.toContain("Research again");
  });
});
