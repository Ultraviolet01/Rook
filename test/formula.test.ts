import { describe, expect, it } from "vitest";
import { EvidenceLedger } from "../src/evidence.js";
import { evaluate, parseFormula, sameFunction } from "../src/formula.js";
import { checkGrounding, chronology, orientation } from "../src/grounding.js";

describe("restricted formula parser", () => {
  it("parses arithmetic with operands and respects precedence", () => {
    expect(evaluate(parseFormula("(a - b) / b * 100"), { a: 6, b: 8 })).toBe(-25);
    expect(evaluate(parseFormula("-a + 2 * (b - 1)"), { a: 1, b: 3 })).toBe(3);
    expect(evaluate(parseFormula("1e2 * a"), { a: 2 })).toBe(200);
  });
  it("rejects anything but numbers, operands, + - * / and parentheses", () => {
    for (const bad of ["a ** 2", "Math.max(a,b)", "a; b", "a / (b", "a b", "process.exit()"]) expect(() => parseFormula(bad)).toThrow();
  });
  it("tells a formula that is the metric from one that only matches at the real inputs", () => {
    const ratio = (e: Record<string, number>) => (e.a / e.b) * 100;
    expect(sameFunction("a / b * 100", ["a", "b"], ratio)).toBe(true);
    expect(sameFunction("100 * a / b", ["a", "b"], ratio)).toBe(true);
    expect(sameFunction("a / b * 100 * 0 + 4", ["a", "b"], ratio)).toBe(false); // the review's example
    expect(sameFunction("b / a * 100", ["a", "b"], ratio)).toBe(false);
    expect(sameFunction("a - b", ["a", "b"], ratio)).toBe(false);
  });
});

describe("observation order", () => {
  it("knows which observation is current", () => {
    expect(chronology("E2.price_usd", "E2.price_24h_ago_usd")).toBe(1);
    expect(chronology("E1.market_data.ath", "E1.market_data.current_price")).toBe(-1);
    expect(chronology("E8.rows[0][4]", "E8.rows[1][4]")).toBe(1); // OHLCV rows are newest first
    expect(chronology("E2.price_usd", "E3.price_usd")).toBeNull(); // two "current" prices: can't tell
  });
  it("reads a change's direction from the formula", () => {
    const c = (formula: string) => ({ label: "change", formula, inputs: [{ name: "a", ref: "E8.rows[0][5]" }, { name: "b", ref: "E8.rows[1][5]" }] });
    expect(orientation(c("(a - b) / b * 100"))).toBe(1);
    expect(orientation(c("(1 - (a / b)) * 100"))).toBe(-1); // size of a fall, as a real production memo wrote it
    expect(orientation(c("a / b * 100"))).toBeUndefined();
  });
});

describe("grounding with formula structure (review round 7)", () => {
  const liq = { name: "a", ref: "E1[0].reserve_usd", value: 40000 };
  const cap = { name: "b", ref: "E2.market_cap_usd", value: 1000000 };
  const vol = { name: "b", ref: "E2.volume_usd_24h", value: 1000000 };
  const mk = (label: string, formula: string, inputs: object[], result: number) => {
    const l = new EvidenceLedger();
    l.add("onchain_token_pools", "u", [{ reserve_usd: "40000" }]);
    l.add("onchain_token", "u", { market_cap_usd: "1000000", volume_usd_24h: "1000000", price_usd: "6", price_24h_ago_usd: "8" });
    l.add("calculate", "c", { label, formula, inputs, result });
    return l;
  };
  it("rejects a formula that returns a constant even when its result matches", () => {
    expect(checkGrounding("Liquidity is 4% of market cap [E3].", mk("liquidity / mcap %", "a / b * 100", [liq, cap], 4))).toEqual([]);
    expect(checkGrounding("Liquidity is 4% of market cap [E3].", mk("liquidity / mcap %", "a / b * 100 * 0 + 4", [liq, cap], 4))[0].reason).toMatch(/liquidity ratio/);
  });
  it("doesn't accept volume as the denominator of a liquidity / market-cap claim", () => {
    expect(checkGrounding("Liquidity is 4% of market cap [E3].", mk("liquidity / mcap %", "a / b * 100", [liq, vol], 4))[0].reason).toMatch(/liquidity ratio/);
    // Liquidity against volume is its own metric, accepted when that's what the label and claim say.
    expect(checkGrounding("Liquidity is 4% of 24h volume [E3].", mk("liquidity / volume %", "a / b * 100", [liq, vol], 4))).toEqual([]);
  });
  it("needs the current price in the numerator and the earlier one as the base", () => {
    const now = { name: "a", ref: "E2.price_usd", value: 5.92 }, then = { name: "b", ref: "E2.price_24h_ago_usd", value: 8 };
    expect(checkGrounding("Price fell 26.0% in 24h [E3].", mk("24h price change %", "(a - b) / b * 100", [now, then], -26))).toEqual([]);
    // Roles swapped: (then - now) / now = 33.3%, a "rise" computed from the wrong base.
    expect(checkGrounding("Price rose 35.1% in 24h [E3].", mk("24h price change %", "(b - a) / a * 100", [now, then], 35.135))).not.toEqual([]);
    // Two prices whose order can't be told apart are not a verifiable change.
    const other = { name: "b", ref: "E2.price_usd_pool2", value: 8.125 };
    expect(checkGrounding("Price fell 26.2% [E3].", mk("price change %", "(a - b) / b * 100", [now, other], -26.15))).not.toEqual([]);
  });
});
