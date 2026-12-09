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
