import type { EvidenceLedger } from "./evidence.js";
import type { GroundingIssue } from "./grounding.js";
import { riskyExtensions } from "./solana.js";

export const VERDICTS = ["Strong early signals", "Worth watching", "Interesting but wait", "High risk"] as const;
export type Verdict = (typeof VERDICTS)[number];

/** Read the verdict label from the memo's "**Verdict:**" line. Only the four labels count. */
export function parseVerdict(memo: string): Verdict | null {
  const line = memo.match(/\*\*Verdict:?\*\*:?\s*(.+)/i)?.[1] ?? "";
  const hit = VERDICTS.find((v) => line.toLowerCase().startsWith(v.toLowerCase()));
  return hit ?? null;
}

/** Facts the gate needs, read from evidence the agent actually fetched. */
export function securityFacts(ledger: EvidenceLedger) {
  const mint = ledger.all().filter((e) => e.tool === "solana_mint_account").at(-1)?.data as
    | { mintAuthority: string | null; freezeAuthority: string | null; extensions?: { extension: string; state?: Record<string, any> }[] | null }
    | undefined;
  // Token-2022 transfer fee: whoever holds transferFeeConfigAuthority can change the fee on every transfer.
  const feeExt = mint?.extensions?.find((x) => x.extension === "transferFeeConfig")?.state;
  const feeBps = feeExt ? Number(feeExt.newerTransferFee?.transferFeeBasisPoints ?? feeExt.olderTransferFee?.transferFeeBasisPoints ?? 0) : 0;
  const token = ledger.all().filter((e) => e.tool === "onchain_token").at(-1)?.data as { total_reserve_in_usd?: string | number } | undefined;
  // Pool liquidity (both sides), as DEX screens show it. CoinGecko's total_reserve_in_usd counts only the
  // token's own side, about half, so it is a fallback when the pools were not fetched.
  const pools = ledger.all().filter((e) => e.tool === "onchain_token_pools").at(-1)?.data as { reserve_usd?: string | number }[] | undefined;
  const poolSum = Array.isArray(pools) ? pools.map((p) => Number(p.reserve_usd)).filter(Number.isFinite).reduce((a, b) => a + b, 0) : null;
  const reserve = poolSum !== null && Array.isArray(pools) && pools.length ? poolSum : token?.total_reserve_in_usd !== undefined ? Number(token.total_reserve_in_usd) : null;
  return {
    verifiedOnChain: Boolean(mint),
    mintAuthorityLive: mint ? mint.mintAuthority !== null : null,
    freezeAuthorityLive: mint ? mint.freezeAuthority !== null : null,
    transferFeeAuthorityLive: mint ? Boolean(feeExt?.transferFeeConfigAuthority) : null,
    transferFeeBps: mint ? feeBps : null,
    liquidityUsd: Number.isFinite(reserve) ? reserve : null,
    riskyExtensions: mint ? riskyExtensions(mint.extensions) : [],
  };
}

/** The valuation an alert records: market cap when a source gives one, otherwise fully diluted value (FDV). */
export interface CallValuation {
  usd: number;
  kind: "market cap" | "FDV";
}

/**
 * Market cap at the moment Rook calls a token, read from the evidence it already fetched. CoinGecko only gives a
 * market cap for tokens it lists (most new launches have none), so FDV (price x total supply) is the fallback,
 * labelled as such. A pool's figures count only when the pool's base token is this mint.
 */
export function valuationAtCall(ledger: EvidenceLedger, mint: string): CallValuation | null {
  const last = (tool: string) => ledger.all().filter((e) => e.tool === tool).at(-1)?.data as Record<string, any> | undefined;
  const pos = (v: unknown) => (v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null);
  const tok = last("onchain_token") ?? {}, coin = last("coingecko_coin") ?? {};
  const pools = last("onchain_token_pools");
  const pool = (Array.isArray(pools) ? pools : []).find((p) => typeof p?.base_token === "string" && p.base_token.endsWith(`_${mint}`)) ?? {};
  const mcap = pos(tok.market_cap_usd) ?? pos(coin.market_cap_usd) ?? pos(pool.market_cap_usd);
  if (mcap !== null) return { usd: mcap, kind: "market cap" };
  const fdv = pos(tok.fdv_usd) ?? pos(pool.fdv_usd) ?? pos(coin.fully_diluted_valuation_usd);
  return fdv !== null ? { usd: fdv, kind: "FDV" } : null;
}

/** "$1.24M", "$84.5K": how cards show a valuation. */
export function compactValuation(n: number): string {
  if (n >= 1e9) return `$${+(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `$${+(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return `$${+(n / 1e3).toFixed(1)}K`;
  return `$${Math.round(n)}`;
}

/** "Market cap when called: $1.24M" or "FDV when called: $1.24M". */
export function calledLine(v: CallValuation): string {
  return `${v.kind === "FDV" ? "FDV" : "Market cap"} when called: ${compactValuation(v.usd)}`;
}

export const MIN_LIQUIDITY_FOR_STRONG = 50_000;
export const MIN_LIQUIDITY = 15_000;
/**
 * Holder-concentration threshold: a risk heuristic, not proof of who owns the tokens. A top-10 share above it is
 * flagged as high concentration (a warning, which rules out "Strong early signals"). Top holders can be liquidity
 * pools or exchanges, not individuals. Set ROOK_MAX_TOP10_PCT (1 to 100) to change it; the default is 25.
 */
export function top10Threshold(v: string | undefined): number {
  const n = Number(v);
  return v !== undefined && v.trim() !== "" && Number.isFinite(n) && n > 0 && n <= 100 ? n : 25;
}
export const MAX_TOP10_SHARE_PCT = top10Threshold(process.env.ROOK_MAX_TOP10_PCT);
/** Shown when no holder distribution could be read. */
export const HOLDERS_UNAVAILABLE = "holder distribution unavailable";

/** Share of supply held by the top 10 wallets, from onchain_top_holders evidence. Null when not fetched or unreadable. */
export function top10SharePct(ledger: EvidenceLedger): number | null {
  const d = ledger.all().filter((e) => e.tool === "onchain_top_holders").at(-1)?.data as { holders?: { percentage?: string | number }[] } | undefined;
  const pcts = (d?.holders ?? []).slice(0, 10).map((h) => Number(h.percentage)).filter(Number.isFinite);
  return pcts.length ? Math.round(pcts.reduce((a, b) => a + b, 0) * 10) / 10 : null;
}

export type CheckStatus = "pass" | "warn" | "fail" | "unknown";
export interface Check { id: string; label: string; status: CheckStatus; detail: string }

const HOLDERS_LABEL = `top 10 holders at most ${MAX_TOP10_SHARE_PCT}% (risk heuristic)`;

const fmt = (n: number) => Math.round(n * 10) / 10;

/**
 * Holder concentration from solana_holder_breakdown: wallets only, with bonding curves and pools left out.
 * High concentration when the identified wallets alone are above the threshold; a pass only when the result stays at
 * or below it even if every unclassified account were a wallet; unknown otherwise. Null when there's no breakdown.
 */
function holdersFromBreakdown(ledger: EvidenceLedger): Check | null {
  const d = ledger.all().filter((e) => e.tool === "solana_holder_breakdown").at(-1)?.data as
    | { complete?: boolean; walletTop10Pct?: number; top10UpperBoundPct?: number | null; excluded?: { label: string; pctOfSupply: number }[]; unclassifiedPct?: number; accountsListed?: number; ownersScanned?: number | null }
    | undefined;
  if (!d) return null;
  const ok = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 100.0001;
  if (!ok(d.walletTop10Pct) || !ok(d.unclassifiedPct) || !Array.isArray(d.excluded) || !d.accountsListed) return null;
  const complete = d.complete === true && ok(d.top10UpperBoundPct);
  const pools = d.excluded.length ? d.excluded.map((g) => `${g.label} ${fmt(g.pctOfSupply)}%`).join(", ") : "none";
  const disclose = `excluded as pools or curves: ${pools}; unclassified: ${fmt(d.unclassifiedPct)}% of supply`;
  const w = fmt(d.walletTop10Pct);
  const basis = complete ? `all ${d.ownersScanned ?? "the"} holders read` : "estimate from Solana's 20 largest token accounts";
  // The wallets Rook can see are a lower bound, so above the threshold is high concentration either way.
  if (d.walletTop10Pct > MAX_TOP10_SHARE_PCT)
    return { id: "holders", label: HOLDERS_LABEL, status: "warn", detail: `high concentration: top 10 wallets hold ${complete ? "" : "at least "}${w}% of supply (${basis}; ${disclose})` };
  if (!complete)
    return {
      id: "holders", label: HOLDERS_LABEL, status: "unknown",
      detail: `holder concentration unclear: top 10 wallets hold about ${w}% of supply, but the full holder list wasn't available, so this isn't counted as a pass (${basis}; ${disclose})`,
    };
  if ((d.top10UpperBoundPct as number) <= MAX_TOP10_SHARE_PCT)
    return { id: "holders", label: HOLDERS_LABEL, status: "pass", detail: `top 10 wallets hold ${w}% of supply (${basis}; ${disclose})` };
  return {
    id: "holders", label: HOLDERS_LABEL, status: "unknown",
    detail: `holder concentration unclear: top 10 wallets hold ${w}% of supply, but unclassified accounts could take it to ${fmt(d.top10UpperBoundPct as number)}% (${basis}; ${disclose})`,
  };
}

/**
 * Without a breakdown: Solana's largest token accounts as listed, pools not separated. Never a pass: it's a sample,
 * so a wallet spread over smaller accounts can be missed; and above the threshold, pools can't be told from wallets.
 */
function holdersFromAccounts(ledger: EvidenceLedger): Check {
  const d = ledger.all().filter((e) => e.tool === "solana_largest_accounts").at(-1)?.data as { top10PctOfSupply?: number | null; accounts?: unknown } | undefined;
  if (!d) return { id: "holders", label: HOLDERS_LABEL, status: "unknown", detail: HOLDERS_UNAVAILABLE };
  const raw = d.top10PctOfSupply;
  const complete = typeof raw === "number" && Number.isFinite(raw) && raw > 0 && raw <= 100 && Array.isArray(d.accounts) && d.accounts.length > 0;
  if (!complete) return { id: "holders", label: HOLDERS_LABEL, status: "unknown", detail: "holder data incomplete: Solana's largest-accounts reply couldn't be read" };
  const pct = Math.round(raw * 10) / 10;
  return pct > MAX_TOP10_SHARE_PCT
    ? { id: "holders", label: HOLDERS_LABEL, status: "unknown", detail: `holder concentration unclear: top 10 token accounts hold ${pct}%, but pools weren't told apart from wallets` }
    : { id: "holders", label: HOLDERS_LABEL, status: "unknown", detail: `holder concentration unclear: the 10 largest token accounts hold ${pct}%, but that's a sample, not the full holder list (accounts, not wallets)` };
}

/** The checklist shown with every verdict ("4 of 5 checks passed"). Unknown means unverified, never safe. */
export function runChecks(ledger: EvidenceLedger): Check[] {
  const f = securityFacts(ledger);
  const top10 = top10SharePct(ledger);
  const auth = (live: boolean | null, what: string): Check => ({
    id: what,
    label: `${what} authority revoked`,
    status: live === null ? "unknown" : live ? "fail" : "pass",
    detail: live === null ? `${what} authority not checked on-chain` : live ? `${what} authority is live` : `${what} authority revoked`,
  });
  return [
    auth(f.mintAuthorityLive, "mint"),
    auth(f.freezeAuthorityLive, "freeze"),
    {
      id: "transfer_fee",
      label: "no live transfer-fee authority",
      status: f.transferFeeAuthorityLive === null ? "unknown" : f.transferFeeAuthorityLive ? "fail" : f.transferFeeBps ? "warn" : "pass",
      detail:
        f.transferFeeAuthorityLive === null
          ? "transfer fee not checked on-chain"
          : f.transferFeeAuthorityLive
            ? `transfer-fee authority is live (fee now ${(f.transferFeeBps ?? 0) / 100}%)`
            : f.transferFeeBps
              ? `fixed ${(f.transferFeeBps ?? 0) / 100}% transfer fee, no one can change it`
              : "no transfer fee",
    },
    {
      id: "liquidity",
      label: `liquidity at least $${MIN_LIQUIDITY.toLocaleString("en-US")}`,
      status: f.liquidityUsd === null ? "unknown" : f.liquidityUsd >= MIN_LIQUIDITY ? "pass" : "fail",
      detail: f.liquidityUsd === null ? "liquidity not fetched" : `$${Math.round(f.liquidityUsd).toLocaleString("en-US")} liquidity`,
    },
    holdersFromBreakdown(ledger) ??
      (top10 !== null
        ? top10 <= MAX_TOP10_SHARE_PCT
          ? { id: "holders", label: HOLDERS_LABEL, status: "unknown", detail: `holder concentration unclear: CoinGecko's top 10 holders hold ${top10}%, but Rook couldn't check that against the full holder list` }
          : { id: "holders", label: HOLDERS_LABEL, status: "unknown", detail: `holder concentration unclear: CoinGecko's top 10 holders hold ${top10}%, but pools weren't told apart from wallets` }
        : holdersFromAccounts(ledger)),
  ];
}

export function summarizeChecks(checks: Check[]): string {
  const n = (s: CheckStatus) => checks.filter((c) => c.status === s).length;
  const parts = [`${n("pass")} of ${checks.length} checks passed`];
  if (n("fail")) parts.push(`${n("fail")} failed`);
  if (n("warn")) parts.push(`${n("warn")} warning${n("warn") > 1 ? "s" : ""}`);
  if (n("unknown")) parts.push(`${n("unknown")} unknown`);
  return parts.join(" · ");
}

/**
 * What stops a token from getting a positive verdict (and so from being sent as an alert), from evidence alone.
 * The single definition used by both the verdict gate and the scout's pre-screen, so they can't drift apart.
 */
export interface Blocker { kind: "unverified" | "authority" | "extension" | "failed" | "unknown"; detail: string }
export function alertBlockers(ledger: EvidenceLedger): Blocker[] {
  const f = securityFacts(ledger);
  const out: Blocker[] = [];
  if (!f.verifiedOnChain) out.push({ kind: "unverified", detail: "authorities were not verified with solana_mint_account" });
  if (f.mintAuthorityLive || f.freezeAuthorityLive || f.transferFeeAuthorityLive) {
    const which = f.mintAuthorityLive ? "mint" : f.freezeAuthorityLive ? "freeze" : "transfer-fee";
    out.push({ kind: "authority", detail: `the ${which} authority is live` });
  }
  if (f.riskyExtensions.length) out.push({ kind: "extension", detail: `risky Token-2022 extensions (${f.riskyExtensions.join("; ")})` });
  const checks = runChecks(ledger);
  const auth = ["mint", "freeze", "transfer_fee"];
  // Authorities are reported above (live) or as "unverified"; don't repeat them.
  const failed = checks.filter((c) => c.status === "fail" && !auth.includes(c.id));
  if (failed.length) out.push({ kind: "failed", detail: failed.map((c) => c.detail).join(", ") });
  // Unknown holder concentration is missing risk information, not a safety failure: it doesn't block
  // "Worth watching" (checkVerdict keeps it from "Strong early signals"). Every other unknown check still blocks.
  const unknown = checks.filter((c) => c.status === "unknown" && c.id !== "holders" && !(auth.includes(c.id) && !f.verifiedOnChain));
  if (unknown.length) out.push({ kind: "unknown", detail: unknown.map((c) => c.detail).join(", ") });
  return out;
}

/** Verdict rules: problems the agent can still fix in its repair pass. */
export function checkVerdict(memo: string, ledger: EvidenceLedger): GroundingIssue[] {
  const v = parseVerdict(memo);
  if (!v) return [{ line: 0, reason: `verdict must start with one of: ${VERDICTS.join(", ")}` }];
  const f = securityFacts(ledger);
  const issues: GroundingIssue[] = [];
  const positive = v === "Strong early signals" || v === "Worth watching";
  for (const b of alertBlockers(ledger)) {
    if (b.kind === "unverified") issues.push({ line: 0, reason: b.detail });
    else if (!positive) continue;
    else if (b.kind === "authority") issues.push({ line: 0, reason: `"${v}" is not allowed while ${b.detail}; use "Interesting but wait" or "High risk"` });
    else if (b.kind === "extension") issues.push({ line: 0, reason: `"${v}" is not allowed with ${b.detail}; use "Interesting but wait" or "High risk"` });
    else if (b.kind === "failed") issues.push({ line: 0, reason: `"${v}" is not allowed while a safety check fails (${b.detail}); use "Interesting but wait" or "High risk"` });
    else issues.push({ line: 0, reason: `"${v}" is not allowed while checks are unverified (${b.detail}); fetch the data or use "Interesting but wait"` });
  }
  const holders = runChecks(ledger).find((c) => c.id === "holders");
  if (v === "Strong early signals" && holders?.status === "unknown") {
    issues.push({ line: 0, reason: `"Strong early signals" needs holder concentration data (${holders.detail}); use "Worth watching" or lower` });
  }
  const warned = runChecks(ledger).filter((c) => c.status === "warn");
  if (warned.length && v === "Strong early signals") {
    issues.push({ line: 0, reason: `"Strong early signals" is not allowed with warnings (${warned.map((c) => c.detail).join(", ")}); use "Worth watching" or lower` });
  }
  if (v === "Strong early signals" && (f.liquidityUsd === null || f.liquidityUsd < MIN_LIQUIDITY_FOR_STRONG)) {
    issues.push({ line: 0, reason: `"Strong early signals" needs verified liquidity of at least $${MIN_LIQUIDITY_FOR_STRONG.toLocaleString("en-US")}` });
  }
  return issues;
}

export interface GateResult {
  approved: boolean;
  verdict: Verdict | null;
  reasons: string[];
}

/** Final gate before anything is sent: grounded, a valid verdict, and every hard rule satisfied. */
export function gate(memo: string, ledger: EvidenceLedger, groundingIssues: GroundingIssue[]): GateResult {
  const reasons: string[] = [];
  if (groundingIssues.length) reasons.push(`${groundingIssues.length} figure(s) failed the grounding check`);
  for (const i of checkVerdict(memo, ledger)) reasons.push(i.reason);
  return { approved: reasons.length === 0, verdict: parseVerdict(memo), reasons };
}
