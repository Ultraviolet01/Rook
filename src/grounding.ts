import { equivalent } from "./formula.js";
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
  // "value at the quoted price is $X": "at ... price" is the basis of a valuation, not what $X is.
  ["price", /(?<!\bat\s+(?:the\s+)?(?:[\w-]+\s+)?)\bprice\b/gi],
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

/** A raw field that holds a percentage (or basis points): only these can back a "%" figure directly. A $60 buy volume is not "60%". */
const PCT_FIELD = /pct|percent|share|bps|basis_?points|ratio|_change|change_|top_?10|concentration/i;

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
export const PCT_WORDS: [string, RegExp][] = [
  ["holder concentration", /\bholders?\b|\bwallets?\s+hold\b|\bconcentration\b/gi],
  ["developer holdings", /\b(?:deployer|developer|creator|dev)\b/gi],
  ["buy/sell split", /\b(?:buys?|sells?|buyers?|sellers?|buy[\s-]side|sell[\s-]side)\b/gi],
  ["transfer fee", /\b(?:transfer\s+)?fee\b/gi],
  ["supply", /\b(?:supply|circulating|locked|burned|burnt)\b/gi],
  ["liquidity ratio", /\b(?:liquidity|reserves?)\b/gi],
  ["price change", /\b(?:(?<!\bat\s+(?:the\s+)?(?:[\w-]+\s+)?)price|change|(?<!\bmak(?:e|es|ing)\s|\bmade\s)up(?!\s+to\b)|down|fell|rose|gained|lost|dropped|declined|jumped|climbed)\b/gi],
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
export interface EvField { path: string; value: number; derived: boolean; calc?: CalcInfo; flip?: -1 | 1 }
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
    if (typeof d?.result === "number") out.push({ path: `calc:${d.label ?? ""} [${refs}]`, value: d.result, derived: true, calc, flip: orientation(calc) });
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
 * Whether a calculate result can back a figure labelled with this concept: its label (or every input) must name
 * the concept, and a ratio ("a / b", "%", "multiple") can't back a dollar amount. Records with field references must
 * also be the metric itself (formulaFits), exactly; records from before field references existed are judged by label.
 */
export function calcMeans(path: string, re: RegExp, isDollar: boolean, concept = "", calc?: CalcInfo, claim = "", multiple = false): boolean {
  const m = /^calc:(.*) \[(.*)\]$/.exec(path);
  if (!m) return false;
  const [, label, refs] = m;
  const said = `${label} ${label.replace(/[\s-]+/g, "_")}`;
  const list = refs ? refs.split(" ") : [];
  const allRefs = list.length > 0 && list.every((r) => re.test(r) || tupleFits(r, concept));
  const refOk = !list.length || list.some((r) => re.test(r) || tupleFits(r, concept));
  if (!(re.test(said) || allRefs) || !refOk) return false;
  // A ratio or multiple can back "3.9%" or "39x", never a dollar amount.
  if (isDollar && /\s\/\s|%|\bratio\b|\bmultiple\b|\bper\b|\bshare\b|\bpct\b|\bpercent/i.test(label)) return false;
  if (calc && calc.inputs.length) return multiple ? multipleFits(concept, calc, claim) : formulaFits(concept, calc, claim);
  return true;
}

/**
 * A plain multiple ("volume is 40.5x FDV", "28.3x that reserve"): the labelled field is the denominator, and the
 * formula must be exactly numerator / denominator. When the sentence names the numerator (volume), the numerator
 * must be that kind of field.
 */
export function multipleFits(concept: string, calc: CalcInfo, claim = ""): boolean {
  const u = used(calc);
  if (u.length !== 2 || u.length !== calc.inputs.length || u[0].ref === u[1].ref) return false;
  const isDen: Record<string, (r: string) => boolean> = { "market cap": isCap, FDV: isCap, liquidity: isLiq, volume: isVolume, price: isPrice };
  const den = isDen[concept];
  if (!den) return false;
  const typed = (r: string) => isPrice(r) || isVolume(r) || isCap(r) || isLiq(r) || isSupply(r);
  const subject = /\bvolume\b/i.test(claim.split(/\d/)[0]) && concept !== "volume" ? isVolume : typed;
  return u.some((d) => den(d.ref) && u.some((n) => n !== d && subject(n.ref) && !den(n.ref) && equivalent(calc.formula, `${n.name} / ${d.name}`)));
}

/** A calculation checked against the metric its own label names, for figures whose sentence doesn't name one. */
export function calcIsItsLabel(calc: CalcInfo, f: Figure): boolean {
  const words = f.isPercent ? PCT_WORDS : CONCEPT_WORDS;
  // Labels with brackets or commas ("Net balance (buys minus sells, % of trades)"): fall back to the whole label.
  const c = conceptOf(calc.label, "", words)?.concept ?? conceptOf("", calc.label, words)?.concept
    ?? conceptOf(calc.label.replace(/[,;:()\[\]]|\band\b/g, " "), "", words)?.concept;
  const multiple = !f.isPercent && !f.text.includes("$");
  if (c) {
    const concept = f.isPercent ? refinePct(c, calc.label, "") ?? c : c;
    if (multiple ? multipleFits(concept, calc, calc.label) : formulaFits(concept, calc, calc.label)) return true;
  }
  // A move from a peak: "last close vs 30-day high %" must be (price - high) / high (x 100) over two price fields,
  // the reference being the one whose field is the high (or ATH).
  if (f.isPercent && /\b(?:high|ath|peak|all[\s-]time[\s-]high)\b/i.test(calc.label)) {
    const u = used(calc);
    const peak = u.filter((i) => isPrice(i.ref) && /high|ath|all_?time/i.test(i.ref));
    const other = u.filter((i) => isPrice(i.ref) && !peak.includes(i));
    if (u.length === 2 && peak.length === 1 && other.length === 1) {
      const [now, hi] = [other[0].name, peak[0].name];
      if ([`(${now} - ${hi}) / ${hi} * 100`, `(${hi} - ${now}) / ${hi} * 100`].some((t) => equivalent(calc.formula, t))) return true;
    }
  }
  // "Combined reserve of the top three pools": a dollar total of same-kind money fields, summed exactly.
  if (f.text.includes("$")) {
    const u = used(calc), kinds = u.map((i) => kindOf(i.ref)?.[0]);
    return u.length >= 2 && u.length === calc.inputs.length && new Set(u.map((i) => i.ref)).size === u.length
      && kinds.every((k) => k === kinds[0] && (k === "liquidity" || k === "volume"))
      && /\b(?:combined|total|sum|together)\b/i.test(calc.label) && equivalent(calc.formula, `(${u.map((i) => i.name).join(" + ")})`);
  }
  // "A as % of B", "A to B (x)", "A as a multiple of B", "combined share of ...": a ratio or a sum of named fields.
  return namedRatioOrSum(calc);
}

/** The kind of quantity an evidence field holds, and the words a label uses for it. */
const KINDS: [string, (r: string) => boolean, RegExp][] = [
  ["fdv", (r) => /fdv|fully_?diluted/i.test(r), /\bfdv\b|fully[\s-]diluted/i],
  ["market cap", (r) => /market_?cap|mcap/i.test(r) && !/change|pct/i.test(r), /market\s*cap|\bmcap\b/i],
  ["volume", (r) => isVolume(r), /\bvolume\b/i],
  ["liquidity", (r) => isLiq(r), /\bliquidity\b|\breserves?\b/i],
  ["supply", (r) => isSupply(r), /\bsupply\b/i],
  ["price", (r) => isPrice(r), /\bprice\b/i],
  // Another calculation's result (E20.result): a valuation such as balance x price, named "value" in labels.
  ["value", (r) => /^E\d+\.result$/.test(r), /\bvalue\b/i],
  ["holders", (r) => isHolderPct(r) || /holders?\[\d+\]\.percentage/i.test(r), /\bhold(?:ers?|s|ing)?\b|\bheld\b|\bwallets?\b/i],
];
const kindOf = (ref: string) => KINDS.find(([, t]) => t(ref));

/**
 * A general ratio or sum, checked exactly: "MOONCAT FDV as % of the category market cap" must be fdv / market cap
 * (x 100), with the numerator the kind the label names first and the denominator the kind it names after
 * "of", "to" or "vs". A "combined" share must be the sum of same-kind fields. Anything else isn't accepted.
 */
export function namedRatioOrSum(calc: CalcInfo): boolean {
  const u = used(calc);
  if (!u.length || u.length !== calc.inputs.length || new Set(u.map((i) => i.ref)).size !== u.length) return false;
  // A valuation computed inline: balance x price over another field ("value of the largest account ... as % of reserve").
  if (u.length === 3 && /\bvalue\b/i.test(calc.label)) {
    const bal = u.find((i) => isBalance(i.ref)), px = u.find((i) => isPrice(i.ref)), other = u.find((i) => i !== bal && i !== px);
    const ko = other && kindOf(other.ref);
    if (bal && px && other && ko && ko[2].test(calc.label))
      return [`(${bal.name} * ${px.name}) / ${other.name} * 100`, `(${bal.name} * ${px.name}) / ${other.name}`].some((t) => equivalent(calc.formula, t));
    return false;
  }
  const kinds = u.map((i) => kindOf(i.ref));
  if (kinds.some((k) => !k)) return false;
  if (u.length >= 2 && kinds.every((k) => k![0] === kinds[0]![0]) && /\b(?:combined|total|sum|together)\b/i.test(calc.label))
    return equivalent(calc.formula, `(${u.map((i) => i.name).join(" + ")})`);
  if (u.length !== 2 || kinds[0]![0] === kinds[1]![0]) {
    // Same kind on both sides ("LIANG volume as % of the category volume"): the label's order is the inputs' order.
    if (u.length !== 2) return false;
  }
  const split = /\s(?:as\s+(?:a\s+)?(?:%|percent|share|multiple|fraction)\s+of|to|vs\.?|versus|over|relative\s+to|of)\s/i.exec(calc.label);
  if (!split) return false;
  const left = calc.label.slice(0, split.index), right = calc.label.slice(split.index + split[0].length);
  for (const [n, d] of [[u[0], u[1]], [u[1], u[0]]]) {
    const kn = kindOf(n.ref)!, kd = kindOf(d.ref)!;
    const same = kn[0] === kd[0];
    // Different kinds: each side of the label names its own. Same kind: the label names it on both sides, and the
    // inputs are declared in the label's order (numerator first).
    const named = same ? kn[2].test(left) && kd[2].test(right) && n === u[0] : kn[2].test(left) && kd[2].test(right);
    if (named && (equivalent(calc.formula, `${n.name} / ${d.name} * 100`) || equivalent(calc.formula, `${n.name} / ${d.name}`))) return true;
  }
  return false;
}

/** Inputs the formula actually uses (a declared operand that never appears proves nothing). */
function used(calc: CalcInfo) {
  return calc.inputs.filter((i) => i.name && new RegExp(`\\b${i.name}\\b`).test(calc.formula));
}

/**
 * What a cell inside a history table holds. Tables carry their columns by position, so the path alone decides:
 * onchain_pool_ohlcv rows are [date, open, high, low, close, volume_usd], newest first;
 * coingecko_price_history prices_usd and volumes_usd are [date, value], oldest first.
 * Any other [i][j] cell has no known meaning and backs nothing typed.
 */
export function tupleCell(ref: string): { kind: "price" | "volume"; idx: number; newestFirst: boolean } | null {
  let m = /rows\[(\d+)\]\[(\d+)\]$/.exec(ref);
  if (m) { const c = Number(m[2]); return c >= 1 && c <= 4 ? { kind: "price", idx: Number(m[1]), newestFirst: true } : c === 5 ? { kind: "volume", idx: Number(m[1]), newestFirst: true } : null; }
  m = /(prices|volumes)_usd\[(\d+)\]\[1\]$/.exec(ref);
  if (m) return { kind: m[1] === "prices" ? "price" : "volume", idx: Number(m[2]), newestFirst: false };
  return null;
}
const TUPLE_CONCEPT: Record<string, "price" | "volume"> = { price: "price", "price change": "price", volume: "volume", "volume change": "volume" };
/** A history-table cell can back a concept only if its column is that kind ("volume" never backs a price). */
export function tupleFits(ref: string, concept: string): boolean {
  const t = tupleCell(ref);
  return Boolean(t && (TUPLE_CONCEPT[concept] === t.kind || (concept === "change" && t)));
}

// What each kind of evidence field is, by its path. Excludes overlap: a market-cap change is not a price.
const NOT_PRICE = /market_?cap|mcap|fdv|volume|vol_|reserve|liquidity|holder|supply|change|pct|percent/i;
const isPrice = (r: string) => tupleCell(r)?.kind === "price" || (!tupleCell(r) && !NOT_PRICE.test(r) && /price|close|open|high|low|\bath\b|_ath|ath_|\.ath|\batl\b|all_?time_?high/i.test(r));
const isVolume = (r: string) => tupleCell(r)?.kind === "volume" || (!tupleCell(r) && /volume|vol_usd/i.test(r) && !/change|pct/i.test(r));
const isCap = (r: string) => /market_?cap|mcap|fdv|fully_?diluted/i.test(r) && !/change|pct/i.test(r);
const isLiq = (r: string) => /reserve|liquidity/i.test(r);
const isHolderPct = (r: string) => /holder|top_?10|largest|accounts/i.test(r) && /percent|pct|share/i.test(r);
const isBalance = (r: string) => /amount|balance|ui_?amount/i.test(r);
const isSupply = (r: string) => /supply/i.test(r);
const isTotalSupply = (r: string) => /max_?supply|total_?supply|\.supply$/i.test(r);
const isDev = (r: string) => /developer|deployer|creator|dev_/i.test(r);
/** A developer's token balance (an amount), not a field that is already a percentage of supply. */
const isDevBalance = (r: string) => isDev(r) && /amount|balance|tokens|holding(?!_?(?:pct|percent|share))/i.test(r) && !/pct|percent|share|ratio|bps/i.test(r);
const isBuy = (r: string) => /buy/i.test(r);
const isSell = (r: string) => /sell/i.test(r);
const isBps = (r: string) => /bps|basis_?points/i.test(r);
const ATH_REF = /\bath\b|_ath|ath_|\.ath|all_?time_?high/i;

/**
 * Whether a calculation IS the metric it backs. Each supported metric has a definition; the formula must be exactly
 * that function of its inputs (`equivalent`: symbolic, not sampled), with each input playing its role (numerator,
 * base, the current or earlier observation). A metric without a definition here is rejected: fail closed.
 */
export function formulaFits(concept: string, calc: CalcInfo, claim = ""): boolean {
  const u = used(calc);
  if (!u.length || u.length !== calc.inputs.length) return false;
  if (new Set(u.map((i) => i.ref)).size !== u.length) return false; // the same observation twice proves nothing
  const f = calc.formula, label = calc.label;
  const is = (target: string) => equivalent(f, target);
  const pick = (test: (r: string) => boolean) => u.filter((i) => test(i.ref));
  const all = (test: (r: string) => boolean) => u.every((i) => test(i.ref));
  const sum = (xs: { name: string }[]) => `(${xs.map((x) => x.name).join(" + ")})`;
  const share = (n: string, d: string) => is(`${n} / ${d} * 100`) || is(`${n} / ${d}`);
  const change = (now: string, then: string) => is(`(${now} - ${then}) / ${then} * 100`) || is(`(${then} - ${now}) / ${then} * 100`);
  // Two observations of the same kind, in a known order, as a change (signed, or the size of a fall).
  const changeOf = (test: (r: string) => boolean) => {
    const P = pick(test);
    if (P.length !== 2 || u.length !== 2) return false;
    const o = chronology(P[0].ref, P[1].ref);
    if (!o) return false;
    const [now, then] = o === 1 ? [P[0], P[1]] : [P[1], P[0]];
    return change(now.name, then.name);
  };
  switch (concept) {
    // ---- percentages ----
    case "liquidity ratio": {
      // Liquidity as a share of market cap and liquidity against volume are different metrics.
      // The sentence and the label must name the same denominator; if they disagree, the calculation isn't the claim.
      const denom = (t: string) => {
        const v = /\bvolume\b/i.test(t), c = /market\s*cap|mcap|\bfdv\b|fully[\s-]diluted/i.test(t);
        return v && c ? "both" : v ? "volume" : c ? "cap" : null;
      };
      const inClaim = denom(claim), inLabel = denom(label);
      if (inClaim === "both" || inLabel === "both" || (inClaim && inLabel && inClaim !== inLabel)) return false;
      const wantVolume = (inClaim ?? inLabel) === "volume";
      const L = pick(isLiq), D = pick(wantVolume ? isVolume : isCap);
      // One liquidity figure, or several pools' reserves summed (how Rook measures liquidity), over one denominator.
      if (D.length !== 1 || L.length < 1 || L.length !== u.length - 1) return false;
      return L.length === 1 ? share(L[0].name, D[0].name) : share(sum(L), D[0].name);
    }
    case "price change": return changeOf(isPrice);
    case "market cap change": return changeOf(isCap);
    case "volume change": return changeOf(isVolume);
    case "change": return changeOf(isPrice) || changeOf(isCap) || changeOf(isVolume);
    case "holder concentration": {
      // Summed holder percentages, or summed balances over the supply.
      if (all(isHolderPct)) return is(sum(u));
      const S = pick(isTotalSupply), B = pick(isBalance);
      return S.length === 1 && B.length === u.length - 1 && B.length > 0 && share(sum(B), S[0].name);
    }
    case "developer holdings": {
      const D = pick(isDevBalance).filter((i) => !isSupply(i.ref)), S = pick(isTotalSupply);
      return u.length === 2 && D.length === 1 && S.length === 1 && share(D[0].name, S[0].name);
    }
    case "buy/sell split": {
      const B = pick((r) => isBuy(r) && !isSell(r)), S = pick((r) => isSell(r) && !isBuy(r));
      // Buys or sells as a share of all sampled trades from the same record: "180 of 300 trades were sells".
      const T = pick((r) => !isBuy(r) && !isSell(r) && /\.(?:trades_sampled|total_trades|trade_count|trades)$/i.test(r));
      if (u.length === 2 && T.length === 1 && B.length + S.length === 1) {
        const side = (B[0] ?? S[0]);
        if (side.ref.split(".")[0] === T[0].ref.split(".")[0]) return share(side.name, T[0].name);
      }
      if (u.length !== 2 || B.length !== 1 || S.length !== 1) return false;
      const [b, s] = [B[0].name, S[0].name];
      // Includes the net balance, (buys - sells) / (buys + sells), either way round.
      return is(`${b} / (${b} + ${s}) * 100`) || is(`${s} / (${b} + ${s}) * 100`) || share(b, s) || share(s, b)
        || is(`(${b} - ${s}) / (${b} + ${s}) * 100`) || is(`(${s} - ${b}) / (${b} + ${s}) * 100`);
    }
    case "supply": {
      // A part of the supply (circulating, locked, burned) as a share of the total or max supply.
      const T = pick(isTotalSupply), P = pick((r) => isSupply(r) && !isTotalSupply(r));
      if (u.length !== 2 || T.length < 1 || !pick(isSupply).length) return false;
      if (P.length === 1 && T.length === 1) return share(P[0].name, T[0].name);
      // Two totals from different sources: the gap between them as a share of one ("on-chain vs CoinGecko").
      return T.length === 2 && (change(T[0].name, T[1].name) || change(T[1].name, T[0].name));
    }
    case "transfer fee": {
      const F = pick(isBps);
      return u.length === 1 && F.length === 1 && is(`${F[0].name} / 100`);
    }
    // ---- dollar amounts ----
    case "liquidity": return all(isLiq) && is(sum(u));
    case "volume": return all(isVolume) && is(sum(u));
    case "market cap":
    case "FDV": {
      if (all(isCap)) return is(sum(u));
      const P = pick(isPrice), S = pick(isSupply);
      return u.length === 2 && P.length === 1 && S.length === 1 && is(`${P[0].name} * ${S[0].name}`);
    }
    case "price": {
      const C = pick(isCap), S = pick(isSupply);
      return u.length === 2 && C.length === 1 && S.length === 1 && is(`${C[0].name} / ${S[0].name}`);
    }
    default:
      // No definition for this metric: a calculation can't be shown to be it.
      return false;
  }
}

/**
 * For a two-observation change, read its direction from the formula, not the label:
 * (now - then) / then is a signed change (+1); (then - now) / then, or 1 - now / then, is the size of a fall (-1).
 * Undefined when the formula isn't a change between two observations in a known order.
 */
export function orientation(calc: CalcInfo): -1 | 1 | undefined {
  const u = used(calc);
  if (u.length !== 2 || u.length !== calc.inputs.length || u[0].ref === u[1].ref) return undefined;
  const o = chronology(u[0].ref, u[1].ref);
  if (!o) return undefined;
  const [now, then] = o === 1 ? [u[0].name, u[1].name] : [u[1].name, u[0].name];
  for (const k of ["100", "1"]) {
    if (equivalent(calc.formula, `(${now} - ${then}) / ${then} * ${k}`)) return 1;
    if (equivalent(calc.formula, `(${then} - ${now}) / ${then} * ${k}`)) return -1;
  }
  return undefined;
}

/** The role of an observation: a reference point (ATH, high, an earlier value), a history-table cell, or the current one. */
function role(ref: string): { kind: "ref" | "now" | "cell"; order?: number } {
  const t = tupleCell(ref);
  // Position in time: higher is newer.
  if (t) return { kind: "cell", order: t.newestFirst ? -t.idx : t.idx };
  if (ATH_REF.test(ref) || /high|peak|ago|prev|previous|\bopen|_open|first|start|initial|launch|_then|old/i.test(ref)) return { kind: "ref" };
  return { kind: "now" };
}

/**
 * Which of two observations is the current one: 1 if the first, -1 if the second, null if it can't be told.
 * Named reference points (ath, high, *_24h_ago, open) are the earlier value; history cells are ordered by their table
 * (OHLCV newest first, CoinGecko history oldest first); a current field is newer than any history cell.
 */
export function chronology(a: string, b: string): 1 | -1 | null {
  const x = role(a), y = role(b);
  if (x.kind === "ref" && y.kind !== "ref") return -1;
  if (y.kind === "ref" && x.kind !== "ref") return 1;
  if (x.kind === "cell" && y.kind === "cell") {
    if (tupleCell(a)!.kind !== tupleCell(b)!.kind || x.order === y.order) return null;
    return x.order! > y.order! ? 1 : -1;
  }
  if (x.kind === "now" && y.kind === "cell") return 1;
  if (y.kind === "now" && x.kind === "cell") return -1;
  return null;
}

/**
 * Like matches(), but a figure that states a direction must agree in sign with a raw evidence field:
 * "down 12%" can't be backed by +12. This applies to calculate results too, read through their label
 * the model chose (e.g. "(peak - price) / peak").
 */
export function matchesSigned(fig: Figure, cands: { value: number; derived: boolean; path?: string }[], dir: -1 | 0 | 1): boolean {
  return cands.some((c) => {
    // A calculation labelled as a fall ("drop from ATH", "close below high") reports its size as a positive number.
    const flip = (c as { flip?: -1 | 1 }).flip ?? (c.derived && c.path && DOWN_LABEL.test(c.path) ? -1 : 1);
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

/** A four-digit year written inside a string of the evidence (not a numeric field, which the normal check covers). */
function yearInText(data: unknown, year: string): boolean {
  if (typeof data === "string") return new RegExp(`(?<![\\d.,])${year}(?![\\d.,]\\d)`).test(data) && !/^-?\d+(\.\d+)?$/.test(data.trim());
  if (Array.isArray(data)) return data.some((d) => yearInText(d, year));
  if (data && typeof data === "object") return Object.values(data).some((d) => yearInText(d, year));
  return false;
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
      // A year quoted from a cited text field ("launched on Christmas Day 2022" in the project description).
      if (!f.isPercent && !f.text.includes("$") && Number.isInteger(f.value) && f.value >= 1990 && f.value <= 2100 && /^\d{4}$/.test(text)
        && cited.some((e) => yearInText(e.data, text))) continue;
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
      if (!concept) {
        // The sentence doesn't say what the figure is. Raw fields can still back it, but a calculation only if it is
        // a valid instance of the metric its own label names (unlabelled or unknown metrics fail closed).
        const pool = fields.filter((x) => !x.derived || !x.calc?.inputs.length || calcIsItsLabel(x.calc, f));
        if (!matchesSigned(f, pool, dir)) issues.push({ line: i + 1, figure: f.text, reason: `matches only a calculation in ${ids.join(", ")} that isn't the metric its label names` });
        continue;
      }
      const re = (f.isPercent ? PCT_CONCEPTS : CONCEPTS)[concept];
      // Unlabelled rows (price history tuples like [time, price, volume]) can back any label.
      // History-table cells back only the kind of their column: a volume cell never backs a price.
      const pool = fields.filter((x) => (x.derived ? calcMeans(x.path, re, f.text.includes("$"), concept, x.calc, line, !f.isPercent && !f.text.includes("$")) : tupleCell(x.path) ? !f.isPercent && TUPLE_CONCEPT[concept] === tupleCell(x.path)!.kind : re.test(x.path) && (!f.isPercent || PCT_FIELD.test(x.path))));
      if (!matchesSigned(f, pool, dir)) issues.push({ line: i + 1, figure: f.text, reason: `matches a number in ${ids.join(", ")}, but not a ${concept} field` });
    }
  });
  return issues;
}
