import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { MemoResult } from "./agent.js";

/** The memo as published: the agent's text, a sources table and CoinGecko attribution. */
export function renderReport(target: string, r: MemoResult): string {
  const sources = r.ledger
    .all()
    .map((e) => `| ${e.id} | ${e.tool} | ${e.source.replace(/\|/g, "\\|")} | ${e.fetchedAt} |`)
    .join("\n");
  const grounding = r.issues.length
    ? `**Grounding check: ${r.issues.length} unverified figure(s).**\n\n${r.issues.map((i) => `- line ${i.line}${i.figure ? ` \`${i.figure}\`` : ""}: ${i.reason}`).join("\n")}`
    : "**Grounding check: passed.** Every figure matches the evidence it cites.";
  return `${r.memo}

---

${grounding}

## Sources

| Id | Tool | Source | Fetched |
|---|---|---|---|
${sources}

Target: \`${target}\` · Model: ${r.model} · Tool calls: ${r.toolCalls}

Price and market data provided by [CoinGecko](https://www.coingecko.com/en/api).
`;
}

/** Hash of the report and the full evidence, so anyone can check a memo was not edited after the fact. */
export function memoHash(report: string, evidenceJson: string): string {
  return createHash("sha256").update(report).update("\n").update(evidenceJson).digest("hex");
}

/** Save memo.md and evidence.json under outRoot; returns the folder and the rendered report. */
export function saveMemo(target: string, r: MemoResult, outRoot = "memos") {
  const report = renderReport(target, r);
  const evidence = JSON.stringify(r.ledger.all(), null, 2);
  const dir = join(outRoot, `${target.replace(/[^A-Za-z0-9]+/g, "-").slice(0, 48)}-${new Date().toISOString().replace(/[:.]/g, "-")}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "memo.md"), report);
  writeFileSync(join(dir, "evidence.json"), evidence);
  return { dir, report, evidence };
}

/** The verdict line the agent writes, e.g. "**Verdict:** High risk. ..." -> "High risk". */
export function extractVerdict(memo: string): string | null {
  const m = memo.match(/\*\*Verdict:\*\*\s*([^.\n]+)/i);
  return m ? m[1].trim() : null;
}
