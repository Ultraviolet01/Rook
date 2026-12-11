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

/** What a figure is said to be, from the words just before it, and the evidence field names that can back it. */
const CONCEPTS: Record<string, RegExp> = {
  "market cap": /market_?cap|mcap/i,
  FDV: /fdv|fully_?diluted/i,
  liquidity: /reserve|liquidity/i,
  volume: /volume/i,
  price: /price|high|low|open|close|ath|atl/i,
};
const CONCEPT_WORDS: [string, RegExp][] = [
  ["market cap", /market\s*cap/gi],
  ["FDV", /\bFDV\b|fully[\s-]diluted/gi],
  ["liquidity", /\bliquidity\b|\breserves?\b/gi],
  ["volume", /\bvolume\b/gi],
  ["price", /\bprice\b/gi],
];
/** What a dollar figure is said to be: the label in the same clause, preferring the words right after it ("$1.2M 24h volume"), then right before it ("liquidity of $1.2M"). */
export function conceptOf(before: string, after = "", words: [string, RegExp][] = CONCEPT_WORDS): { concept: string; fromAfter: number } | null {
  const first = (text: string, pickLast: boolean) => {
    let best: { name: string; end: number } | null = null, pos = pickLast ? -1 : Infinity;
    for (const [name, re] of words) for (const m of text.matchAll(re)) if (pickLast ? m.index! > pos : m.index! < pos) { pos = m.index!; best = { name, end: m.index! + m[0].length }; }
    return best;
  };
  const next = after.split(/[,;.()\[]|\band\b|\bvs\.?\b|\$/)[0].slice(0, 30);
  const n = first(next, false);
  // Only a label right after the figure ("$1.04M 24h volume"), not one reached through "with", "of", "at"...
  const gap = n ? next.slice(0, n.end).replace(/(market\s*cap|fdv|fully[\s-]diluted|liquidity|reserves?|volume|price|all[\s-]time\s+high|high|ath)\s*$/i, "") : "";
  if (n && gap.length <= 14 && !/\b(with|of|at|for|from|to|than|below|above|vs|versus|on|in)\b/i.test(gap)) return { concept: n.name, fromAfter: n.end };
  const p = first(before.split(/[,;:\]]|\band\b/).at(-1)!.slice(-40), true);
  return p ? { concept: p.name, fromAfter: -1 } : null;
}

/** Percentages: what they measure, from the words around them, and the evidence fields that can back each. */
const PCT_CONCEPTS: Record<string, RegExp> = {
  "holder concentration": /holder|top_?10|largest|concentration/i,
  "developer holdings": /developer|deployer|creator|dev_/i,
  "buy/sell split": /buy|sell/i,
  "transfer fee": /fee|bps/i,
  supply: /supply|locked|circulating|burn/i,
  // A price change must come from a price field: "market_cap_change_pct_24h" or a volume change doesn't count.
  "price change": /^(?!.*(?:market_?cap|mcap|fdv|volume|vol_|reserve|liquidity|holder|supply)).*(?:price|change|_pct\b|\bath|\batl|high|low|close|open)/i,
  "market cap change": /market_?cap|mcap|fdv/i,
  "volume change": /volume|vol_/i,
  "liquidity ratio": /reserve|liquidity/i,
  change: /change|_pct\b/i,
};
const PCT_WORDS: [string, RegExp][] = [
  ["holder concentration", /\bholders?\b|\bwallets?\s+hold\b|\bconcentration\b/gi],
  ["developer holdings", /\b(?:deployer|developer|creator|dev)\b/gi],
  ["buy/sell split", /\b(?:buys?|sells?|buyers?|sellers?|buy[\s-]side|sell[\s-]side)\b/gi],
  ["transfer fee", /\b(?:transfer\s+)?fee\b/gi],
  ["supply", /\b(?:supply|circulating|locked|burned|burnt)\b/gi],
  ["liquidity ratio", /\b(?:liquidity|reserves?)\b/gi],
  ["price change", /\b(?:price|change|(?<!\bmak(?:e|es|ing)\s|\bmade\s)up(?!\s+to\b)|down|fell|rose|gained|lost|dropped|declined|jumped|climbed)\b/gi],
];

/**
 * A change named by a verb ("fell 12%") is a price change unless the clause says what fell:
 * "market cap fell 12%" and "volume rose 40%" need a market-cap or volume field.
 */
export function refinePct(concept: string | undefined, before: string, after: string): string | undefined {
  if (concept !== "price change") return concept;
  // The subject of this clause only: "24h volume $1,405; the top pool is up 58.91%" is not about volume.
  const pre = before.split(/[,;:(\]]|\.\s|\band\b|\bwhile\b|\bbut\b/i).at(-1)!;
  const post = after.split(/[,;(\[]|\.\s|\.$|\band\b|\bwhile\b|\bbut\b/i)[0];
  for (const part of [pre, post]) {
    if (/\bmarket\s*cap|\bmcap\b|\bfdv\b|fully[\s-]diluted/i.test(part)) return "market cap change";
    if (/\bvolume\b/i.test(part)) return "volume change";
    if (/\bprice\b/i.test(part)) return "price change";
  }
  // "up 58.91%" or "24h change -2.42%" without a subject: any change field can back it.
  return "change";
}

/** The numbers in one evidence record. A calculate result is "derived"; its inputs keep the path they were read from. */
export interface CalcInfo { label: string; formula: string; result?: number; inputs: { name: string; ref: string; value?: number }[] }
export interface EvField { path: string; value: number; derived: boolean; calc?: CalcInfo }
export function evidenceFields(e: { tool: string; data: unknown }): EvField[] {
  if (e.tool === "calculate") {
    const d = e.data as { result?: number; label?: string; formula?: string; inputs?: { name?: string; ref?: string; value?: number }[] };
    const out: EvField[] = [];
    // The result's "path" is its label plus the fields it was computed from, so the field check can ask
    // what it measures: "liquidity / mcap %" from E5.reserve_usd and E2.market_cap_usd is a liquidity ratio, not a liquidity.
    // Records from before field references existed list only record ids ("E4"); refs is then empty.
    const refs = (d?.inputs ?? []).map((i) => (typeof i === "object" && i ? String(i.ref ?? "") : "")).filter(Boolean).join(" ");
    const calc: CalcInfo = {
      label: String(d?.label ?? ""),
      formula: String(d?.formula ?? ""),
      result: typeof d?.result === "number" ? d.result : undefined,
      inputs: (d?.inputs ?? []).filter((i) => typeof i === "object" && i && i.ref).map((i) => ({ name: String(i.name ?? ""), ref: String(i.ref), value: typeof i.value === "number" ? i.value : undefined })),
    };
    if (typeof d?.result === "number") out.push({ path: `calc:${d.label ?? ""} [${refs}]`, value: d.result, derived: true, calc });
    for (const i of d?.inputs ?? []) if (typeof i?.value === "number") out.push({ path: String(i.ref ?? "input"), value: i.value, derived: false });
    return out;
  }
  return fieldsIn(e.data).map((f) => ({ ...f, derived: false }));
}

const DOWN = /\b(?:down|fell|falls?|fallen|dropp(?:ed|ing)|declin(?:ed|ing)|lost|slid|sank|plunged|decreased?)\b/i;
const UP = /\b(?:(?<!\bmak(?:e|es|ing)\s|\bmade\s)up(?!\s+to\b)|rose|rising|gain(?:ed)?|jump(?:ed)?|climb(?:ed)?|surg(?:ed)?|rall(?:ied|y)|increased?)\b/i;
/** The direction a change figure claims: from its own sign, or a verb in the same clause ("fell 12%", "up 12%"). 0 when it doesn't say. */
export function directionOf(f: Figure, before: string, after: string): -1 | 0 | 1 {
  if (f.value < 0) return -1;
  if (/\+\s*$/.test(before)) return 1;
  if (!f.isPercent) return 0;
  const prev = before.split(/[,;:(\]]|\band\b/).at(-1)!.slice(-30), next = after.split(/[,;.(\[]|\band\b/)[0].slice(0, 20);
  const near = `${prev} ${next}`;
  const d = DOWN.test(near), u = UP.test(near);
  return d && !u ? -1 : u && !d ? 1 : 0;
}

const DOWN_LABEL = /^calc:[^\[]*\b(?:drop|drawdown|decline|fall|below|down|loss|off\s+(?:the\s+)?(?:high|peak|ath))\b/i;

/**
 * Whether a calculate result can back a figure labelled with this concept: its label must name the concept,
 * at least one input must be a field of that kind, and a ratio ("a / b", "%", "multiple") can't back a dollar amount.
 */
export function calcMeans(path: string, re: RegExp, isDollar: boolean, concept = "", calc?: CalcInfo): boolean {
  const m = /^calc:(.*) \[(.*)\]$/.exec(path);
  if (!m) return false;
  const [, label, refs] = m;
  const said = `${label} ${label.replace(/[\s-]+/g, "_")}`;
  if (!re.test(said) || (refs && !re.test(refs))) return false;
  // A ratio or multiple can back "3.9%" or "39x", never a dollar amount.
  if (isDollar && /\s\/\s|%|\bratio\b|\bmultiple\b|\bper\b|\bshare\b|\bpct\b|\bpercent/i.test(label)) return false;
  // Records with field references: the formula must actually be the metric the label names.
  if (calc && calc.inputs.length) return formulaFits(concept, calc);
  return true;
}

/** Inputs the formula actually uses (a declared operand that never appears proves nothing). */
function used(calc: CalcInfo) {
  return calc.inputs.filter((i) => i.name && new RegExp(`\\b${i.name}\\b`).test(calc.formula));
}

const PRICE_REF = /price|close|open|high|low|\bath|\batl|\]\[\d+\]$/i;
const LIQ_REF = /reserve|liquidity/i;
const CAP_REF = /market_?cap|mcap|fdv/i;
const ATH_REF = /\bath|all_?time_?high/i;

/**
 * The operands a derived metric needs. "liquidity / market cap %" needs a liquidity field and a market-cap field,
 * divided; a price change needs two price observations; a drop from ATH needs the ATH and a price;
 * a developer share needs the developer's balance and the supply. Every declared input must appear in the formula.
 */
export function formulaFits(concept: string, calc: CalcInfo): boolean {
  const u = used(calc);
  if (u.length !== calc.inputs.length) return false;
  const has = (re: RegExp) => u.some((i) => re.test(i.ref));
  const isRatio = /\//.test(calc.formula);
  const label = calc.label;
  const ratioLabel = /\s\/\s|%|\bratio\b|\bmultiple\b|\bper\b|\bshare\b|\bpct\b|\bpercent|\bof\b/i.test(label);
  if (ratioLabel && (!isRatio || u.length < 2)) return false;
  const r = calc.result;
  const vals = (re: RegExp) => u.filter((i) => re.test(i.ref) && typeof i.value === "number");
  // The checks below recompute the metric from its inputs and compare with the result, so operand order and the
  // shape of the formula matter: liquidity / market cap, not the reverse; (new - old) / old, not new / old.
  const close = (x: number) => r !== undefined && Number.isFinite(x) && Math.abs(r - x) <= Math.max(0.01, Math.abs(x) * 0.005);
  const ratio = (n: number, dnm: number) => dnm !== 0 && (close((n / dnm) * 100) || close(n / dnm));
  const change = (now: number, then: number) => then !== 0 && close(((now - then) / then) * 100);
  const distinct = (xs: { ref: string }[]) => new Set(xs.map((x) => x.ref)).size === xs.length;
  switch (concept) {
    case "liquidity ratio": {
      const L = vals(LIQ_REF), C = vals(CAP_REF).concat(vals(/volume/i));
      return L.some((l) => C.some((c) => ratio(l.value!, c.value!)));
    }
    case "price change": {
      const P = vals(PRICE_REF);
      if (P.length < 2 || !distinct(P)) return false;
      if (ATH_REF.test(label) || /\bath\b/i.test(label)) {
        const A = P.filter((i) => ATH_REF.test(i.ref)), N = P.filter((i) => !ATH_REF.test(i.ref));
        // Below the ATH: (price - ath) / ath, or its size (ath - price) / ath for a label that says "drop".
        return A.some((a) => N.some((n) => change(n.value!, a.value!) || close(((a.value! - n.value!) / a.value!) * 100)));
      }
      return P.some((x) => P.some((y) => x !== y && (change(x.value!, y.value!) || (DOWN_LABEL.test(`calc:${label}`) && close(((y.value! - x.value!) / y.value!) * 100)))));
    }
    case "market cap change": {
      const C = vals(CAP_REF);
      return C.length >= 2 && distinct(C) && C.some((x) => C.some((y) => x !== y && change(x.value!, y.value!)));
    }
    case "developer holdings": {
      const D = vals(/developer|deployer|creator|dev_/i), S = vals(/supply/i);
      return D.some((d) => S.some((sp) => ratio(d.value!, sp.value!)));
    }
    default:
      return true;
  }
}

/**
 * Like matches(), but a figure that states a direction must agree in sign with a raw evidence field:
 * "down 12%" can't be backed by +12. This applies to calculate results too, read through their label
 * the model chose (e.g. "(peak - price) / peak").
 */
export function matchesSigned(fig: Figure, cands: { value: number; derived: boolean; path?: string }[], dir: -1 | 0 | 1): boolean {
  return cands.some((c) => {
    // A calculation labelled as a fall ("drop from ATH", "close below high") reports its size as a positive number.
    const flip = c.derived && c.path && DOWN_LABEL.test(c.path) ? -1 : 1;
    if (dir !== 0 && c.value !== 0 && Math.sign(c.value) * flip !== dir) return false;
    return matches({ ...fig, value: Math.abs(fig.value) }, [c.value]);
  });
}

/** Every number inside a JSON value with the path of keys that leads to it. */
export function fieldsIn(data: unknown, path = "", acc: { path: string; value: number }[] = []): { path: string; value: number }[] {
  if (typeof data === "number") acc.push({ path, value: data });
  else if (typeof data === "string" && data.trim() !== "" && Number.isFinite(Number(data))) acc.push({ path, value: Number(data) });
  else if (Array.isArray(data)) data.forEach((d, i) => fieldsIn(d, `${path}[${i}]`, acc));
  else if (data && typeof data === "object") for (const [k, v] of Object.entries(data)) fieldsIn(v, path ? `${path}.${k}` : k, acc);
  return acc;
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
    const cited = ids.map((id) => ledger.get(id)).filter((e) => e !== undefined);
    const fields = cited.flatMap((e) => evidenceFields(e));
    let from = 0;
    for (const f of figures) {
      const text = f.text.replace(/[,.]+$/, "");
      const at = line.indexOf(text, from);
      // Words between figures that already labelled the previous one ("$3.18B market cap at $1,463") don't label this one.
      const before = at >= 0 ? line.slice(from, at) : "";
      const after = at >= 0 ? line.slice(at + text.length) : "";
      const c = at >= 0 ? conceptOf(before, after, f.isPercent ? PCT_WORDS : CONCEPT_WORDS) : null;
      if (at >= 0) from = at + text.length + (c && c.fromAfter >= 0 ? c.fromAfter : 0);
      if (isRuleFigure(f)) continue;
      const dir = at >= 0 ? directionOf(f, line.slice(0, at), after) : 0;
      if (!matchesSigned(f, fields, dir)) {
        const any = matches(f, fields.map((x) => x.value));
        issues.push({ line: i + 1, figure: f.text, reason: any ? `the sign is wrong: the cited evidence ${ids.join(", ")} has it ${dir < 0 ? "rising" : "falling"}` : `not found in cited evidence ${ids.join(", ")}` });
        continue;
      }
      // Field-level check: a figure labelled "liquidity" or "top 10 holders" must match a field of that kind,
      // not any number in the record. A calculate result is traceable to its named inputs, so it counts for any label;
      // its inputs keep the meaning of the field they were read from.
      const concept = f.isPercent && at >= 0 ? refinePct(c?.concept, line.slice(0, at), after) : c?.concept;
      if (!concept) continue;
      const re = (f.isPercent ? PCT_CONCEPTS : CONCEPTS)[concept];
      // Unlabelled rows (price history tuples like [time, price, volume]) can back any label.
      const pool = fields.filter((x) => (x.derived ? calcMeans(x.path, re, f.text.includes("$"), concept, x.calc) : /\]\[\d+\]$/.test(x.path) || re.test(x.path)));
      if (!matchesSigned(f, pool, dir)) issues.push({ line: i + 1, figure: f.text, reason: `matches a number in ${ids.join(", ")}, but not a ${concept} field` });
    }
  });
  return issues;
}
