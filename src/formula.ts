/**
 * A restricted arithmetic parser for calculate formulas: numbers, operand names (a-h), + - * / and parentheses.
 * Used to check that a formula *is* a given metric, not just that its result happens to equal it.
 */
export type Node =
  | { t: "num"; v: number }
  | { t: "var"; name: string }
  | { t: "neg"; x: Node }
  | { t: "bin"; op: "+" | "-" | "*" | "/"; l: Node; r: Node };

export function parseFormula(src: string): Node {
  const toks = src.match(/\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|[A-Za-z_]\w*|[()+\-*/]|\S/g) ?? [];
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
    if (/^\d/.test(t)) return { t: "num", v: Number(t) };
    if (/^[A-Za-z_]\w*$/.test(t)) return { t: "var", name: t };
    throw new Error(`unexpected ${t} in formula`);
  };
  const n = expr();
  if (i !== toks.length) throw new Error(`unexpected ${toks[i]} in formula`);
  return n;
}

export function evaluate(n: Node, env: Record<string, number>): number {
  switch (n.t) {
    case "num": return n.v;
    case "var": { const v = env[n.name]; if (v === undefined) throw new Error(`unknown operand ${n.name}`); return v; }
    case "neg": return -evaluate(n.x, env);
    case "bin": {
      const l = evaluate(n.l, env), r = evaluate(n.r, env);
      return n.op === "+" ? l + r : n.op === "-" ? l - r : n.op === "*" ? l * r : l / r;
    }
  }
}

/**
 * Whether `formula`, as a function of its operands, is the same function as `target`. Checked by evaluating both at
 * many random points (polynomial identity testing): a formula that only matches at the real inputs, such as
 * "a / b * 100 * 0 + 4", or one with swapped operands, differs almost everywhere else.
 */
export function sameFunction(formula: string, names: string[], target: (env: Record<string, number>) => number, trials = 24): boolean {
  let tree: Node;
  try { tree = parseFormula(formula); } catch { return false; }
  // Deterministic pseudo-random points so results are reproducible.
  let seed = 0x9e3779b9;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return 0.5 + (seed / 2 ** 32) * 99.5; };
  for (let k = 0; k < trials; k++) {
    const env: Record<string, number> = {};
    for (const n of names) env[n] = rnd();
    let a: number, b: number;
    try { a = evaluate(tree, env); b = target(env); } catch { return false; }
    if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
    if (Math.abs(a - b) > 1e-9 * Math.max(1, Math.abs(b))) return false;
  }
  return true;
}
