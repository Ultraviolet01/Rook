import { describe, expect, it } from "vitest";
import { EvidenceLedger } from "../src/evidence.js";
import { equivalent, evaluate, parseFormula } from "../src/formula.js";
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
    const ratio = "a / b * 100";
    expect(equivalent("a / b * 100", ratio)).toBe(true);
    expect(equivalent("100 * a / b", ratio)).toBe(true);
    expect(equivalent("(a * 2) / (b * 2) * 100", ratio)).toBe(true);
    expect(equivalent("a / b * 100 * 0 + 4", ratio)).toBe(false); // the review's example
    expect(equivalent("b / a * 100", ratio)).toBe(false);
    expect(equivalent("a - b", ratio)).toBe(false);
    expect(equivalent("(1 - (a / b)) * 100", "(b - a) / b * 100")).toBe(true);
  });
  it("is exact, not sampled: a formula built to agree at many points still fails", () => {
    // Agrees with a/b*100 whenever (a-1)(a-2)...(a-6) = 0, and nowhere else.
    expect(equivalent("a / b * 100 + (a - 1) * (a - 2) * (a - 3) * (a - 4) * (a - 5) * (a - 6) * 0.000001", "a / b * 100")).toBe(false);
    expect(equivalent("a * 0 + b * 0 + 100", "a + b")).toBe(false);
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

describe("every derived metric has a definition, and unknown ones fail closed (review round 8)", () => {
  const led = (data: object, calc: object) => { const l = new EvidenceLedger(); l.add("src", "u", data); l.add("calculate", "c", calc); return l; };
  it("holder concentration must sum the holder percentages (the review's a*0+b*0+100)", () => {
    const data = { holders: [{ percentage: 30 }, { percentage: 20 }] };
    const ins = [{ name: "a", ref: "E1.holders[0].percentage", value: 30 }, { name: "b", ref: "E1.holders[1].percentage", value: 20 }];
    expect(checkGrounding("The top two holders own 50% [E2].", led(data, { label: "top 2 holder share %", formula: "a + b", inputs: ins, result: 50 }))).toEqual([]);
    expect(checkGrounding("The top two holders own 100% [E2].", led(data, { label: "top 2 holder share %", formula: "a * 0 + b * 0 + 100", inputs: ins, result: 100 }))[0].reason).toMatch(/holder concentration/);
  });
  it("buy/sell split must be one side over both", () => {
    const data = { buy_volume_usd: 60, sell_volume_usd: 40 };
    const ins = [{ name: "a", ref: "E1.buy_volume_usd", value: 60 }, { name: "b", ref: "E1.sell_volume_usd", value: 40 }];
    expect(checkGrounding("Buys were 60% of volume [E2].", led(data, { label: "buy share %", formula: "a / (a + b) * 100", inputs: ins, result: 60 }))).toEqual([]);
    expect(checkGrounding("Buys were 60% of volume [E2].", led(data, { label: "buy share %", formula: "a / 100 * 100", inputs: ins.slice(0, 1), result: 60 }))[0].reason).toMatch(/buy\/sell/);
  });
  it("supply share must be the part over the total", () => {
    const data = { circulating_supply: 400, max_supply: 1000 };
    const ins = [{ name: "a", ref: "E1.circulating_supply", value: 400 }, { name: "b", ref: "E1.max_supply", value: 1000 }];
    expect(checkGrounding("Circulating supply is 40% of the max [E2].", led(data, { label: "circulating supply %", formula: "a / b * 100", inputs: ins, result: 40 }))).toEqual([]);
    expect(checkGrounding("Circulating supply is 250% of the max [E2].", led(data, { label: "circulating supply %", formula: "b / a * 100", inputs: ins, result: 250 }))[0].reason).toMatch(/supply/);
  });
  it("a transfer fee in percent must be basis points / 100", () => {
    const data = { transfer_fee_bps: 150 };
    const ins = [{ name: "a", ref: "E1.transfer_fee_bps", value: 150 }];
    expect(checkGrounding("Every transfer pays a 1.5% transfer fee [E2].", led(data, { label: "transfer fee %", formula: "a / 100", inputs: ins, result: 1.5 }))).toEqual([]);
    // A constant that ignores the 2% fee field it declares.
    const two = [{ name: "a", ref: "E1.transfer_fee_bps", value: 200 }];
    expect(checkGrounding("Every transfer pays a 1.5% transfer fee [E2].", led({ transfer_fee_bps: 200 }, { label: "transfer fee %", formula: "a / 100 * 0 + 1.5", inputs: two, result: 1.5 }))[0].reason).toMatch(/transfer fee/);
  });
  it("a volume change needs two volume cells, not price cells", () => {
    const data = { rows: [["2026-12-11", 1, 2, 1, 2, 50], ["2026-12-10", 1, 2, 1, 4, 100]] };
    const vol = [{ name: "a", ref: "E1.rows[0][5]", value: 50 }, { name: "b", ref: "E1.rows[1][5]", value: 100 }];
    const px = [{ name: "a", ref: "E1.rows[0][4]", value: 2 }, { name: "b", ref: "E1.rows[1][4]", value: 4 }];
    expect(checkGrounding("Volume fell 50% day on day [E2].", led(data, { label: "volume change %", formula: "(a - b) / b * 100", inputs: vol, result: -50 }))).toEqual([]);
    expect(checkGrounding("Volume fell 50% day on day [E2].", led(data, { label: "volume change %", formula: "(a - b) / b * 100", inputs: px, result: -50 }))[0].reason).toMatch(/volume change/);
  });
  it("a calculation for a metric with no definition is not accepted", async () => {
    const { formulaFits } = await import("../src/grounding.js");
    expect(formulaFits("some new metric", { label: "x", formula: "a / b", inputs: [{ name: "a", ref: "E1.x" }, { name: "b", ref: "E1.y" }] })).toBe(false);
  });
});

describe("figures whose sentence doesn't name the metric (review round 8)", () => {
  const led = (calc: object) => { const l = new EvidenceLedger(); l.add("src", "u", { fdv_usd: 50, category: { market_cap_usd: 1000000 }, x: 3, y: 4 }); l.add("calculate", "c", calc); return l; };
  const ins = [{ name: "a", ref: "E1.fdv_usd", value: 50 }, { name: "b", ref: "E1.category.market_cap_usd", value: 1000000 }];
  it("accepts a named ratio only if it is exactly the ratio its label names", () => {
    expect(checkGrounding("MOONCAT's is 0.005% of the category [E2].", led({ label: "FDV as % of the category market cap", formula: "(a / b) * 100", inputs: ins, result: 0.005 }))).toEqual([]);
    // Same number, but the formula is a constant.
    expect(checkGrounding("MOONCAT's is 0.005% of the category [E2].", led({ label: "FDV as % of the category market cap", formula: "a * 0 + b * 0 + 0.005", inputs: ins, result: 0.005 }))[0].reason).toMatch(/isn't the metric/);
    // The label says FDV over market cap; the formula divides the other way round (and gives the same number here only by construction).
    expect(checkGrounding("It is 20000 times the category [E2].", led({ label: "FDV as a multiple of the category market cap", formula: "b / a", inputs: ins, result: 20000 }))[0].reason).toMatch(/isn't the metric/);
  });
  it("rejects a calculation whose label names no known metric", () => {
    const xs = [{ name: "a", ref: "E1.x", value: 3 }, { name: "b", ref: "E1.y", value: 4 }];
    expect(checkGrounding("The ratio is 0.75 [E2].", led({ label: "something", formula: "a / b", inputs: xs, result: 0.75 }))[0].reason).toMatch(/isn't the metric/);
  });
});

describe("review round 9", () => {
  it("rejects a liquidity ratio whose label and sentence name different denominators", () => {
    const l = new EvidenceLedger();
    l.add("src", "u", [{ reserve_usd: "40000", volume_usd_24h: "1000000" }]);
    const calc = (label: string) => ({ label, formula: "a / b * 100", inputs: [{ name: "a", ref: "E1[0].reserve_usd", value: 40000 }, { name: "b", ref: "E1[0].volume_usd_24h", value: 1000000 }], result: 4 });
    l.add("calculate", "c", calc("liquidity / volume %"));
    expect(checkGrounding("Liquidity is 4% of 24h volume [E2].", l)).toEqual([]);
    // Label says volume, sentence says market cap: the calculation isn't the claim.
    expect(checkGrounding("Liquidity is 4% of market cap [E2].", l)[0].reason).toMatch(/liquidity ratio/);
  });
  it("needs a developer balance, not a developer percentage, as the numerator", async () => {
    const { formulaFits } = await import("../src/grounding.js");
    const sup = { name: "b", ref: "E1.total_supply" };
    expect(formulaFits("developer holdings", { label: "dev %", formula: "a / b * 100", inputs: [{ name: "a", ref: "E1.developer_balance" }, sup] })).toBe(true);
    expect(formulaFits("developer holdings", { label: "dev %", formula: "a / b * 100", inputs: [{ name: "a", ref: "E1.developer_holding_pct" }, sup] })).toBe(false);
  });
});

describe("review round 10: resource limits and domains", () => {
  it("refuses formulas that are too long, too deep or too expensive to expand", () => {
    expect(() => parseFormula("a + ".repeat(80) + "a")).toThrow(/characters|tokens/);
    expect(() => parseFormula("(".repeat(13) + "a" + ")".repeat(13))).toThrow(/deeper/);
    // (a+b+c+d)^8 expanded has hundreds of terms: refused, not computed for seconds.
    const big = Array(8).fill("(a + b + c + d)").join(" * ");
    const t0 = Date.now();
    expect(equivalent(big, "a")).toBe(false);
    expect(Date.now() - t0).toBeLessThan(2000);
  });
  it("treats formulas with a different domain as different, even when algebraically equal", () => {
    expect(equivalent("a / a * b", "b")).toBe(false); // undefined at a = 0, b is not
    expect(equivalent("b * (c / c)", "b")).toBe(false); // a dummy operand cancelled in
    expect(equivalent("a / b * 100", "a / b * 100")).toBe(true);
    expect(equivalent("(1 - (a / b)) * 100", "(b - a) / b * 100")).toBe(true); // same denominator b
    expect(equivalent("a * b / b", "a")).toBe(false);
  });
  it("the calculate tool refuses a division by zero in the real data", async () => {
    const { runTool } = await import("../src/tools.js");
    const l = new EvidenceLedger();
    l.add("src", "u", { x: 5, zero: 0 });
    const r = await runTool("calculate", { formula: "a / b", label: "x", operands: [{ name: "a", ref: "E1.x" }, { name: "b", ref: "E1.zero" }] }, { ledger: l } as never);
    expect(r.isError).toBe(true);
    expect(r.content).toMatch(/finite/);
  });
});

describe("review round 11: denominator domains", () => {
  it("rejects a formula that adds a divisor, even one that cancels", () => {
    expect(equivalent("a / (b * c) * ((b + 1) / (b + 1))", "a / (b * c)")).toBe(false); // the review's case: undefined at b = -1
    expect(equivalent("a / (b * c)", "a / (b * c)")).toBe(true);
  });
  it("handles repeated factors", () => {
    expect(equivalent("a * b / (b * b)", "a / b")).toBe(true); // divides only by b, as the definition does
    expect(equivalent("a / (b * b) * b", "a / b")).toBe(true);
    expect(equivalent("a * c / (b * c)", "a / b")).toBe(false); // adds c
  });
  it("handles composite denominators", () => {
    expect(equivalent("a / (a + b) * 100", "100 * a / (b + a)")).toBe(true); // same factor, other order
    expect(equivalent("2 * a / (2 * a + 2 * b) * 100", "a / (a + b) * 100")).toBe(true); // scaled factor
    expect(equivalent("a * (a - b) / ((a + b) * (a - b))", "a / (a + b)")).toBe(false); // adds (a - b)
    expect(equivalent("a / ((a + b) * 1)", "a / (a + b)")).toBe(true);
  });
  it("handles nested divisions", () => {
    expect(equivalent("a / (b / c)", "a * c / b")).toBe(false); // also undefined at c = 0, the definition isn't
    expect(equivalent("a / (b / c)", "a / (b / c)")).toBe(true);
    expect(equivalent("(1 - (a / b)) * 100", "(b - a) / b * 100")).toBe(true);
    expect(equivalent("1 / (1 / a)", "a")).toBe(false); // undefined at a = 0
    expect(equivalent("a / b / c", "a / (b * c)")).toBe(true); // same divisors b and c
  });
});

describe("review round 12: domains must match in both directions", () => {
  it("rejects a formula that drops a divisor the definition has, and one that adds one", () => {
    expect(equivalent("1", "a / a")).toBe(false); // defined at a = 0, the definition isn't
    expect(equivalent("a / a", "1")).toBe(false); // undefined at a = 0, the definition isn't
    expect(equivalent("a * c / b", "a / (b / c)")).toBe(false); // drops c
    expect(equivalent("a / (b / c)", "a * c / b")).toBe(false); // adds c
    expect(equivalent("a / b / c", "a / (b * c)")).toBe(true); // same divisors both ways
  });
});

describe("review round 13: common factors in a denominator", () => {
  it("treats a*b + a*c the same as a * (b + c)", () => {
    expect(equivalent("d / (a*b + a*c)", "d / (a * (b + c))")).toBe(true);
    expect(equivalent("d / (a * (b + c))", "d / (a*b + a*c)")).toBe(true);
    expect(equivalent("d / (a*b)", "d / (a * b)")).toBe(true);
    expect(equivalent("d / (a*a*b + a*b*c)", "d / (a * b * (a + c))")).toBe(true);
  });
  it("still rejects what it can't factor: a known false negative, never a false accept", () => {
    expect(equivalent("d / (a*a - b*b)", "d / ((a - b) * (a + b))")).toBe(false);
    // and a real domain difference is still caught
    expect(equivalent("d / (a*b + a*c)", "d / (b + c)")).toBe(false);
  });
});
