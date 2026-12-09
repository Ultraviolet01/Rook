import { createHash } from "node:crypto";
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
