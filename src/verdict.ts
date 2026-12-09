import type { EvidenceLedger } from "./evidence.js";
import type { GroundingIssue } from "./grounding.js";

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
    | { mintAuthority: string | null; freezeAuthority: string | null }
    | undefined;
  const token = ledger.all().filter((e) => e.tool === "onchain_token").at(-1)?.data as { total_reserve_in_usd?: string | number } | undefined;
  const reserve = token?.total_reserve_in_usd !== undefined ? Number(token.total_reserve_in_usd) : null;
  return {
    verifiedOnChain: Boolean(mint),
    mintAuthorityLive: mint ? mint.mintAuthority !== null : null,
    freezeAuthorityLive: mint ? mint.freezeAuthority !== null : null,
    liquidityUsd: Number.isFinite(reserve) ? reserve : null,
  };
}

export const MIN_LIQUIDITY_FOR_STRONG = 50_000;

/** Verdict rules: problems the agent can still fix in its repair pass. */
export function checkVerdict(memo: string, ledger: EvidenceLedger): GroundingIssue[] {
  const v = parseVerdict(memo);
  if (!v) return [{ line: 0, reason: `verdict must start with one of: ${VERDICTS.join(", ")}` }];
  const f = securityFacts(ledger);
  const issues: GroundingIssue[] = [];
  if (!f.verifiedOnChain) issues.push({ line: 0, reason: "authorities were not verified with solana_mint_account" });
  if ((f.mintAuthorityLive || f.freezeAuthorityLive) && (v === "Strong early signals" || v === "Worth watching")) {
    issues.push({ line: 0, reason: `"${v}" is not allowed while the ${f.mintAuthorityLive ? "mint" : "freeze"} authority is live; use "Interesting but wait" or "High risk"` });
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
