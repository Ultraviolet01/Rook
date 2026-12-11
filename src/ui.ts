import { MOTION_CSS, MOTION_JS } from "./motion.js";
/**
 * Rook's "Lift" look for the web app: shared shell, the landing page and the memo page.
 * Server-rendered HTML; every figure on the memo page is read from the memo's own evidence.json.
 */
import { EvidenceLedger, type Evidence } from "./evidence.js";
import { renderMarkdown } from "./markdown.js";
import { parseVerdict, runChecks, summarizeChecks, type Check, type Verdict } from "./verdict.js";

export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export const LIFT_CSS = `
:root{--bg:#0a0a0c;--card:#161619;--card2:#1c1c20;--line:#2a2a30;--line2:#34343b;--text:#f2f2f4;--muted:#a1a1aa;--dim:#71717a;
--violet:#b9a6ff;--ink:#17112e;--green:#4ade80;--amber:#f5b544;--red:#f87171;--blue:#7aa2ff}
*{box-sizing:border-box;margin:0;padding:0}
body{background:var(--bg);color:var(--text);font:16px/1.55 Inter,system-ui,sans-serif;min-height:100vh;position:relative;overflow-x:hidden}
body::before{content:"";position:absolute;inset:0 0 auto 0;height:720px;pointer-events:none;z-index:0;
background:radial-gradient(900px 480px at 30% -10%,rgba(140,110,255,.22),transparent 70%),radial-gradient(700px 420px at 85% 0%,rgba(74,222,128,.07),transparent 70%)}
a{color:inherit}
.wrap{position:relative;z-index:1;max-width:1200px;margin:0 auto;padding:0 24px}
.narrow{max-width:760px}
.mono,code{font-family:"JetBrains Mono",ui-monospace,monospace}
.serif{font-family:"Instrument Serif",Georgia,serif;font-weight:400;letter-spacing:-.01em}
.label{font:500 12px "JetBrains Mono",monospace;letter-spacing:.08em;text-transform:uppercase;color:var(--dim)}
.m{color:var(--muted)}
.card{background:linear-gradient(180deg,var(--card2),var(--card));border:1px solid var(--line);border-radius:20px}
.lift{box-shadow:0 1px 0 rgba(255,255,255,.05) inset,0 24px 60px -20px rgba(0,0,0,.8)}
.t-green{--c:var(--green)}.t-amber{--c:var(--amber)}.t-red{--c:var(--red)}.t-violet{--c:var(--violet)}.t-blue{--c:var(--blue)}.t-grey{--c:#8b8b94}
.tint{background:linear-gradient(180deg,color-mix(in srgb,var(--c) 10%,var(--card2)),color-mix(in srgb,var(--c) 5%,var(--card)));border:1px solid color-mix(in srgb,var(--c) 45%,transparent)}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:52px;padding:0 28px;border-radius:999px;font:600 16px Inter,sans-serif;text-decoration:none;border:0;cursor:pointer}
.btn.primary{background:var(--violet);color:var(--ink);box-shadow:0 10px 40px -10px rgba(185,166,255,.7)}
.btn.ghost{background:var(--card2);border:1px solid var(--line2);color:var(--text)}
.btn.sm{min-height:44px;padding:0 20px;font-size:15px}
a:focus-visible,button:focus-visible{outline:2px solid var(--violet);outline-offset:3px}
nav.top{display:flex;align-items:center;justify-content:space-between;height:84px}
.logo{display:flex;align-items:center;gap:10px;font:30px "Instrument Serif",Georgia,serif;text-decoration:none}
.logo svg{color:var(--violet)}
.links{display:flex;gap:28px;align-items:center;color:var(--muted);font-size:16px}
.links a{text-decoration:none}
.check{width:26px;height:26px;border-radius:8px;display:inline-grid;place-items:center;font:700 14px Inter,sans-serif;color:var(--c);background:color-mix(in srgb,var(--c) 16%,transparent);flex:none}
.cite{font:500 13px "JetBrains Mono",monospace;color:var(--violet);text-decoration:none}
.chip{display:inline-flex;align-items:center;gap:6px;padding:4px 12px;border-radius:999px;font:600 13px Inter,sans-serif;color:var(--c);background:color-mix(in srgb,var(--c) 14%,transparent)}
.up{color:var(--green)}.dn{color:var(--red)}
footer{text-align:center;color:var(--dim);padding:56px 0 64px;font-size:14px}
/* generic content pages (connect, proof, overview) */
.page h1{font:400 44px/1.05 "Instrument Serif",Georgia,serif;margin:8px 0 14px}
.page h2{font:400 30px "Instrument Serif",Georgia,serif;margin:32px 0 10px}
.page .card{padding:18px 22px;margin:12px 0}
.page .bad{border-color:color-mix(in srgb,var(--red) 55%,transparent);background:linear-gradient(180deg,color-mix(in srgb,var(--red) 10%,var(--card2)),var(--card))}
.page .btn{width:100%;margin:8px 0}
.page .b1{background:var(--violet);color:var(--ink)}.page .b2{background:var(--card2);border:1px solid var(--line2);color:var(--text)}
.page .k{font:500 12px "JetBrains Mono",monospace;letter-spacing:.08em;text-transform:uppercase;color:var(--dim)}
.tbl{overflow-x:auto}table{border-collapse:collapse;font-size:13px;width:100%}td,th{border-bottom:1px solid var(--line);padding:7px 8px;text-align:left;vertical-align:top}
tr:target{background:color-mix(in srgb,var(--violet) 18%,transparent)}[hidden]{display:none!important}
.md h1{display:none}.md h2{font:400 28px "Instrument Serif",Georgia,serif;margin:28px 0 8px}.md h3{font-size:17px;margin:18px 0 6px}
.md p,.md li{color:#d4d4d8;margin:6px 0}.md ul{padding-left:20px}.md a.ev,.md a{color:var(--violet);text-decoration:none;font-family:"JetBrains Mono",monospace;font-size:.9em}
.md hr{border:0;border-top:1px solid var(--line);margin:24px 0}.md code{font-size:13px;word-break:break-all}
@media (max-width:900px){.links .hide{display:none}}
`;

export const ROOK_MARK = `<svg width="24" height="26" viewBox="0 0 26 28" fill="none" stroke="currentColor" stroke-width="2.3" aria-hidden="true"><path d="M3 2h4v4h4V2h4v4h4V2h4v8l-3 3v10h3v3H2v-3h3V13L2 10V2z" stroke-linejoin="round"/></svg>`;

const FONTS = `<link rel="preconnect" href="https://fonts.googleapis.com"><link href="https://fonts.googleapis.com/css2?family=Instrument+Serif&family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;600&display=swap" rel="stylesheet">`;

export function shell(title: string, body: string, opts: { css?: string; script?: string; nav?: string } = {}) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · Rook</title>${FONTS}<style>${LIFT_CSS}${opts.css ?? ""}${MOTION_CSS}</style></head><body>
<div class="wrap"><nav class="top"><a class="logo" href="/">${ROOK_MARK}Rook</a><div class="links">${opts.nav ?? `<a class="btn ghost sm" href="/overview">Open app</a>`}</div></nav></div>
${body}${opts.script ? `<script>${opts.script}</script>` : ""}<script>${MOTION_JS}</script></body></html>`;
}

// ---------- gauge ----------

const VERDICT_ORDER: Verdict[] = ["High risk", "Interesting but wait", "Worth watching", "Strong early signals"];
const VERDICT_TONE: Record<Verdict, string> = { "High risk": "t-red", "Interesting but wait": "t-amber", "Worth watching": "t-blue", "Strong early signals": "t-green" };
const ARCS = ["M40 150 A110 110 0 0 1 72 72", "M82 62 A110 110 0 0 1 145 40", "M157 40 A110 110 0 0 1 218 62", "M228 72 A110 110 0 0 1 260 150"];
const ARC_COLOURS = ["#f87171", "#f5b544", "#7aa2ff", "#4ade80"];
const ARC_DIM = ["#5a2f2f", "#5c4a25", "#2f4366", "#2c5a3d"];

/** Semicircle gauge; the active segment glows. index null draws it with no needle (unknown or held back). */
export function gauge(index: number | null, width = 300) {
  const arcs = ARCS.map((d, i) => {
    const on = i === index;
    return `${on ? `<path d="${d}" stroke="${ARC_COLOURS[i]}" filter="url(#glow)" opacity=".7"/>` : ""}<path d="${d}" stroke="${on ? ARC_COLOURS[i] : ARC_DIM[i]}"/>`;
  }).join("");
  // Needle points at the middle of the active segment: 157.5°, 112.5°, 67.5°, 22.5° from the positive x axis.
  const needle = index === null ? "" : (() => {
    const a = ((157.5 - index * 45) * Math.PI) / 180;
    const x = 150 + 88 * Math.cos(a), y = 150 - 88 * Math.sin(a);
    return `<line x1="150" y1="150" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="#fff" stroke-width="4" stroke-linecap="round"/><circle cx="150" cy="150" r="9" fill="#0a0a0c" stroke="#fff" stroke-width="4"/>`;
  })();
  return `<svg width="${width}" height="${Math.round(width * 0.57)}" viewBox="0 0 300 170" role="img" aria-hidden="true"><defs><filter id="glow" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="6"/></filter></defs><g fill="none" stroke-width="13" stroke-linecap="round">${arcs}</g>${needle}</svg>`;
}

/**
 * Landing-page gauge: no card, no text. The needle steps red → amber → blue → green and the
 * segment it points at lights up, on an 8s loop. CSS only; it holds on green if the user prefers reduced motion.
 */
export function animatedGauge() {
  // Needle is drawn pointing left (180°); clockwise rotation moves it to each segment's middle.
  const rot = [22.5, 67.5, 112.5, 157.5];
  const lit = ARCS.map((d, i) => `<path class="lit lit${i}" d="${d}" stroke="${ARC_COLOURS[i]}"/>`).join("");
  const glow = ARCS.map((d, i) => `<path class="lit lit${i}" d="${d}" stroke="${ARC_COLOURS[i]}" filter="url(#hg)"/>`).join("");
  const base = ARCS.map((d, i) => `<path d="${d}" stroke="${ARC_DIM[i]}"/>`).join("");
  const keys = `0%,19%{transform:rotate(${rot[0]}deg)}25%,44%{transform:rotate(${rot[1]}deg)}50%,69%{transform:rotate(${rot[2]}deg)}75%,94%{transform:rotate(${rot[3]}deg)}100%{transform:rotate(${rot[0]}deg)}`;
  const litKeys = [0, 1, 2, 3].map((i) => {
    const s = i * 25, e = s + 22;
    const on = `${s + 3}%,${e}%{opacity:1}`;
    return `@keyframes lit${i}{0%,100%{opacity:0}${i === 0 ? "" : `${s}%{opacity:0}`}${on}${e + 3}%{opacity:0}}.lit${i}{animation:lit${i} 8s infinite}`;
  }).join("");
  return `<style>
.hero-gauge{display:flex;justify-content:center;align-items:center}
.hero-gauge svg{width:100%;max-width:520px;height:auto;overflow:visible}
.hero-gauge .needle{transform-box:view-box;transform-origin:150px 150px;animation:needle 8s cubic-bezier(.65,0,.35,1) infinite}
.hero-gauge .lit{opacity:0}
@keyframes needle{${keys}}${litKeys}
@media (prefers-reduced-motion:reduce){.hero-gauge .needle{animation:none;transform:rotate(${rot[3]}deg)}.hero-gauge .lit{animation:none}.hero-gauge .lit3{opacity:1}}
</style><svg viewBox="0 0 300 170" role="img" aria-label="Rook's verdict gauge: High risk, Interesting but wait, Worth watching, Strong early signals">
<defs><filter id="hg" x="-100%" y="-100%" width="300%" height="300%" filterUnits="objectBoundingBox"><feGaussianBlur stdDeviation="7"/></filter></defs>
<g fill="none" stroke-width="13" stroke-linecap="round">${base}${glow}${lit}</g>
<g class="needle"><line x1="150" y1="150" x2="62" y2="150" stroke="#fff" stroke-width="4" stroke-linecap="round"/></g>
<circle cx="150" cy="150" r="9" fill="#0a0a0c" stroke="#fff" stroke-width="4"/></svg>`;
}

// ---------- landing ----------

export function landingPage(_o: { botUrl?: string } = {}) {
  const start = `<a class="btn primary" href="/overview">Start watching</a>`;
  const css = `
.hero{display:grid;grid-template-columns:1fr 500px;gap:64px;align-items:center;padding:48px 0 88px}
.hero h1{font-size:clamp(56px,7.4vw,104px);line-height:.98}
.lede{font-size:20px;color:var(--muted);max-width:540px;margin:26px 0 38px;line-height:1.55}
.cta{display:flex;gap:14px;flex-wrap:wrap}
.vcard{padding:28px 32px 30px}.vcard svg{display:block;margin:6px auto 0}
.vname{text-align:center;font-size:40px;color:var(--green);margin-top:-6px;text-shadow:0 0 30px rgba(74,222,128,.35)}
.scale{display:flex;justify-content:center;gap:14px;margin-top:16px;font:13px "JetBrains Mono",monospace;color:var(--dim);flex-wrap:wrap}
.rows{margin-top:22px;border-top:1px solid rgba(74,222,128,.18);padding-top:6px}
.row{display:flex;align-items:center;justify-content:space-between;padding:10px 0;font-size:15px;color:var(--muted)}
.row span:last-child{display:flex;align-items:center;gap:12px;color:var(--text);font:600 15px "JetBrains Mono",monospace}
.steps{display:grid;grid-template-columns:repeat(5,1fr);gap:16px;margin-top:18px}
.step{padding:24px}.step .n{font:600 14px "JetBrains Mono",monospace;color:var(--violet)}
.step h3{font:400 32px "Instrument Serif",Georgia,serif;margin:10px 0 6px}.step p{color:var(--muted);font-size:15px}
.invite{margin-top:48px;padding:48px 56px;display:flex;align-items:center;justify-content:space-between;gap:32px}
.invite h2{font-size:52px;line-height:1.05}
@media (max-width:1000px){.hero{grid-template-columns:1fr;gap:40px}.steps{grid-template-columns:1fr 1fr}.invite{flex-direction:column;align-items:flex-start;padding:32px}.invite h2{font-size:40px}}
@media (max-width:560px){.steps{grid-template-columns:1fr}.cta .btn{width:100%}.vcard{padding:22px}}`;
  const body = `<div class="wrap">
<section class="hero">
  <div>
    <div class="label" style="color:var(--violet);margin-bottom:22px">Research agent for Solana tokens</div>
    <h1 class="serif">No alert without<br><em>an inspection.</em></h1>
    <p class="lede">Rook watches every new Solana launch and long-tail tokens gaining traction, researches each one, cites every number to its CoinGecko or Solana source, and only then alerts you.</p>
    <div class="cta">${start}</div>
    <p class="mono" style="color:var(--dim);font-size:14px;margin-top:20px">Read-only · Rook never holds funds or trades for you</p>
  </div>
  <div class="hero-gauge">${animatedGauge()}</div>
</section>
<div class="label" id="how">How it works</div>
<div class="steps">
  <div class="card step"><div class="n">01</div><h3>Watch</h3><p>New, trending and rising Solana pools, every 2 minutes.</p></div>
  <div class="card step"><div class="n">02</div><h3>Triage</h3><p>Fixed rules drop thin, wash-traded and stale tokens before any AI runs.</p></div>
  <div class="card step"><div class="n">03</div><h3>Research</h3><p>Market, safety, holders, deployer, LP lock, buyer clusters.</p></div>
  <div class="card step"><div class="n">04</div><h3>Gate</h3><p>Nothing ships unless every figure matches its source.</p></div>
  <div class="card step tint t-violet"><div class="n">05</div><h3>Alert</h3><p>Telegram message, memo link, on-chain receipt.</p></div>
</div>
<div class="card lift tint t-violet invite">
  <div><h2 class="serif">Let Rook do the homework<br>before you buy.</h2>
  <p class="m" style="font-size:18px;margin-top:14px">Connect your wallet, and Rook only speaks up when the evidence holds.</p></div>
  <div class="cta">${start}</div>
</div>
<footer>Not financial advice. Rook reports evidence; you decide. · Data by CoinGecko</footer>
</div>`;
  return shell("Research agent for Solana tokens", body, { css, nav: `<a class="hide" href="#how">How it works</a><a class="btn ghost sm" href="/overview">Open app</a>` });
}

// ---------- memo ----------

type AnyObj = Record<string, any>;
const num = (v: unknown): number | null => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

function compactUsd(n: number | null): string {
  if (n === null) return "–";
  const a = Math.abs(n);
  if (a >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `$${(n / 1e6).toFixed(2)}M`;
  if (a >= 1e3) return `$${(n / 1e3).toFixed(1)}K`;
  if (a >= 1) return `$${n.toFixed(2)}`;
  return `$${n.toPrecision(3)}`;
}
const pct = (n: number | null, signed = false) => (n === null ? "–" : `${signed && n > 0 ? "+" : ""}${Math.round(n * 10) / 10}%`);

/** The facts the memo page shows, each with the evidence id it came from. */
export function memoFacts(items: Evidence[]) {
  const ledger = EvidenceLedger.from(items);
  const last = (tool: string) => ledger.all().filter((e) => e.tool === tool).at(-1);
  const tok = last("onchain_token"), info = last("onchain_token_info"), pools = last("onchain_token_pools");
  const trades = last("onchain_pool_trades"), dev = last("deployer_profile"), coin = last("coingecko_coin");
  const t = (tok?.data ?? {}) as AnyObj, i = (info?.data ?? {}) as AnyObj, c = (coin?.data ?? {}) as AnyObj;
  const p0 = (Array.isArray(pools?.data) ? (pools!.data as AnyObj[])[0] : undefined) ?? {};
  const poolSum = Array.isArray(pools?.data) ? (pools!.data as AnyObj[]).map((x) => num(x.reserve_usd) ?? 0).reduce((a, b) => a + b, 0) : null;
  const cl = ((trades?.data as AnyObj)?.clustering ?? null) as AnyObj | null;
  const d = (dev?.data ?? {}) as AnyObj;
  const f = <T>(value: T, ev?: Evidence) => ({ value, ev: ev?.id ?? null });
  return {
    name: f((t.name ?? i.name ?? c.name ?? null) as string | null, tok ?? info ?? coin),
    symbol: f((t.symbol ?? i.symbol ?? c.symbol ?? null) as string | null, tok ?? info ?? coin),
    price: f(num(t.price_usd ?? p0.base_token_price_usd ?? c.price_usd), tok ?? pools ?? coin),
    change24h: f(num(p0.price_change_pct_24h ?? c.price_change_pct_24h), pools ?? coin),
    marketCap: f(num(t.market_cap_usd ?? c.market_cap_usd ?? t.fdv_usd), tok ?? coin),
    volume24h: f(num(t.volume_usd?.h24 ?? c.total_volume_usd), tok ?? coin),
    liquidity: f(poolSum && poolSum > 0 ? poolSum : num(t.total_reserve_in_usd), pools ?? tok),
    lpLockedPct: f(num(p0.locked_liquidity_pct), pools),
    topBuyerPct: f(num(cl?.top1_buy_share_pct), trades),
    top5BuyerPct: f(num(cl?.top5_buy_share_pct), trades),
    bundledBlocks: f(num(cl?.blocks_with_3plus_buyers), trades),
    uniqueBuyers: f(num(cl?.unique_buyers), trades),
    deployerAgeDays: f(num(d.developer_wallet_age_days_at_least), dev),
    deployerHoldPct: f(num(d.developer_holding_pct), dev),
    graduated: f(d.launchpad?.completed === true, dev),
    checks: runChecks(ledger),
  };
}
export type MemoFacts = ReturnType<typeof memoFacts>;

/** What an alert card needs from a memo: verdict, one-line why, price, a price line, pool age and DEX, source count. */
export interface MemoSummary {
  verdict: Verdict | null;
  why: string;
  price: number | null;
  change24h: number | null;
  spark: number[];
  poolCreatedAt: string | null;
  dex: string | null;
  sources: number;
  /** Safety checks with plain labels, for the token page. */
  checks: { label: string; value: string; status: Check["status"] }[];
  /** Set when the memo failed Rook's own checks. */
  heldReason: string | null;
}

/** Shortens text at a word boundary. */
export function clip(text: string, max: number) {
  if (text.length <= max) return text;
  return text.slice(0, max).replace(/[\s,;:]+\S*$/, "") + "…";
}

export function memoSummary(report: string, items: Evidence[]): MemoSummary {
  const f = memoFacts(items);
  const ohlcv = items.filter((e) => e.tool === "onchain_pool_ohlcv").at(-1)?.data as AnyObj | undefined;
  const rows = (Array.isArray(ohlcv?.rows) ? (ohlcv!.rows as unknown[][]) : []).map((r) => Number(r[4])).filter(Number.isFinite);
  const pools = items.filter((e) => e.tool === "onchain_token_pools").at(-1)?.data;
  const p0 = (Array.isArray(pools) ? (pools as AnyObj[])[0] : undefined) ?? {};
  const whyLine = (report.match(/\*\*Verdict:?\*\*:?\s*(.+)/)?.[1] ?? "").replace(/^[^.]*\.\s*/, "");
  const firstSentence = whyLine.match(/^(.+?[.!?])(\s|$)/)?.[1] ?? whyLine;
  return {
    verdict: parseVerdict(report),
    why: clip(firstSentence.replace(/\s*\[E\d+\]/g, ""), 110),
    price: f.price.value,
    change24h: f.change24h.value,
    spark: rows.reverse().slice(-30), // rows come newest first
    poolCreatedAt: typeof p0.created_at === "string" ? p0.created_at : null,
    dex: typeof p0.dex === "string" ? p0.dex : null,
    sources: items.length,
    checks: f.checks.map((c) => ({ label: CHECK_LABEL[c.id] ?? c.label, value: checkValue(c), status: c.status })),
    heldReason: report.match(/\*\*Gate: not approved\.\*\*\s*(.*)/)?.[1] ?? null,
  };
}

const CHECK_LABEL: Record<string, string> = { mint: "Mint authority", freeze: "Freeze authority", transfer_fee: "Transfer fee", liquidity: "Liquidity ≥ $15K", holders: "Top 10 holders ≤ 25%" };

/** Short value for a check row: the figure, not the sentence. */
export function checkValue(c: Check): string {
  if (c.status === "unknown") return "unknown";
  if (c.id === "mint" || c.id === "freeze") return c.status === "pass" ? "Revoked" : "Live";
  if (c.id === "transfer_fee") return c.status === "fail" ? "Changeable" : c.status === "warn" ? (c.detail.match(/[\d.]+%/)?.[0] ?? "Fixed") : "None";
  return c.detail.match(/\$[\d,]+|[\d.]+%/)?.[0] ?? c.detail;
}

const TONE: Record<Check["status"], string> = { pass: "t-green", warn: "t-amber", fail: "t-red", unknown: "t-grey" };
const MARK: Record<Check["status"], string> = { pass: "✓", warn: "!", fail: "✕", unknown: "?" };

export interface MemoView {
  id: string;
  mint: string | null;
  report: string;
  evidence: Evidence[];
  anchored: boolean;
  botUrl?: string;
}

export function memoPage(v: MemoView) {
  const f = memoFacts(v.evidence);
  const verdict = parseVerdict(v.report);
  const held = v.report.match(/\*\*Gate: not approved\.\*\*\s*(.*)/);
  const approved = Boolean(v.report.match(/\*\*Gate: approved\*\*/));
  const idx = verdict ? VERDICT_ORDER.indexOf(verdict) : null;
  const tone = held || !verdict ? "t-grey" : VERDICT_TONE[verdict];
  const vColour = held || !verdict ? "var(--muted)" : `var(--c)`;
  const why = (v.report.match(/\*\*Verdict:?\*\*:?\s*(.+)/)?.[1] ?? "").replace(/^[^.]*\.\s*/, "");
  const name = f.symbol.value ?? (v.mint ? `${v.mint.slice(0, 4)}…${v.mint.slice(-4)}` : "Token");
  const cite = (ev: string | null) => (ev ? `<a class="cite" href="#${ev}">[${ev}]</a>` : "");
  const initials = esc((f.symbol.value ?? "?").slice(0, 2).toUpperCase());

  const stat = (label: string, x: { value: number | null; ev: string | null }, fmt: (n: number | null) => string, extra = "", t = "") =>
    `<div class="card st ${t}"><b>${fmt(x.value)}</b><span>${label} ${cite(x.ev)}</span>${extra}</div>`;
  const kv = (label: string, value: string, ev: string | null, status: Check["status"] | null) =>
    `<div class="kv"><span>${label}</span><span>${cite(ev)}${value}${status ? `<i class="check ${TONE[status]}">${MARK[status]}</i>` : ""}</span></div>`;

  const byId = (id: string) => f.checks.find((c) => c.id === id);
  const checkRow = (c: Check | undefined) => (c ? kv(CHECK_LABEL[c.id] ?? esc(c.label), esc(checkValue(c)), null, c.status) : "");
  const boxTone = (cs: (Check | undefined)[]) => (cs.some((c) => c?.status === "fail") ? "tint t-red" : cs.some((c) => c?.status === "warn") ? "tint t-amber" : "");

  const lp = f.lpLockedPct.value;
  const lpStatus: Check["status"] | null = lp === null ? null : lp >= 90 ? "pass" : lp >= 50 ? "warn" : "fail";
  const t5 = f.top5BuyerPct.value;
  const t5Status: Check["status"] | null = t5 === null ? null : t5 <= 50 ? "pass" : t5 <= 75 ? "warn" : "fail";
  const bb = f.bundledBlocks.value;
  const bbStatus: Check["status"] | null = bb === null ? null : bb === 0 ? "pass" : bb <= 2 ? "warn" : "fail";
  const deeperTone = [lpStatus, t5Status, bbStatus].includes("fail") ? "tint t-red" : [lpStatus, t5Status, bbStatus].includes("warn") ? "tint t-amber" : "";

  const css = `
.app{padding-bottom:24px}
.crumb{display:flex;justify-content:space-between;gap:16px;color:var(--dim);font-size:13px;margin:4px 0 16px;flex-wrap:wrap}
.banner{padding:18px 24px;margin-bottom:16px}
.head{display:grid;grid-template-columns:1.1fr 1fr;overflow:hidden}
.head .l{padding:28px 32px;border-right:1px solid color-mix(in srgb,var(--c) 22%,transparent)}.head .r{padding:28px 32px}
.tok{display:flex;align-items:center;gap:14px}
.av{width:48px;height:48px;border-radius:50%;display:grid;place-items:center;font-weight:700;color:var(--c);border:2px solid var(--c);background:color-mix(in srgb,var(--c) 10%,transparent);flex:none}
.price{font:600 40px "JetBrains Mono",monospace;letter-spacing:-.02em}
.vrow{display:flex;align-items:center;gap:20px;margin-top:16px}
.vname{font-size:40px;line-height:1;color:${vColour};text-shadow:0 0 30px color-mix(in srgb,var(--c) 35%,transparent)}
.acts{display:flex;gap:10px;margin-top:24px;flex-wrap:wrap}
.why p{color:#e4e4e7;font-size:16px;line-height:1.6}
.sec{margin:32px 0 12px}
.grid3{display:grid;grid-template-columns:repeat(3,1fr);gap:16px}
.box{padding:22px 24px}.box h4{font:400 26px "Instrument Serif",Georgia,serif;margin-bottom:8px}
.kv{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:9px 0;color:var(--muted);font-size:15px}
.kv span:last-child{display:flex;gap:10px;align-items:center;color:var(--text);font:600 14px "JetBrains Mono",monospace;text-align:right}
.stats{display:grid;grid-template-columns:repeat(5,1fr);gap:12px}
.st{padding:18px 20px}.st b{display:block;font:600 26px "JetBrains Mono",monospace;letter-spacing:-.02em}.st span{color:var(--muted);font-size:14px}
.full{padding:28px 36px;margin-top:16px}
.receipt{display:flex;justify-content:space-between;align-items:center;gap:16px;padding:18px 24px;margin-top:16px;flex-wrap:wrap}
@media (max-width:1000px){.head{grid-template-columns:1fr}.head .l{border-right:0;border-bottom:1px solid color-mix(in srgb,var(--c) 22%,transparent)}.grid3{grid-template-columns:1fr}.stats{grid-template-columns:1fr 1fr}}
@media (max-width:560px){.head .l,.head .r,.full{padding:22px}.price{font-size:30px}.vname{font-size:32px}.vrow svg{width:110px;height:auto}}`;

  const banner = held
    ? `<div class="card tint t-red banner" role="alert"><b>Held back: this memo failed Rook's own checks</b><p class="m" style="margin-top:4px">${esc(held[1])} It was not sent to anyone. Read it as a draft, not a finding.</p></div>`
    : "";
  const change = f.change24h.value;
  const body = `<div class="wrap app">
<div class="crumb"><span>Memo${v.id.match(/(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})/) ? ` · researched ${v.id.replace(/.*(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2}).*/, "$1 $2:$3")} UTC` : ""}</span>${v.mint ? `<span class="mono">${esc(v.mint)}</span>` : ""}</div>
${banner}
<div class="card lift tint ${tone} head">
  <div class="l">
    <div class="tok"><div class="av">${initials}</div><div><div style="font-weight:700;font-size:22px">${esc(name)}</div><div class="m" style="font-size:14px">${esc(f.name.value ?? "")}${f.graduated.value ? " · graduated from pump.fun" : ""}</div></div></div>
    <div style="display:flex;align-items:baseline;gap:14px;margin-top:20px;flex-wrap:wrap"><span class="price">${compactUsd(f.price.value)}</span>${change !== null ? `<span class="mono ${change >= 0 ? "up" : "dn"}" style="font-weight:600">${pct(change, true)} 24h</span>` : ""}${cite(f.price.ev)}</div>
    <div class="vrow">${gauge(held ? null : idx, 150)}<div><div class="label">${held ? "Draft verdict · held back" : "Verdict"}</div><div class="vname serif">${esc(verdict ?? "No verdict")}</div><div class="m" style="font-size:14px;margin-top:6px">${esc(summarizeChecks(f.checks))}</div></div></div>
    <div class="acts">${!held && verdict && verdict !== "High risk" && v.mint ? `<a class="btn primary sm" href="https://jup.ag/swap/SOL-${esc(v.mint)}" rel="noopener noreferrer">Swap on Jupiter ↗</a>` : ""}${v.botUrl ? `<a class="btn ghost sm" href="${esc(v.botUrl)}">Watch in Telegram</a>` : ""}${v.mint ? `<a class="btn ghost sm" href="https://dexscreener.com/solana/${esc(v.mint)}" rel="noopener noreferrer">DexScreener ↗</a>` : ""}</div>
  </div>
  <div class="r why"><div class="label" style="margin-bottom:10px">Why</div><p>${renderInline(why)}</p><p class="m" style="font-size:13px;margin-top:14px">Rook reports evidence, not advice. You decide.</p></div>
</div>

<div class="label sec">Safety checks</div>
<div class="grid3">
  <div class="card box ${boxTone([byId("mint"), byId("freeze"), byId("transfer_fee")])}"><h4>Who controls it?</h4>${checkRow(byId("mint"))}${checkRow(byId("freeze"))}${checkRow(byId("transfer_fee"))}</div>
  <div class="card box ${boxTone([byId("liquidity"), byId("holders")])}"><h4>Can you get out?</h4>${checkRow(byId("liquidity"))}${checkRow(byId("holders"))}</div>
  <div class="card box ${deeperTone}"><h4>Who's behind it?</h4>
    ${kv("LP locked or burned", lp === null ? "unknown" : pct(lp), f.lpLockedPct.ev, lpStatus)}
    ${kv("Top 5 buyers' share", t5 === null ? "unknown" : pct(t5), f.top5BuyerPct.ev, t5Status)}
    ${kv("Bundled blocks", bb === null ? "unknown" : String(bb), f.bundledBlocks.ev, bbStatus)}
    ${kv("Deployer wallet age", f.deployerAgeDays.value === null ? "unknown" : `${Math.round(f.deployerAgeDays.value)}d+`, f.deployerAgeDays.ev, null)}
  </div>
</div>

<div class="label sec">Market</div>
<div class="stats">
  ${stat("Market cap", f.marketCap, compactUsd)}
  ${stat(`<abbr title="Sum of the reserves of the pools CoinGecko returns, both sides of each pool. It may miss pools; unknown liquidity blocks a positive verdict.">Liquidity</abbr>`, f.liquidity, compactUsd)}
  ${stat("Volume 24h", f.volume24h, compactUsd, "", "tint t-violet")}
  ${stat("Buyers sampled", f.uniqueBuyers, (n) => (n === null ? "–" : String(n)))}
  ${stat("Deployer holds", f.deployerHoldPct, (n) => pct(n))}
</div>

<div class="card full md">${renderMarkdown(v.report.replace(/^[\s\S]*?(?=^# )/m, ""))}</div>

<div class="card receipt ${v.anchored && approved ? "tint t-violet" : ""}">
  <div><div class="label" style="color:${v.anchored ? "var(--violet)" : "var(--dim)"}">Receipt</div><div style="margin-top:4px">${v.anchored ? "This memo's fingerprint is recorded on Solana." : "Not recorded on Solana."}</div></div>
  ${v.anchored ? `<a class="btn ghost sm" href="/proof/${encodeURIComponent(v.id)}">Verify it ↗</a>` : ""}
</div>
<footer>Not financial advice. · Price and market data by CoinGecko · Balances and authorities from Solana</footer>
</div>`;
  return shell(`${name} memo`, body, { css });
}

/** Inline markdown for the one-line "why": bold, code and evidence ids only. */
function renderInline(s: string) {
  return esc(s)
    .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
    .replace(/\[(E\d+(?:,\s*E\d+)*)\]/g, (_, ids: string) => ids.split(/,\s*/).map((id) => `<a class="cite" href="#${id}">[${id}]</a>`).join(" "));
}
