import { describe, expect, it } from "vitest";
import { EvidenceLedger } from "../src/evidence.js";
import { computeSignals, type Candle } from "../src/signals.js";
import { alertBlockers, calledLine, checkVerdict, gate, parseVerdict, runChecks, summarizeChecks, top10Threshold, valuationAtCall } from "../src/verdict.js";

function ledger(mint: { mintAuthority: string | null; freezeAuthority: string | null } | null, reserve = "250000", holders = true) {
  const l = new EvidenceLedger();
  l.add("onchain_token", "u", { total_reserve_in_usd: reserve });
  if (mint) l.add("solana_mint_account", "rpc", { ...mint, decimals: 6, supply: 1 });
  if (holders) l.add("solana_holder_breakdown", "rpc", full({ walletTop10Pct: 15.5, top10UpperBoundPct: 15.5 }));
  return l;
}
/** An on-chain breakdown built from every token account of the mint. */
function full(o: Record<string, unknown> = {}) {
  return { complete: true, walletTop10Pct: 12, top10UpperBoundPct: 12, excluded: [], unclassifiedPct: 0, accountsListed: 30, ownersScanned: 900, ...o };
}
const clean = { mintAuthority: null, freezeAuthority: null };
const live = { mintAuthority: "Auth1111111111111111111111111111111111111111", freezeAuthority: null };

describe("verdict", () => {
  it("parses only the four labels", () => {
    expect(parseVerdict("**Verdict:** Strong early signals. Clean.")).toBe("Strong early signals");
    expect(parseVerdict("**Verdict:** high risk — mint live")).toBe("High risk");
    expect(parseVerdict("**Verdict:** Medium risk.")).toBeNull();
    expect(parseVerdict("no verdict")).toBeNull();
  });
  it("blocks positive verdicts while an authority is live", () => {
    expect(checkVerdict("**Verdict:** Worth watching.", ledger(live))[0].reason).toMatch(/mint authority is live/);
    expect(checkVerdict("**Verdict:** High risk.", ledger(live))).toEqual([]);
  });
  it("requires on-chain verification", () => {
    expect(checkVerdict("**Verdict:** High risk.", ledger(null))[0].reason).toMatch(/not verified/);
  });
  it("requires liquidity for Strong early signals", () => {
    expect(checkVerdict("**Verdict:** Strong early signals.", ledger(clean, "20000"))[0].reason).toMatch(/\$50,000/);
    expect(checkVerdict("**Verdict:** Strong early signals.", ledger(clean))).toEqual([]);
  });
  it("blocks Worth watching when liquidity fails the $15k floor (review regression)", () => {
    const r = checkVerdict("**Verdict:** Worth watching.", ledger(clean, "10000"));
    expect(r.some((i) => /safety check fails/.test(i.reason))).toBe(true);
    expect(checkVerdict("**Verdict:** Interesting but wait.", ledger(clean, "10000"))).toEqual([]);
  });
  it("treats missing holder data as unknown: Worth watching is allowed, Strong early signals isn't", () => {
    const l = ledger(clean, "250000", false);
    expect(summarizeChecks(runChecks(l))).toBe("4 of 5 checks passed · 1 unknown");
    expect(runChecks(l).find((c) => c.id === "holders")).toMatchObject({ status: "unknown", detail: "holder distribution unavailable" });
    expect(alertBlockers(l)).toEqual([]);
    expect(checkVerdict("**Verdict:** Worth watching.", l)).toEqual([]);
    expect(checkVerdict("**Verdict:** Strong early signals.", l).some((i) => /needs holder concentration data/.test(i.reason))).toBe(true);
    expect(checkVerdict("**Verdict:** Interesting but wait.", l)).toEqual([]);
  });
  it("reads the threshold from a setting, falling back to 25", () => {
    expect(top10Threshold(undefined)).toBe(25);
    expect(top10Threshold("")).toBe(25);
    expect(top10Threshold("abc")).toBe(25);
    expect(top10Threshold("0")).toBe(25);
    expect(top10Threshold("150")).toBe(25);
    expect(top10Threshold("30")).toBe(30);
  });
  it("treats CoinGecko's top 10 above the threshold as unclear, since pools aren't separated there", () => {
    const l = new EvidenceLedger();
    l.add("onchain_top_holders", "u", { holders: [{ percentage: "30" }, { percentage: "8" }] });
    expect(runChecks(l).find((c) => c.id === "holders")).toMatchObject({ status: "unknown" });
    expect(runChecks(l).find((c) => c.id === "holders")!.detail).toMatch(/pools weren't told apart from wallets/);
  });
  it("never passes on CoinGecko's top 10 alone, since it can't be checked against the full holder list", () => {
    const l = new EvidenceLedger();
    l.add("onchain_top_holders", "u", { holders: [{ percentage: "9.5" }, { percentage: "6" }] });
    const h = runChecks(l).find((c) => c.id === "holders")!;
    expect(h.status).toBe("unknown");
    expect(h.detail).toMatch(/full holder list/);
  });
  it("prefers the on-chain breakdown, which leaves pools out", () => {
    const l = new EvidenceLedger();
    l.add("onchain_top_holders", "u", { holders: [{ percentage: "60" }, { percentage: "8" }] });
    l.add("solana_holder_breakdown", "rpc", full({ excluded: [{ label: "PumpSwap pool", pctOfSupply: 56 }] }));
    expect(runChecks(l).find((c) => c.id === "holders")).toMatchObject({ status: "pass" });
  });
  it("passes only a breakdown built from every token account; a sample of the largest 20 is an estimate", () => {
    const sample = new EvidenceLedger();
    sample.add("solana_holder_breakdown", "rpc", full({ complete: false, top10UpperBoundPct: null, accountsListed: 20, ownersScanned: null }));
    const h = runChecks(sample).find((c) => c.id === "holders")!;
    expect(h.status).toBe("unknown");
    expect(h.detail).toMatch(/about 12%/);
    expect(h.detail).toMatch(/full holder list wasn't available/);
    // A sample still shows high concentration: what it sees is a lower bound.
    const heavy = new EvidenceLedger();
    heavy.add("solana_holder_breakdown", "rpc", full({ complete: false, walletTop10Pct: 40, top10UpperBoundPct: null, accountsListed: 20 }));
    expect(runChecks(heavy).find((c) => c.id === "holders")).toMatchObject({ status: "warn", detail: expect.stringMatching(/at least 40%/) });
    // An older breakdown with no complete flag is treated as a sample.
    const old = new EvidenceLedger();
    old.add("solana_holder_breakdown", "rpc", { walletTop10Pct: 12, top10UpperBoundPct: 12, excluded: [], unclassifiedPct: 0, accountsListed: 20 });
    expect(runChecks(old).find((c) => c.id === "holders")!.status).toBe("unknown");
  });
  it("fails a live transfer-fee authority and blocks positive verdicts (shape from a live Token-2022 mint)", () => {
    const l = ledger(null);
    l.add("solana_mint_account", "rpc", { mintAuthority: null, freezeAuthority: null, decimals: 6, supply: 1, extensions: [
      { extension: "transferFeeConfig", state: { newerTransferFee: { transferFeeBasisPoints: 100 }, transferFeeConfigAuthority: "C4Ly47vCPNNyG24uMcAHhAWGCDyh7sAJAmKgRpj87Xfe" } },
    ] });
    expect(runChecks(l).find((c) => c.id === "transfer_fee")).toMatchObject({ status: "fail", detail: "transfer-fee authority is live (fee now 1%)" });
    expect(checkVerdict("**Verdict:** Worth watching.", l)[0].reason).toMatch(/transfer-fee authority is live/);
    expect(checkVerdict("**Verdict:** High risk.", l)).toEqual([]);
  });
  it("warns on a fixed fee nobody can change", () => {
    const l = ledger(null);
    l.add("solana_mint_account", "rpc", { mintAuthority: null, freezeAuthority: null, extensions: [{ extension: "transferFeeConfig", state: { newerTransferFee: { transferFeeBasisPoints: 50 }, transferFeeConfigAuthority: null } }] });
    expect(runChecks(l).find((c) => c.id === "transfer_fee")).toMatchObject({ status: "warn", detail: "fixed 0.5% transfer fee, no one can change it" });
  });
  it("measures liquidity from pools (both sides), not the token-side reserve", () => {
    const l = ledger(clean, "37287");
    l.add("onchain_token_pools", "u", [{ reserve_usd: "77233.34" }, { reserve_usd: "0.0" }]);
    expect(runChecks(l).find((c) => c.id === "liquidity")!.detail).toBe("$77,233 liquidity");
  });
  it("gate rejects ungrounded memos even with a valid verdict", () => {
    const g = gate("**Verdict:** Worth watching.", ledger(clean), [{ line: 3, reason: "x" }]);
    expect(g).toMatchObject({ approved: false, verdict: "Worth watching" });
  });
});

describe("computeSignals", () => {
  const day = 86400;
  // Synthetic candles: steady rise from 1.00 to 1.29 over 30 days, volume rising at the end.
  const rising: Candle[] = Array.from({ length: 30 }, (_, i) => [1_700_000_000 + i * day, 1 + i * 0.01, 1 + i * 0.01 + 0.02, 1 + i * 0.01 - 0.02, 1 + i * 0.01, i >= 27 ? 300 : 100]);

  it("reads an uptrend with rising volume", () => {
    const s = computeSignals([...rising].reverse(), "day")!; // order-independent
    expect(s.bars).toBe(30);
    expect(s.trend).toBe("up");
    expect(s.change_pct.over_all_bars).toBeCloseTo(29, 0);
    expect(s.volume_trend_pct).toBe(200);
    expect(s.max_drawdown_pct).toBe(0);
  });
  it("measures drawdown and distance from high", () => {
    const crash: Candle[] = [[0, 1, 1, 1, 1, 1], [day, 1, 2, 1, 2, 1], [2 * day, 2, 2, 1, 1, 1]];
    const s = computeSignals(crash, "hour")!;
    expect(s.max_drawdown_pct).toBe(-50);
    expect(s.pct_below_high).toBe(50);
    expect(s.trend).toBe("too_little_data");
  });
  it("returns null without enough data", () => {
    expect(computeSignals([], "day")).toBeNull();
  });
});

describe("holder fallback from Solana token accounts", () => {
  const acct = (top10PctOfSupply: unknown, accounts: unknown = [{ account: "A1", amount: 1, pctOfSupply: 1 }]) => {
    const l = new EvidenceLedger(); l.add("solana_largest_accounts", "rpc", { top10PctOfSupply, accounts }); return runChecks(l).find((c) => c.id === "holders")!;
  };
  it("treats a reading at or below the threshold as unclear, since it's a sample of the largest accounts", () => {
    const h = acct(12.3);
    expect(h.status).toBe("unknown"); expect(h.detail).toMatch(/sample, not the full holder list \(accounts, not wallets\)/);
  });
  it("calls a reading above the threshold unclear, since pools aren't separated in it", () => {
    const h = acct(61.24);
    expect(h.status).toBe("unknown"); expect(h.detail).toMatch(/pools weren't told apart from wallets/);
  });
  it("is unknown, never a pass, when the reply is missing, empty or doesn't add up", () => {
    expect(runChecks(new EvidenceLedger()).find((c) => c.id === "holders")!.status).toBe("unknown");
    for (const h of [acct(null), acct(12.3, []), acct(12.3, null), acct(0), acct(140), acct(Number.NaN)]) expect(h.status).toBe("unknown");
  });
});

describe("alertBlockers: one definition for the gate and the pre-screen", () => {
  it("blocks risky Token-2022 extensions, which runChecks alone doesn't report", () => {
    const l = new EvidenceLedger();
    l.add("onchain_token", "u", { total_reserve_in_usd: "250000" });
    l.add("solana_mint_account", "rpc", { mintAuthority: null, freezeAuthority: null, decimals: 6, supply: 1, extensions: [{ extension: "permanentDelegate", state: { delegate: "D111" } }] });
    l.add("onchain_top_holders", "u", { holders: [{ percentage: "9" }] });
    const b = alertBlockers(l);
    expect(b.map((x) => x.kind)).toContain("extension");
    expect(checkVerdict("**Verdict:** Worth watching.", l).length).toBeGreaterThan(0);
  });
  it("agrees with the gate: no blockers exactly when Worth watching is allowed", () => {
    const cases = [ledger(clean), ledger(live), ledger(null), ledger(clean, "10000"), ledger(clean, "250000", false)];
    for (const l of cases) expect(alertBlockers(l).length === 0).toBe(checkVerdict("**Verdict:** Worth watching.", l).length === 0);
  });
});

describe("alertBlockers agrees with the gate across every combination (review round 7)", () => {
  const authorities = [
    { name: "none", m: { mintAuthority: null, freezeAuthority: null } },
    { name: "mint live", m: { mintAuthority: "M111", freezeAuthority: null } },
    { name: "freeze live", m: { mintAuthority: null, freezeAuthority: "F111" } },
    { name: "both live", m: { mintAuthority: "M111", freezeAuthority: "F111" } },
  ];
  const extensions: [string, object[]][] = [
    ["no extensions", []],
    ["permanent delegate", [{ extension: "permanentDelegate", state: { delegate: "D111" } }]],
    ["transfer hook", [{ extension: "transferHook", state: { programId: "H111" } }]],
    ["non-transferable", [{ extension: "nonTransferable", state: {} }]],
    ["frozen by default", [{ extension: "defaultAccountState", state: { accountState: "frozen" } }]],
    ["pausable", [{ extension: "pausableConfig", state: { authority: "P111" } }]],
    ["live transfer-fee authority", [{ extension: "transferFeeConfig", state: { transferFeeConfigAuthority: "T111", newerTransferFee: { transferFeeBasisPoints: 100 } } }]],
    ["fixed 1% fee (warning only)", [{ extension: "transferFeeConfig", state: { transferFeeConfigAuthority: null, newerTransferFee: { transferFeeBasisPoints: 100 } } }]],
    ["delegate + hook", [{ extension: "permanentDelegate", state: { delegate: "D111" } }, { extension: "transferHook", state: { programId: "H111" } }]],
  ];
  const liquidity: [string, string | null][] = [["no liquidity data", null], ["$10k (fails)", "10000"], ["$250k", "250000"]];
  const holders: [string, object | null][] = [["no holder data", null], ["top 10 hold 15%", { holders: [{ percentage: "9" }, { percentage: "6" }] }], ["top 10 hold 70% (warning)", { holders: [{ percentage: "40" }, { percentage: "30" }] }]];
  const verified = [true, false];

  it("no blockers exactly when Worth watching passes the gate, for all 648 cases", () => {
    let n = 0;
    for (const v of verified) for (const a of authorities) for (const [, ext] of extensions) for (const [, liq] of liquidity) for (const [, h] of holders) {
      const l = new EvidenceLedger();
      if (liq !== null) l.add("onchain_token", "u", { total_reserve_in_usd: liq });
      if (v) l.add("solana_mint_account", "rpc", { ...a.m, decimals: 6, supply: 1, extensions: ext });
      if (h) l.add("onchain_top_holders", "u", h);
      const blocked = alertBlockers(l).length > 0;
      const refused = checkVerdict("**Verdict:** Worth watching.", l).length > 0;
      expect({ v, a: a.name, ext, liq, h, blocked }).toEqual({ v, a: a.name, ext, liq, h, blocked: refused });
      n++;
    }
    expect(n).toBe(648);
  });
  it("blocks each condition on its own", () => {
    const base = () => { const l = new EvidenceLedger(); l.add("onchain_token", "u", { total_reserve_in_usd: "250000" }); l.add("onchain_top_holders", "u", { holders: [{ percentage: "9" }] }); return l; };
    const ok = base(); ok.add("solana_mint_account", "rpc", { mintAuthority: null, freezeAuthority: null, decimals: 6, supply: 1, extensions: [] });
    expect(alertBlockers(ok)).toEqual([]);
    expect(alertBlockers(base()).map((b) => b.kind)).toEqual(["unverified"]);
    for (const [name, ext] of extensions.slice(1, 7)) {
      const l = base(); l.add("solana_mint_account", "rpc", { mintAuthority: null, freezeAuthority: null, decimals: 6, supply: 1, extensions: ext });
      expect(alertBlockers(l).length, name).toBeGreaterThan(0);
    }
  });
});

describe("blocker policy: independent expected outcomes (review round 8)", () => {
  // Each row states the expected result directly, not by comparing with the gate (which calls alertBlockers).
  const mk = (o: { mint?: object | null; liq?: string | null; holders?: object | null }) => {
    const l = new EvidenceLedger();
    if (o.liq !== null) l.add("onchain_token", "u", { total_reserve_in_usd: o.liq ?? "250000" });
    if (o.mint !== null) l.add("solana_mint_account", "rpc", { mintAuthority: null, freezeAuthority: null, decimals: 6, supply: 1, extensions: [], ...(o.mint ?? {}) });
    if (o.holders !== null) l.add("onchain_top_holders", "u", o.holders ?? { holders: [{ percentage: "9" }] });
    return l;
  };
  const cases: [string, Parameters<typeof mk>[0], string[]][] = [
    ["clean token", {}, []],
    ["mint authority live", { mint: { mintAuthority: "M1" } }, ["authority"]],
    ["freeze authority live", { mint: { freezeAuthority: "F1" } }, ["authority"]],
    ["transfer-fee authority live", { mint: { extensions: [{ extension: "transferFeeConfig", state: { transferFeeConfigAuthority: "T1", newerTransferFee: { transferFeeBasisPoints: 50 } } }] } }, ["authority"]],
    ["permanent delegate", { mint: { extensions: [{ extension: "permanentDelegate", state: { delegate: "D1" } }] } }, ["extension"]],
    ["transfer hook", { mint: { extensions: [{ extension: "transferHook", state: { programId: "H1" } }] } }, ["extension"]],
    ["non-transferable", { mint: { extensions: [{ extension: "nonTransferable", state: {} }] } }, ["extension"]],
    ["accounts frozen by default", { mint: { extensions: [{ extension: "defaultAccountState", state: { accountState: "frozen" } }] } }, ["extension"]],
    ["pausable", { mint: { extensions: [{ extension: "pausableConfig", state: { authority: "P1" } }] } }, ["extension"]],
    ["not checked on-chain", { mint: null }, ["unverified"]],
    ["liquidity $10k", { liq: "10000" }, ["failed"]],
    ["no liquidity data", { liq: null }, ["unknown"]],
    // Missing holder data is risk information that's unavailable, not a safety failure.
    ["no holder data", { holders: null }, []],
    // Warnings stay warnings: they never block Worth watching.
    ["top 10 hold 70% (warning)", { holders: { holders: [{ percentage: "40" }, { percentage: "30" }] } }, []],
    ["fixed 0.5% fee, no authority (warning)", { mint: { extensions: [{ extension: "transferFeeConfig", state: { transferFeeConfigAuthority: null, newerTransferFee: { transferFeeBasisPoints: 50 } } }] } }, []],
    ["mint live + delegate + thin liquidity", { mint: { mintAuthority: "M1", extensions: [{ extension: "permanentDelegate", state: { delegate: "D1" } }] }, liq: "10000" }, ["authority", "extension", "failed"]],
  ];
  for (const [name, o, kinds] of cases) {
    it(name, () => {
      const l = mk(o);
      expect(alertBlockers(l).map((b) => b.kind)).toEqual(kinds);
      const ww = checkVerdict("**Verdict:** Worth watching.", l);
      expect(ww.length > 0).toBe(kinds.length > 0);
      // Hard blockers never stop a cautious verdict (except an unverified mint, which the gate always requires).
      expect(checkVerdict("**Verdict:** High risk.", l).length > 0).toBe(kinds.includes("unverified"));
    });
  }
  it("unknown holder data never qualifies for Strong early signals", () => {
    const l = mk({ holders: null });
    expect(checkVerdict("**Verdict:** Worth watching.", l)).toEqual([]);
    expect(checkVerdict("**Verdict:** Strong early signals.", l).length).toBeGreaterThan(0);
  });
  it("warnings block Strong early signals but not Worth watching", () => {
    const l = mk({ holders: null });
    l.add("solana_holder_breakdown", "rpc", full({ walletTop10Pct: 40, top10UpperBoundPct: 40 }));
    expect(checkVerdict("**Verdict:** Worth watching.", l)).toEqual([]);
    expect(checkVerdict("**Verdict:** Strong early signals.", l).some((i) => /warnings/.test(i.reason))).toBe(true);
  });
});

describe("valuation when called", () => {
  const M = "Mint111111111111111111111111111111111111111";
  it("uses the market cap when CoinGecko gives one", () => {
    const l = new EvidenceLedger();
    l.add("onchain_token", "u", { market_cap_usd: "2500000", fdv_usd: "4000000" });
    expect(valuationAtCall(l, M)).toEqual({ usd: 2_500_000, kind: "market cap" });
  });
  it("falls back to FDV, labelled as FDV, when there is no market cap", () => {
    const l = new EvidenceLedger();
    l.add("onchain_token", "u", { market_cap_usd: null, fdv_usd: "1240000" });
    const v = valuationAtCall(l, M);
    expect(v).toEqual({ usd: 1_240_000, kind: "FDV" });
    expect(calledLine(v!)).toBe("FDV when called: $1.24M");
  });
  it("reads the pool's figures only when this token is the pool's base token", () => {
    const l = new EvidenceLedger();
    l.add("onchain_token_pools", "u", [
      { base_token: "solana_OtherMint", market_cap_usd: "9000000", fdv_usd: "9000000" },
      { base_token: `solana_${M}`, market_cap_usd: null, fdv_usd: "84500" },
    ]);
    expect(valuationAtCall(l, M)).toEqual({ usd: 84_500, kind: "FDV" });
    expect(calledLine(valuationAtCall(l, M)!)).toBe("FDV when called: $84.5K");
  });
  it("records nothing when no source has a figure", () => {
    const l = new EvidenceLedger();
    l.add("onchain_token", "u", { market_cap_usd: null, fdv_usd: null });
    expect(valuationAtCall(l, M)).toBeNull();
  });
});
