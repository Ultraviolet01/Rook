import { describe, expect, it } from "vitest";
import { EvidenceLedger } from "../src/evidence.js";
import { checkGrounding, extractFigures } from "../src/grounding.js";

function ledger() {
  const l = new EvidenceLedger();
  l.add("onchain_token", "u1", { price_usd: "0.8123", fdv_usd: "1234567890.5", volume_usd: { h24: "48210000" } });
  l.add("solana_largest_accounts", "u2", { top10PctOfSupply: 41.276 });
  l.add("calculate", "c", { result: 3.91, label: "liquidity / mcap %" });
  return l;
}

describe("extractFigures", () => {
  it("ignores the Token-2022 program name and the trade sampler's 300-trade size (seen in production)", () => {
    expect(extractFigures("- Token program: Token-2022, no risky extensions [E1]")).toEqual([]);
    expect(extractFigures("- In a 300-trade sample, buys were 63.5% of volume [E11]").map((f) => f.text)).toEqual(["63.5%"]);
    expect(extractFigures("- the 300 sampled trades span 70 seconds [E18]")).toEqual([]);
    expect(extractFigures("- trades return at most 300, and OHLCV is daily only.")).toEqual([]);
    // 300 is still a figure when it is a value, or when the line isn't about trades
    expect(extractFigures("- 300 trades worth $300K [E2]").map((f) => f.text)).toEqual(["$300K"]);
    expect(extractFigures("- 300 holders [E3]").length).toBe(1);
  });

  it("parses money, suffixes and percents", () => {
    const f = extractFigures("Price $0.81, FDV $1.23B, volume 48.2M and 41.3% held [E1]");
    expect(f.map((x) => x.value)).toEqual([0.81, 1.23e9, 48.2e6, 41.3]);
  });
  it("ignores addresses, dates, durations, citations and small counts", () => {
    const f = extractFigures("Mint JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN on 2026-12-01, 24h, top 10, 3 pools [E12]");
    expect(f).toEqual([]);
  });
});

describe("checkGrounding", () => {
  it("passes figures that match cited evidence after rounding", () => {
    const memo = "## Market\nTrades at $0.81 with FDV of $1.23B [E1].\nTop 10 accounts hold 41.3% [E2]; liquidity is 3.9% of cap [E3].";
    expect(checkGrounding(memo, ledger())).toEqual([]);
  });
  it("flags uncited figures", () => {
    const issues = checkGrounding("Volume was $48.2M yesterday.", ledger());
    expect(issues[0].reason).toMatch(/no citation/);
  });
  it("flags figures not present in the cited evidence", () => {
    const issues = checkGrounding("Volume was $52M [E1].", ledger());
    expect(issues).toHaveLength(1);
    expect(issues[0].figure).toBe("$52M");
  });
  it("flags citations of evidence that does not exist", () => {
    expect(checkGrounding("Holders: 41.3% [E9]", ledger()).some((i) => /does not exist/.test(i.reason))).toBe(true);
  });
  it("skips headings and the sources section", () => {
    expect(checkGrounding("# Token 2026 memo\n## Sources\n| E1 | 123456 |", ledger())).toEqual([]);
  });
});

describe("grounding: rules and units seen in live runs", () => {
  it("does not treat Rook's own thresholds as data claims", async () => {
    const { checkGrounding } = await import("../src/grounding.js");
    const { EvidenceLedger } = await import("../src/evidence.js");
    const l = new EvidenceLedger();
    l.add("onchain_token_pools", "u", [{ reserve_usd: "41000" }]);
    expect(checkGrounding("Liquidity is $41,000 [E1], below the $50,000 needed for Strong early signals.", l)).toEqual([]);
    expect(checkGrounding("Liquidity is $41,000 [E1] and volume $60,000 [E1].", l)).toHaveLength(1);
  });
  it("matches a percent stored as basis points", async () => {
    const { checkGrounding } = await import("../src/grounding.js");
    const { EvidenceLedger } = await import("../src/evidence.js");
    const l = new EvidenceLedger();
    l.add("solana_mint_account", "rpc", { extensions: [{ transferFeeBasisPoints: 100 }] });
    expect(checkGrounding("A 1% fee applies to every transfer [E1].", l)).toEqual([]);
  });
});

describe("field-level grounding", () => {
  const l = () => {
    const x = new EvidenceLedger();
    x.add("onchain_token_pools", "u", [{ reserve_usd: "1396517.66", volume_usd_24h: "1037725.95", base_token_price_usd: "0.2009" }]);
    x.add("coingecko_price_history", "u", { prices_usd: [["2026-12-08", 0.21]], volumes_usd: [["2026-12-08", 318347]] });
    return x;
  };
  it("rejects a figure that only matches a different field", () => {
    const issues = checkGrounding("- Liquidity is $1.04M [E1]", l());
    expect(issues).toHaveLength(1);
    expect(issues[0].reason).toMatch(/not a liquidity field/);
  });
  it("accepts labels before or after the figure, and keeps them to their own figure", () => {
    expect(checkGrounding("- Largest pool: $1.40M reserve and $1.04M 24h volume [E1]", l())).toEqual([]);
    expect(checkGrounding("- Liquidity $1.40M, 24h volume $1.04M, price $0.2009 [E1]", l())).toEqual([]);
    expect(checkGrounding("- $1.04M 24h volume at $0.2009 [E1]", l())).toEqual([]);
  });
  it("lets history cells back only the kind of their column (review round 8)", () => {
    expect(checkGrounding("- Daily volume was $318,347 on Dec 8 [E2]", l())).toEqual([]);
    expect(checkGrounding("- Price was $0.21 on Dec 8 [E2]", l())).toEqual([]);
    // A volume cell is not a price, and a price cell is not a volume.
    expect(checkGrounding("- Price was $318,347 on Dec 8 [E2]", l())[0].reason).toMatch(/not a price field/);
    expect(checkGrounding("- Volume was $0.21 on Dec 8 [E2]", l())[0].reason).toMatch(/not a volume field/);
  });
});

describe("signs, percentages and calculation inputs", () => {
  function l2() {
    const l = new EvidenceLedger();
    l.add("onchain_token", "u", { price_change_percentage: { h24: "-12.4" }, market_cap_usd: "5000000" });
    l.add("onchain_top_holders", "u", { holders: [{ percentage: "30.2" }] });
    l.add("calculate", "c", { formula: "a / b * 100", inputs: [{ name: "a", ref: "E1.market_cap_usd", value: 5000000 }], result: 77 });
    return l;
  }
  it("rejects a change figure whose direction contradicts the evidence", () => {
    expect(checkGrounding("Price fell 12.4% in 24h [E1].", l2())).toEqual([]);
    expect(checkGrounding("Price is down -12.4% [E1].", l2())).toEqual([]);
    expect(checkGrounding("Price rose 12.4% in 24h [E1].", l2())[0].reason).toMatch(/sign/);
    expect(checkGrounding("Price is +12.4% today [E1].", l2())[0].reason).toMatch(/sign/);
  });
  it("checks what a percentage measures", () => {
    expect(checkGrounding("Top holders own 30.2% [E2].", l2())).toEqual([]);
    expect(checkGrounding("The 24h price change is 30.2% [E2].", l2())[0].reason).toMatch(/price change/);
  });
  it("treats calculation inputs as their source field, not as derived", () => {
    expect(checkGrounding("Market cap is $5M [E3].", l2())).toEqual([]);
    expect(checkGrounding("Liquidity is $5M [E3].", l2())[0].reason).toMatch(/liquidity/);
    // The review's example: a "liquidity / mcap %" result of 77 is not a liquidity of $77.
    expect(checkGrounding("Liquidity is $77 [E3].", l2())[0].reason).toMatch(/liquidity/);
  });
  it("does not let a price-change percentage back a holder claim (review regression)", () => {
    const l = new EvidenceLedger();
    l.add("onchain_token", "u", { price_change_percentage: { h24: "-12.4" } });
    expect(checkGrounding("Top holders own 12.4% [E1].", l)[0].reason).toMatch(/holder concentration/);
  });
  it("reads a calculation's meaning from its label and input fields", () => {
    const l = new EvidenceLedger();
    l.add("onchain_pools", "u", { pools: [{ reserve_usd: "40000" }] });
    l.add("onchain_token", "u", { market_cap_usd: "1000000" });
    l.add("calculate", "c", { label: "liquidity / mcap %", formula: "a / b * 100", inputs: [{ name: "a", ref: "E1.pools[0].reserve_usd", value: 40000 }, { name: "b", ref: "E2.market_cap_usd", value: 1000000 }], result: 4 });
    l.add("calculate", "c", { label: "total liquidity across pools", formula: "a + b", inputs: [{ name: "a", ref: "E2.market_cap_usd", value: 1000000 }], result: 1040000 });
    expect(checkGrounding("Liquidity is 4% of market cap [E3].", l)).toEqual([]);
    expect(checkGrounding("Liquidity is $4 [E3].", l)[0].reason).toMatch(/liquidity/); // a ratio isn't a dollar amount
    expect(checkGrounding("Liquidity totals $1.04M [E4].", l)[0].reason).toMatch(/liquidity/); // label says liquidity, inputs don't
  });
  it("checks the sign of calculated changes, reading falls from the label", () => {
    const l = new EvidenceLedger();
    l.add("onchain_ohlcv", "u", { ohlcv: [[1, 2, 3, 1, 1.5, 9]] });
    l.add("calculate", "c", { label: "change since open %", formula: "(b - a) / a * 100", inputs: [], result: -26 });
    l.add("calculate", "c", { label: "drop from high %", formula: "(a - b) / a * 100", inputs: [], result: 50 });
    expect(checkGrounding("Price fell 26% since the open [E2].", l)).toEqual([]);
    expect(checkGrounding("Price rose 26% since the open [E2].", l)[0].reason).toMatch(/sign/);
    expect(checkGrounding("Price is down 50% from the high [E3].", l)).toEqual([]);
    expect(checkGrounding("Price is up 50% from the high [E3].", l)[0].reason).toMatch(/sign/);
  });
});

describe("review round 4: change fields, liquidity ratios and formula operands", () => {
  it("doesn't let a market-cap or volume change back a price claim", () => {
    const l = new EvidenceLedger();
    l.add("category", "u", { market_cap_change_pct_24h: -12.4, volume_change_pct_24h: -30.1 });
    l.add("onchain_token_pools", "u", [{ price_change_pct_24h: "-12.4" }]);
    expect(checkGrounding("Price fell 12.4% in 24h [E1].", l)[0].reason).toMatch(/price change/);
    expect(checkGrounding("Price fell 12.4% in 24h [E2].", l)).toEqual([]);
    expect(checkGrounding("Category market cap fell 12.4% [E1].", l)).toEqual([]);
    expect(checkGrounding("Volume fell 30.1% [E1].", l)).toEqual([]);
    expect(checkGrounding("Market cap fell 12.4% [E2].", l)[0].reason).toMatch(/market cap change/);
    // A clause boundary ends the subject: this is the pool's change, not volume's.
    const k = new EvidenceLedger();
    k.add("onchain_token_pools", "u", [{ volume_usd_24h: "1405", price_change_pct_24h: "-12.4" }]);
    expect(checkGrounding("24h volume $1,405; the top pool is down 12.4% [E1].", k)).toEqual([]);
    // "make up" is not a direction.
    expect(checkGrounding("Top 5 wallets make up 94.7% of buy volume [E1].", (() => { const k = new EvidenceLedger(); k.add("trades", "u", { top5_buy_share_pct: 94.7 }); return k; })())).toEqual([]);
  });

  const ratioLedger = (formula: string, inputs: { name: string; ref: string; value: number }[], label = "liquidity / mcap %", result = 4) => {
    const l = new EvidenceLedger();
    l.add("onchain_token_pools", "u", [{ reserve_usd: "40000" }, { reserve_usd: "15000" }, { reserve_usd: "20000" }]);
    l.add("onchain_token", "u", { market_cap_usd: "1000000" });
    l.add("calculate", "c", { label, formula, inputs, result });
    return l;
  };
  const liq = { name: "a", ref: "E1[0].reserve_usd", value: 40000 };
  const cap = { name: "b", ref: "E2.market_cap_usd", value: 1000000 };

  it("checks a liquidity-ratio claim against what the formula actually divides", () => {
    expect(checkGrounding("Liquidity is 4% of market cap [E3].", ratioLedger("a / b * 100", [liq, cap]))).toEqual([]);
    // Label says liquidity / mcap, but the formula never uses a market cap (40000 / 10000 = 4).
    expect(checkGrounding("Liquidity is 4% of market cap [E3].", ratioLedger("a / 10000", [liq]))[0].reason).toMatch(/liquidity ratio/);
    // A declared operand the formula ignores proves nothing.
    expect(checkGrounding("Liquidity is 4% of market cap [E3].", ratioLedger("a / 10000", [liq, cap]))[0].reason).toMatch(/liquidity ratio/);
    // Not a division at all.
    expect(checkGrounding("Liquidity is 4% of market cap [E3].", ratioLedger("a - b", [liq, cap]))[0].reason).toMatch(/liquidity ratio/);
    // Several pools' reserves summed over the market cap (seen live on BONK): (a + b + c) / d * 100.
    const pools = ["a", "b", "c"].map((name, i) => ({ name, ref: `E1[${i}].reserve_usd`, value: [40000, 15000, 20000][i] }));
    const d = { name: "d", ref: "E2.market_cap_usd", value: 1000000 };
    expect(checkGrounding("That reserve is 7.5% of market cap [E3].", ratioLedger("((a + b + c) / d) * 100", [...pools, d], "combined pool reserve as % of market cap", 7.5))).toEqual([]);
    // But only a sum over the denominator: a + b - c over the cap is not liquidity.
    expect(checkGrounding("That reserve is 3.5% of market cap [E3].", ratioLedger("((a + b - c) / d) * 100", [...pools, d], "combined pool reserve as % of market cap", 3.5))[0].reason).toMatch(/liquidity ratio/);
  });

  it("needs two price observations for a price change and the ATH for a drop from ATH", () => {
    const l = new EvidenceLedger();
    l.add("coingecko_coin", "u", { market_data: { current_price: 6, ath: 10, market_cap: 5 } });
    l.add("calculate", "c", { label: "drop from ATH %", formula: "(b - a) / b * 100", inputs: [{ name: "a", ref: "E1.market_data.current_price", value: 6 }, { name: "b", ref: "E1.market_data.ath", value: 10 }], result: 40 });
    l.add("calculate", "c", { label: "drop from ATH %", formula: "(b - a) / b * 100", inputs: [{ name: "a", ref: "E1.market_data.current_price", value: 6 }, { name: "b", ref: "E1.market_data.market_cap", value: 10 }], result: 40 });
    expect(checkGrounding("Price is down 40% from its ATH [E2].", l)).toEqual([]);
    expect(checkGrounding("Price is down 40% from its ATH [E3].", l)[0].reason).toMatch(/price change/);
  });

  it("needs the developer balance and the supply for a developer share", () => {
    const l = new EvidenceLedger();
    l.add("dev", "u", { developer_balance: 50, total_supply: 1000, holders: 5 });
    l.add("calculate", "c", { label: "developer share %", formula: "a / b * 100", inputs: [{ name: "a", ref: "E1.developer_balance", value: 50 }, { name: "b", ref: "E1.total_supply", value: 1000 }], result: 5 });
    l.add("calculate", "c", { label: "developer share %", formula: "a / b * 100", inputs: [{ name: "a", ref: "E1.holders", value: 5 }, { name: "b", ref: "E1.developer_balance", value: 100 }], result: 5 });
    expect(checkGrounding("The developer holds 5.0% [E2].", l)).toEqual([]);
    expect(checkGrounding("The developer holds 5.0% [E3].", l)[0].reason).toMatch(/developer/);
  });
});

describe("formula structure: the result must be the metric, with operands in the right order", () => {
  const liq = { name: "a", ref: "E1[0].reserve_usd", value: 40000 };
  const cap = { name: "b", ref: "E2.market_cap_usd", value: 1000000 };
  const mk = (formula: string, inputs: object[], result: number, label = "liquidity / mcap %") => {
    const l = new EvidenceLedger();
    l.add("onchain_token_pools", "u", [{ reserve_usd: "40000" }]);
    l.add("onchain_token", "u", { market_cap_usd: "1000000", price_usd: "6", price_24h_ago_usd: "8" });
    l.add("calculate", "c", { label, formula, inputs, result });
    return l;
  };
  it("rejects a reversed liquidity ratio", () => {
    expect(checkGrounding("Liquidity is 4% of market cap [E3].", mk("a / b * 100", [liq, cap], 4))).toEqual([]);
    expect(checkGrounding("Liquidity is 2500% of market cap [E3].", mk("b / a * 100", [liq, cap], 2500))[0].reason).toMatch(/liquidity ratio/);
  });
  it("needs (new - old) / old for a price change, from two different observations", () => {
    const now = { name: "a", ref: "E2.price_usd", value: 6 }, then = { name: "b", ref: "E2.price_24h_ago_usd", value: 8 };
    expect(checkGrounding("Price fell 25.0% in 24h [E3].", mk("(a - b) / b * 100", [now, then], -25, "24h price change %"))).toEqual([]);
    // a / b * 100 = 75: two prices and a division, but not a change.
    expect(checkGrounding("Price changed 75.0% in 24h [E3].", mk("a / b * 100", [now, then], 75, "24h price change %"))[0].reason).toMatch(/price change/);
    // The same observation twice is not a change.
    const dup = { name: "b", ref: "E2.price_usd", value: 6 };
    expect(checkGrounding("Price changed 0.0% [E3].", mk("(a - b) / b * 100", [now, dup], 0, "24h price change %")).length).toBeGreaterThan(0);
  });
});

describe("live BONK run: labelled pool sums and moves from a high", () => {
  const ledger = (label: string, formula: string, inputs: { name: string; ref: string; value: number }[], result: number) => {
    const l = new EvidenceLedger();
    l.add("onchain_token_pools", "u", [{ reserve_usd: "180000" }, { reserve_usd: "190000" }, { reserve_usd: "56000" }]);
    l.add("technical_signals", "u", { last_close: 0.0000018, high_all_bars: 0.0000027 });
    l.add("calculate", "c", { label, formula, inputs, result });
    return l;
  };
  const pools = ["a", "b", "c"].map((name, i) => ({ name, ref: `E1[${i}].reserve_usd`, value: [180000, 190000, 56000][i] }));
  const px = [{ name: "a", ref: "E2.last_close", value: 0.0000018 }, { name: "b", ref: "E2.high_all_bars", value: 0.0000027 }];

  it("accepts a labelled dollar total of pool reserves, and only an exact sum", () => {
    expect(checkGrounding("Top three pools combined: $426,000 reserve_usd [E3].", ledger("Combined reserve_usd of the top three pools", "a + b + c", pools, 426000))).toEqual([]);
    expect(checkGrounding("Top three pools: $314,000 reserve_usd [E3].", ledger("Combined reserve_usd of the top three pools", "a + b - c", pools, 314000))[0].reason).toMatch(/isn.t the metric/);
  });

  it("accepts a move from the high measured against the high, not the reverse", () => {
    expect(checkGrounding("Last close is -33.3% from the 30-day high [E3].", ledger("Last close vs 30-day high %", "((a - b) / b) * 100", px, -33.33))).toEqual([]);
    expect(checkGrounding("Last close is -50% from the 30-day high [E3].", ledger("Last close vs 30-day high %", "((a - b) / a) * 100", px, -50))[0].reason).toMatch(/isn.t the metric/);
  });
});

describe("live BONK run: sells as a share of sampled trades", () => {
  const ledger = (formula: string, inputs: { name: string; ref: string; value: number }[], result: number) => {
    const l = new EvidenceLedger();
    l.add("onchain_pool_trades", "u", { sells: 180, buys: 120, trades_sampled: 300 });
    l.add("calculate", "c", { label: "Sell trades as % of sampled trades", formula, inputs, result });
    return l;
  };
  const sells = { name: "a", ref: "E1.sells", value: 180 }, total = { name: "b", ref: "E1.trades_sampled", value: 300 };
  it("accepts sells over all sampled trades, not the reverse", () => {
    expect(checkGrounding("Sells were 180 of 300 sampled trades, 60% [E1, E2].", ledger("(a / b) * 100", [sells, total], 60))).toEqual([]);
    expect(checkGrounding("Sells were 167% of trades [E2].", ledger("(b / a) * 100", [sells, total], 166.67))[0].reason).toMatch(/isn.t the metric|buy\/sell/);
  });
});

describe("live BONK run: years from text and net trade balance", () => {
  it("accepts a year that the cited description states, and no other", () => {
    const l = new EvidenceLedger();
    l.add("onchain_token_info", "u", { description: "Bonk is a memecoin, launched on Christmas Day 2022 to revive Solana." });
    expect(checkGrounding("Per the description, Bonk launched on Christmas Day 2022 [E1].", l)).toEqual([]);
    expect(checkGrounding("Bonk launched in 2021 [E1].", l)[0].reason).toMatch(/not found/);
  });
  it("accepts (buys - sells) / (buys + sells) as a net trade balance", () => {
    const l = new EvidenceLedger();
    l.add("onchain_token_pools", "u", [{ transactions_24h: { buys: 3776, sells: 4268 } }]);
    l.add("calculate", "c", { label: "Net 24h trade balance (buys minus sells, % of trades)", formula: "(a - b) / (a + b) * 100",
      inputs: [{ name: "a", ref: "E1[0].transactions_24h.buys", value: 3776 }, { name: "b", ref: "E1[0].transactions_24h.sells", value: 4268 }], result: -6.1164 });
    expect(checkGrounding("3,776 buys and 4,268 sells [E1]; net balance -6.1% of trades [E2].", l)).toEqual([]);
  });
});
