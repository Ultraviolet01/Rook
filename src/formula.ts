/**
 * A restricted arithmetic language for calculate formulas: numbers, operand names (a-h), + - * / and parentheses,
 * and an exact check that two formulas are the same function.
 */
export type Node =
  | { t: "num"; v: string }
  | { t: "var"; name: string }
  | { t: "neg"; x: Node }
  | { t: "bin"; op: "+" | "-" | "*" | "/"; l: Node; r: Node };

export const MAX_FORMULA_CHARS = 300, MAX_TOKENS = 120, MAX_DEPTH = 12, MAX_TERMS = 256, MAX_OPS = 50_000;

export function parseFormula(src: string): Node {
  // Resource limits: a formula is a short ratio of a few fields, never an essay.
  if (src.length > MAX_FORMULA_CHARS) throw new Error(`formula longer than ${MAX_FORMULA_CHARS} characters`);
  const toks = src.match(/\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|\.\d+|[A-Za-z_]\w*|[()+\-*/]|\S/g) ?? [];
  let i = 0;
  const peek = () => toks[i];
  const take = (s?: string) => {
    const t = toks[i++];
    if (t === undefined || (s && t !== s)) throw new Error(`unexpected ${t ?? "end"} in formula`);
    return t;
  };
  const expr = (): Node => {
    let n = term();
    while (peek() === "+" || peek() === "-") n = { t: "bin", op: take() as "+" | "-", l: n, r: term() };
    return n;
  };
  const term = (): Node => {
    let n = unary();
    while (peek() === "*" || peek() === "/") n = { t: "bin", op: take() as "*" | "/", l: n, r: unary() };
    return n;
  };
  const unary = (): Node => (peek() === "-" ? (take(), { t: "neg", x: unary() }) : peek() === "+" ? (take(), unary()) : atom());
  const atom = (): Node => {
    const t = take();
    if (t === "(") { const n = expr(); take(")"); return n; }
    if (/^\.?\d/.test(t)) return { t: "num", v: t };
    if (/^[A-Za-z_]\w*$/.test(t)) return { t: "var", name: t };
    throw new Error(`unexpected ${t} in formula`);
  };
  if (toks.length > MAX_TOKENS) throw new Error(`formula has more than ${MAX_TOKENS} tokens`);
  let depth = 0;
  for (const t of toks) { depth += t === "(" ? 1 : t === ")" ? -1 : 0; if (depth > MAX_DEPTH) throw new Error(`brackets nested deeper than ${MAX_DEPTH}`); }
  const n = expr();
  if (i !== toks.length) throw new Error(`unexpected ${toks[i]} in formula`);
  return n;
}

export function evaluate(n: Node, env: Record<string, number>): number {
  switch (n.t) {
    case "num": return Number(n.v);
    case "var": { const v = env[n.name]; if (v === undefined) throw new Error(`unknown operand ${n.name}`); return v; }
    case "neg": return -evaluate(n.x, env);
    case "bin": {
      const l = evaluate(n.l, env), r = evaluate(n.r, env);
      return n.op === "+" ? l + r : n.op === "-" ? l - r : n.op === "*" ? l * r : l / r;
    }
  }
}

/** Operand names a formula uses. */
export function formulaVars(n: Node, out = new Set<string>()): Set<string> {
  if (n.t === "var") out.add(n.name);
  else if (n.t === "neg") formulaVars(n.x, out);
  else if (n.t === "bin") { formulaVars(n.l, out); formulaVars(n.r, out); }
  return out;
}
/** Number literals a formula contains. */
export function formulaNumbers(n: Node, out: string[] = []): string[] {
  if (n.t === "num") out.push(n.v);
  else if (n.t === "neg") formulaNumbers(n.x, out);
  else if (n.t === "bin") { formulaNumbers(n.l, out); formulaNumbers(n.r, out); }
  return out;
}

// ---- Exact symbolic form: a formula becomes a ratio of two polynomials with exact rational coefficients. ----

type Q = { n: bigint; d: bigint }; // rational, d > 0, reduced
const gcd = (a: bigint, b: bigint): bigint => { a = a < 0n ? -a : a; b = b < 0n ? -b : b; while (b) [a, b] = [b, a % b]; return a || 1n; };
const q = (n: bigint, d = 1n): Q => { if (d < 0n) { n = -n; d = -d; } const g = gcd(n, d); return { n: n / g, d: d / g }; };
const qadd = (x: Q, y: Q) => q(x.n * y.d + y.n * x.d, x.d * y.d);
const qmul = (x: Q, y: Q) => q(x.n * y.n, x.d * y.d);

/** A decimal literal ("0.5", "1e2", "2.5E-3") as an exact rational. */
function qparse(s: string): Q {
  const m = /^(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(s);
  if (!m) throw new Error(`bad number ${s}`);
  const frac = m[2] ?? "";
  let n = BigInt((m[1] || "0") + frac), d = 10n ** BigInt(frac.length);
  const e = Number(m[3] ?? 0);
  if (Math.abs(e) > 30) throw new Error("exponent too large");
  if (e > 0) n *= 10n ** BigInt(e); else d *= 10n ** BigInt(-e);
  return q(n, d);
}

/** Polynomial: monomial key ("a*a*b", sorted operand names; "" for the constant) -> coefficient. */
type Poly = Map<string, Q>;
const pconst = (c: Q): Poly => (c.n === 0n ? new Map() : new Map([["", c]]));
function padd(x: Poly, y: Poly, sign = 1n): Poly {
  const out = new Map(x);
  for (const [k, c] of y) {
    const s = qadd(out.get(k) ?? q(0n), q(c.n * sign, c.d));
    if (s.n === 0n) out.delete(k); else out.set(k, s);
  }
  return out;
}
let budget = MAX_OPS;
function spend(n: number) { budget -= n; if (budget < 0) throw new Error("formula too expensive to compare"); }
function capped(p: Poly): Poly { if (p.size > MAX_TERMS) throw new Error(`more than ${MAX_TERMS} polynomial terms`); return p; }

function pmul(x: Poly, y: Poly): Poly {
  spend(x.size * y.size);
  let out: Poly = new Map();
  for (const [k1, c1] of x) for (const [k2, c2] of y) {
    const key = [...(k1 ? k1.split("*") : []), ...(k2 ? k2.split("*") : [])].sort().join("*");
    if (key.split("*").length > 12) throw new Error("formula too large");
    out = padd(out, new Map([[key, qmul(c1, c2)]]));
  }
  return capped(out);
}
const pzero = (x: Poly) => x.size === 0;

/** num / den, both polynomials. */
type RatFn = { num: Poly; den: Poly };
function toRat(n: Node): RatFn {
  switch (n.t) {
    case "num": return { num: pconst(qparse(n.v)), den: pconst(q(1n)) };
    case "var": return { num: new Map([[n.name, q(1n)]]), den: pconst(q(1n)) };
    case "neg": { const x = toRat(n.x); return { num: padd(new Map(), x.num, -1n), den: x.den }; }
    case "bin": {
      const l = toRat(n.l), r = toRat(n.r);
      if (n.op === "*") return { num: pmul(l.num, r.num), den: pmul(l.den, r.den) };
      if (n.op === "/") {
        if (pzero(r.num)) throw new Error("division by zero");
        return { num: pmul(l.num, r.den), den: pmul(l.den, r.num) };
      }
      const s = n.op === "+" ? 1n : -1n;
      return { num: padd(pmul(l.num, r.den), pmul(r.num, l.den), s), den: pmul(l.den, r.den) };
    }
  }
}

/**
 * Whether two formulas are the same function of their operands, exactly: both are reduced to p/q with exact
 * rational coefficients and compared by cross-multiplication (p1*q2 - p2*q1 must be the zero polynomial).
 * "a / b * 100 * 0 + 4" is the constant 4, not a/b*100, at every input; "100 * a / b" is a/b*100 at every input.
 * Not a sampling test: no choice of inputs can make an inequivalent formula pass.
 */
export function equivalent(formula: string, target: string): boolean {
  budget = MAX_OPS;
  try {
    const fx = parseFormula(formula), fy = parseFormula(target);
    const x = toRat(fx), y = toRat(fy);
    if (!pzero(padd(pmul(x.num, y.den), pmul(y.num, x.den), -1n))) return false;
    // Same algebra is not enough: the domains must match too. "a / a * b" equals b except where a = 0, and
    // "a / (b * c) * ((b + 1) / (b + 1))" equals a / (b * c) except where b = -1. The formula must divide by exactly the
    // factors the definition divides by (at any depth), so both are defined at the same inputs.
    // Both directions: the formula may not add a divisor (undefined where the definition isn't) nor drop one
    // (defined where the definition isn't, e.g. "1" for "a / a"). The domains must be the same.
    const dx = new Set(divisorFactors(fx)), dy = new Set(divisorFactors(fy));
    return dx.size === dy.size && [...dx].every((k) => dy.has(k));
  } catch {
    return false;
  }
}

/**
 * The factors a formula divides by, anywhere in it, as canonical polynomial keys. A divisor is split on
 * multiplication and division (x / (y * z) divides by y and z; x / (y / z) is zero where y is, and divides by z),
 * constants are dropped (they're never zero: a literal 0 divisor is refused earlier), and every other factor, such as
 * a sum "b + 1", is one irreducible-for-our-purposes factor, normalised so "2 * b" and "b" or "b + c" and "c + b" match.
 * Repeated factors collapse: b * b divides by b. A factor we can't split (an expanded product inside a sum) is kept whole,
 * which can only make the check stricter.
 */
function divisorFactors(n: Node, out: string[] = []): string[] {
  if (n.t === "neg") divisorFactors(n.x, out);
  else if (n.t === "bin") {
    divisorFactors(n.l, out);
    divisorFactors(n.r, out);
    if (n.op === "/") for (const f of factorsOf(n.r)) out.push(f);
  }
  return out;
}
/** Where an expression is zero, as factors: a product is zero where any factor is; a quotient where its numerator is. */
function factorsOf(n: Node): string[] {
  if (n.t === "num") return [];
  if (n.t === "neg") return factorsOf(n.x);
  if (n.t === "bin" && n.op === "*") return [...factorsOf(n.l), ...factorsOf(n.r)];
  if (n.t === "bin" && n.op === "/") return factorsOf(n.l);
  const r = toRat(n);
  return pzero(r.num) ? ["0"] : splitCommon(r.num);
}

/**
 * Pull out operands common to every term, so "a*b + a*c" gives the factors a and b + c, the same as "a * (b + c)".
 * This is not full polynomial factorisation: "a*a - b*b" stays one factor and won't match "(a - b) * (a + b)".
 * Those cases are rejected (a false negative, never a false accept); Rook's metric definitions and the agent's
 * formulas use plain products and quotients of fields, where this split is enough.
 */
function splitCommon(p: Poly): string[] {
  const terms = [...p.keys()].map((k) => (k ? k.split("*") : []));
  const count = (t: string[], v: string) => t.filter((x) => x === v).length;
  const common: string[] = [];
  for (const v of new Set(terms.flat())) {
    const m = Math.min(...terms.map((t) => count(t, v)));
    if (m > 0) common.push(v); // a repeated factor (a*a) is still the one factor a
  }
  if (!common.length) return [canonical(p)];
  const rest: Poly = new Map();
  for (const [k, c] of p) {
    const t = k ? k.split("*") : [];
    for (const v of common) { const m = Math.min(...terms.map((x) => count(x, v))); for (let i = 0; i < m; i++) t.splice(t.indexOf(v), 1); }
    rest.set(t.sort().join("*"), c);
  }
  const restKeys = [...rest.keys()];
  // What's left is a constant when p was a single monomial (a*b): just the operands.
  return restKeys.length === 1 && restKeys[0] === "" ? common : [...common, canonical(rest)];
}
/** A polynomial up to a constant multiple: scale so the first monomial (in key order) has coefficient 1. */
function canonical(p: Poly): string {
  const keys = [...p.keys()].sort();
  const lead = p.get(keys[0])!;
  return keys.map((k) => { const c = qmul(p.get(k)!, q(lead.d, lead.n)); return `${c.n}/${c.d}${k ? "*" + k : ""}`; }).join("+");
}
