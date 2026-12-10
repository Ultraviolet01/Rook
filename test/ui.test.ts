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
    const js = appPageForJs("connect", null).match(/<script>([\s\S]*)<\/script>/)![1];
    expect(() => new Function(js)).not.toThrow();
  });
});
