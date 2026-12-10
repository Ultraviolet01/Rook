import type { EvidenceLedger } from "./evidence.js";
import { MAX_TOP10_SHARE_PCT, MIN_LIQUIDITY, MIN_LIQUIDITY_FOR_STRONG } from "./verdict.js";

/** Rook's own published thresholds. Quoting a rule ("needs $50,000") is not a data claim. */
const RULE_FIGURES = [
  { value: MIN_LIQUIDITY_FOR_STRONG, isPercent: false },
  { value: MIN_LIQUIDITY, isPercent: false },
  { value: MAX_TOP10_SHARE_PCT, isPercent: true },
];
export const isRuleFigure = (f: Figure) => RULE_FIGURES.some((r) => r.value === f.value && r.isPercent === f.isPercent && (f.isPercent || f.text.includes("$")));

/**
 * Grounding check. Every figure in the memo must sit in a line that cites evidence
 * ([E3]), and the figure must match a number inside the evidence it cites, within the
 * rounding its own display precision implies. Anything else is reported as ungrounded.
 */
export interface Figure {
  text: string;
  value: number;
  tolerance: number;
  isPercent: boolean;
}

export interface GroundingIssue {
  line: number;
  figure?: string;
  reason: string;
}

const SUFFIX: Record<string, number> = { k: 1e3, m: 1e6, b: 1e9, t: 1e12 };

/** Pull the figures worth checking out of one line of prose. */
export function extractFigures(line: string): Figure[] {
  const cleaned = line
    .replace(/\[E\d+(?:\s*,\s*E\d+)*\]/g, " ") // citation markers
    .replace(/https?:\/\/\S+/g, " ") // URLs
    .replace(/\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/g, " ") // Solana addresses
    .replace(/\b\d{4}-\d{2}-\d{2}(T[\d:.]+Z?)?\b/g, " ") // dates
    .replace(/\b(?:top|last|past|next)[\s-]+\d+\b/gi, " ") // "top 10", "last 30"
    .replace(/\b\d+\s*(?:h|d|days?|hours?|weeks?|months?|years?)\b/gi, " ") // "24h", "7 days"
    .replace(/\bToken[\s-]?2022\b/gi, " "); // the Token-2022 program's name, not a figure
  // Rook's trade sampler returns at most 300 trades; "a sample of 300 trades" describes the tool, not the token.
  const noSample = /\btrades?\b/i.test(line) ? cleaned.replace(/(?<![\d.,$])\b300\b(?![\d%]|[.,]\d|\s*(?:[kKmMbB]\b|million|billion))/g, " ") : cleaned;

  const re = /(\$)?(-?\d[\d,]*(?:\.\d+)?)\s*([kKmMbBtT](?![a-zA-Z])|million|billion|thousand|trillion)?\s*(%)?/g;
  const out: Figure[] = [];
  for (const m of noSample.matchAll(re)) {
    const [, dollar, num, suf, pct] = m;
    const digits = num.replace(/,/g, "");
    const raw = Number(digits);
    if (!Number.isFinite(raw)) continue;
    // Bare small integers ("3 pools", "2 red flags") are counts in prose, not data claims.
    if (!dollar && !pct && !suf && !digits.includes(".") && Math.abs(raw) < 100) continue;
    const s = suf?.toLowerCase();
    const mult = s ? (s.startsWith("th") ? 1e3 : s.startsWith("mi") ? 1e6 : s.startsWith("bi") ? 1e9 : s.startsWith("tr") ? 1e12 : SUFFIX[s[0]]) : 1;
    const decimals = digits.includes(".") ? digits.split(".")[1].length : 0;
    out.push({
      text: m[0].trim(),
      value: raw * mult,
      tolerance: 0.5 * 10 ** -decimals * mult, // half a unit of the last shown digit
      isPercent: Boolean(pct),
    });
  }
  return out;
}

/** Every number anywhere inside a JSON value, including numeric strings. */
export function numbersIn(data: unknown, acc: number[] = []): number[] {
  if (typeof data === "number" && Number.isFinite(data)) acc.push(data);
  else if (typeof data === "string") {
    const t = data.trim();
    if (/^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(t)) acc.push(Number(t));
  } else if (Array.isArray(data)) data.forEach((d) => numbersIn(d, acc));
  else if (data && typeof data === "object") Object.values(data).forEach((d) => numbersIn(d, acc));
  return acc;
}

export function matches(fig: Figure, candidates: number[]): boolean {
  // A percent may be stored as a percent, a fraction, or basis points (Token-2022 fees: 100 = 1%).
  const variants = fig.isPercent ? [fig.value, fig.value / 100, fig.value * 100] : [fig.value];
  const scale = [1, 1 / 100, 100];
  return candidates.some((c) =>
    variants.some((v, i) => {
      const tol = fig.tolerance * scale[i];
      // Allow the sign to be dropped in prose ("down 12%") and a 0.5% relative slack.
      return Math.abs(Math.abs(c) - Math.abs(v)) <= tol + Math.abs(v) * 0.005;
    }),
  );
}

export function checkGrounding(memo: string, ledger: EvidenceLedger): GroundingIssue[] {
  const issues: GroundingIssue[] = [];
  const lines = memo.split("\n");
  let inSources = false;
  lines.forEach((line, i) => {
    if (/^#+\s*(sources|evidence)/i.test(line)) inSources = true;
    else if (/^#+\s/.test(line)) inSources = false;
    if (inSources || /^\s*#/.test(line)) return;

    const figures = extractFigures(line);
    const ids = [...line.matchAll(/E\d+/g)].map((m) => m[0]).filter((id, j, a) => a.indexOf(id) === j && /\[[^\]]*$/.test(line.slice(0, line.indexOf(id) + 1)));
    for (const id of ids) if (!ledger.get(id)) issues.push({ line: i + 1, reason: `cites ${id}, which does not exist` });
    if (!figures.length) return;
    const claims = figures.filter((f) => !isRuleFigure(f));
    if (!claims.length) return;
    if (!ids.length) {
      issues.push({ line: i + 1, figure: claims[0].text, reason: "figure with no citation" });
      return;
    }
    const pool = ids.flatMap((id) => (ledger.get(id) ? numbersIn(ledger.get(id)!.data) : []));
    for (const f of figures) {
      if (isRuleFigure(f)) continue;
      if (!matches(f, pool)) issues.push({ line: i + 1, figure: f.text, reason: `not found in cited evidence ${ids.join(", ")}` });
    }
  });
  return issues;
}
