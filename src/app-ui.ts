/**
 * The web app at /overview: onboarding (connect wallet → consent to scan → scanning animation) over a
 * blurred app, then the app: Portfolio (main screen), Alerts, Activity and Settings, from the Lift designs.
 */
import type { Overview } from "./overview.js";
import type { TokenMarket } from "./market.js";
import type { Holding } from "./wallet.js";
import type { AgentTrail } from "./store.js";
import { dropReason } from "./store.js";
import type { MemoSummary } from "./ui.js";
import { esc, shell } from "./ui.js";
import { calledLine } from "./verdict.js";

const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;

export type AppState = "connect" | "consent" | "ready";

const CSS = `
.wlist{display:flex;flex-direction:column;gap:8px;margin:16px 0 6px;max-height:52vh;overflow:auto}
.wrow{display:flex;align-items:center;gap:14px;width:100%;padding:12px 14px;border-radius:14px;border:1px solid rgba(255,255,255,.08);background:rgba(255,255,255,.03);color:inherit;font:500 16px Inter,sans-serif;cursor:pointer;text-align:left;transition:border-color .2s,background .2s,transform .15s}
.wrow:hover{border-color:#b9a6ff;background:rgba(185,166,255,.08);transform:translateY(-1px)}.wrow:active{transform:scale(.99)}
.wrow img,.wrow .wi{width:34px;height:34px;border-radius:10px;flex:none}.wrow .wi{display:grid;place-items:center;font-weight:700;color:#0b0b0e}
.wrow .wlogo{position:relative;width:34px;height:34px;flex:none}.wrow .wlogo img{position:absolute;inset:0;background:#fff;object-fit:contain}.wrow .wn{flex:1}.wrow em{font:500 12px "JetBrains Mono",monospace;font-style:normal;color:var(--muted)}.wrow em.det{color:#7ee2a8}
.wback{background:none;border:0;color:var(--muted);font-size:26px;cursor:pointer;padding:0 6px 0 0;float:left;line-height:1.1}.wfoot{font-size:13px;margin-top:10px}.wfoot a{color:#b9a6ff}
.wpill{position:relative}.wbtn{display:inline-flex;gap:8px;align-items:center;background:rgba(255,255,255,.04);border:1px solid var(--line,#2a2a33);color:inherit;border-radius:999px;padding:7px 14px;font-size:14px;cursor:pointer}.wbtn:hover{border-color:#b9a6ff}.wbtn span{font-size:10px;opacity:.6}
.wmenu{position:fixed;z-index:200;box-shadow:0 18px 50px rgba(0,0,0,.5);min-width:240px;padding:14px;display:flex;flex-direction:column;gap:8px;background:#121218}.wfull{font-size:12px;word-break:break-all;color:var(--muted);margin-bottom:4px}
.btn.danger{background:rgba(255,92,92,.12);color:#ff8a8a;border:1px solid rgba(255,92,92,.35)}.btn.danger:hover{background:rgba(255,92,92,.2)}
a.act{text-decoration:none;color:inherit;cursor:pointer}a.act{position:relative;padding-right:38px!important}a.act .chev{position:absolute;right:16px;top:50%;transform:translateY(-50%);color:var(--muted);font-size:20px}a.act:hover .chev{color:#b9a6ff}
.trail .tl{list-style:none;padding:0;margin:10px 0 0}.trail .tl li{padding:7px 0 7px 22px;position:relative;font-size:14px;border-top:1px solid rgba(255,255,255,.06)}.trail .tl li:before{content:"✕";position:absolute;left:0;color:#ff8a8a}.trail .tl.ok li:before{content:"✓";color:#7ee2a8}
.trail .st{font:500 12px "JetBrains Mono",monospace;letter-spacing:.08em;color:var(--muted);margin-top:16px}.fnote{font-size:13px;color:var(--muted);margin:-6px 0 18px}
.app{transition:filter .5s ease}
.blurred .app{filter:blur(10px) saturate(.8);pointer-events:none;user-select:none}
.veil{position:fixed;inset:0;z-index:20;display:grid;place-items:center;padding:20px;background:rgba(6,6,8,.45)}
.modal{width:100%;max-width:440px;padding:32px;text-align:left}
.modal h2{font:400 36px/1.05 "Instrument Serif",Georgia,serif;margin:10px 0 10px}
.modal p{color:var(--muted)}
.modal .btn{width:100%;margin-top:10px}
.modal ul{list-style:none;margin:18px 0 6px}.modal li{display:flex;gap:10px;color:#d4d4d8;font-size:15px;padding:5px 0}
.modal li::before{content:"✓";color:var(--green);font-weight:700}
.err{color:var(--red);font-size:14px;margin-top:10px}
/* thinking / scanning */
.think{display:flex;flex-direction:column;align-items:center;text-align:center;padding:12px 0 4px}
.orb{width:84px;height:84px;border-radius:50%;margin:6px 0 22px;position:relative;
background:conic-gradient(from 0deg,#b9a6ff,#7aa2ff,#4ade80,#f5b544,#b9a6ff);animation:spin 2.4s linear infinite;filter:blur(.3px)}
.orb::after{content:"";position:absolute;inset:7px;border-radius:50%;background:var(--card)}
.orb::before{content:"";position:absolute;inset:-14px;border-radius:50%;background:inherit;filter:blur(22px);opacity:.45}
@keyframes spin{to{transform:rotate(360deg)}}
.shimmer{font:500 18px Inter,sans-serif;background:linear-gradient(90deg,#71717a 0%,#f2f2f4 45%,#71717a 90%);background-size:220% 100%;
-webkit-background-clip:text;background-clip:text;color:transparent;animation:shim 1.6s linear infinite}
@keyframes shim{from{background-position:120% 0}to{background-position:-120% 0}}
.steps{margin-top:18px;width:100%;text-align:left}
.steps div{display:flex;gap:10px;align-items:center;font:14px "JetBrains Mono",monospace;color:var(--dim);padding:4px 0;transition:color .3s}
.steps div i{width:16px;height:16px;border-radius:50%;border:2px solid #3f3f46;flex:none}
.steps div.on{color:var(--text)}.steps div.on i{border-color:var(--violet);border-top-color:transparent;animation:spin .8s linear infinite}
.steps div.done{color:var(--muted)}.steps div.done i{border:0;background:var(--green);mask:none}
@media (prefers-reduced-motion:reduce){.orb,.shimmer,.steps div.on i{animation:none}}
/* app: Lift Portfolio / Settings */
.ov{padding-top:8px;padding-bottom:120px;max-width:760px;margin:0 auto}
.ov h1{font:400 56px/1 "Instrument Serif",Georgia,serif;margin:10px 0 6px}
.sub{color:var(--muted);font-size:16px;margin-bottom:22px}
.sec{font:500 13px "JetBrains Mono",monospace;letter-spacing:.12em;text-transform:uppercase;color:var(--muted);margin:30px 0 12px}
.total{padding:24px 26px}
.total .top{display:flex;justify-content:space-between;align-items:baseline;font:500 13px "JetBrains Mono",monospace;letter-spacing:.1em;color:var(--muted)}
.total .num{font:600 46px/1.1 "JetBrains Mono",monospace;letter-spacing:-.02em;margin:10px 0 14px}
.pnl{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:baseline;gap:10px;border-top:1px solid rgba(255,255,255,.07);padding-top:14px}
.pnl>span{white-space:nowrap}.pnl b{white-space:nowrap;font:600 22px "JetBrains Mono",monospace}
.up{color:var(--green)}.dn{color:var(--red)}
.note{font-size:12.5px;color:var(--dim);margin-top:8px}
.hold{color:inherit;text-decoration:none;transition:transform .15s,border-color .15s}.hold:hover{border-color:rgba(255,255,255,.18)}.hold:active{transform:scale(.99)}.hold{display:grid;grid-template-columns:44px 1fr auto;gap:4px 16px;padding:18px 20px;margin-bottom:12px;align-items:start}
.ic{width:44px;height:44px;border-radius:50%;display:grid;place-items:center;font:700 15px Inter,sans-serif;border:2px solid var(--c,#8b8b94);color:var(--c,#d4d4d8);background:#0c0c0f;grid-row:span 3}
.hold .sym{font:600 19px Inter,sans-serif}.hold .val{font:500 19px "JetBrains Mono",monospace;text-align:right}
.hold .amt{font:14px "JetBrains Mono",monospace;color:var(--muted)}.hold .gain{font:500 14px "JetBrains Mono",monospace;text-align:right}
.hold .foot{grid-column:2/4;display:flex;justify-content:space-between;align-items:center;gap:10px;margin-top:8px}
.vchip{white-space:nowrap;display:inline-flex;gap:10px;align-items:center;padding:6px 14px;border-radius:12px;font:600 14px Inter,sans-serif;color:var(--c);background:color-mix(in srgb,var(--c) 14%,transparent)}
.vchip i{font-style:normal;padding-right:10px;border-right:1px solid color-mix(in srgb,var(--c) 50%,transparent)}
.lnk{color:var(--violet);font:600 15px Inter,sans-serif;text-decoration:none;white-space:nowrap}.lnk.off{color:var(--dim);font-weight:500}
.paid{font-size:13px;color:var(--muted)}
.group{padding:0 22px}.group .it{display:flex;justify-content:space-between;align-items:center;gap:14px;padding:18px 0;border-bottom:1px solid rgba(255,255,255,.07);font-size:17px}
.group .it:last-child{border:0}.group .btn{white-space:nowrap}.group .it small{display:block;color:var(--muted);font-size:13.5px;margin-top:3px}
.group .val{font:15px "JetBrains Mono",monospace;color:var(--muted)}
.sw{appearance:none;width:52px;height:30px;border-radius:15px;background:#3f3f46;position:relative;cursor:pointer;flex:none;transition:background .2s}
.sw::after{content:"";position:absolute;top:3px;left:3px;width:24px;height:24px;border-radius:50%;background:#fff;transition:transform .2s}
.sw:checked{background:var(--violet)}.sw:checked::after{transform:translateX(22px)}.sw:disabled{opacity:.4;cursor:not-allowed}
.save{width:100%;margin-top:26px;padding:18px;border-radius:28px;font-size:18px}
.empty{padding:22px;color:var(--muted)}
.sk{height:14px;border-radius:7px;background:#232328;margin:12px 0}
.tabs{position:fixed;left:0;right:0;bottom:0;z-index:13;display:flex;justify-content:center;gap:6px;padding:10px 12px calc(10px + env(safe-area-inset-bottom));background:rgba(14,14,17,.92);backdrop-filter:blur(12px);border-top:1px solid rgba(255,255,255,.07)}
.tabs a{flex:1;max-width:150px;display:flex;flex-direction:column;align-items:center;gap:4px;padding:8px 0;border-radius:16px;color:var(--muted);text-decoration:none;font:500 13px Inter,sans-serif}
.tabs a svg{width:22px;height:22px}.tabs a.on{color:var(--text);font-weight:600}.tabs a.on svg{color:var(--violet)}.tabs a.on span.pill{background:color-mix(in srgb,var(--violet) 18%,transparent)}
.tabs span.pill{padding:4px 18px;border-radius:14px;display:grid}
[data-tab][hidden]{display:none}
.rbtn{background:none;border:0;padding:0;cursor:pointer}.rbtn:disabled{cursor:default}
.rprog{grid-column:2/4;margin-top:12px;padding:12px 14px;border-radius:14px;background:color-mix(in srgb,var(--violet) 9%,transparent);border:1px solid color-mix(in srgb,var(--violet) 28%,transparent)}
.rprog .shimmer{font-size:15px}.rprog ol{list-style:none;margin:8px 0 0;font:12.5px "JetBrains Mono",monospace;color:var(--muted)}
.rprog li::before{content:"✓ ";color:var(--green)}.rprog li:last-child::before{content:"● ";color:var(--violet)}.rprog .err{margin:0}
/* Portfolio: the header and total stay put; the holdings scroll under them. */
body>.wrap:first-of-type{position:sticky;top:0;z-index:12;background:rgba(10,10,12,.94);box-shadow:0 0 0 100vmax rgba(10,10,12,.94);clip-path:inset(0 -100vmax);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px)}
.pin{position:sticky;top:84px;z-index:11;background:var(--bg);box-shadow:0 0 0 100vmax var(--bg);clip-path:inset(-100px -100vmax 0 -100vmax);margin:0 -24px;padding:0 24px 2px}
.pin h1{margin-top:0}.pin .sec{margin:22px 0 10px}
@media (max-width:899px){body>.wrap:first-of-type nav.top{height:64px}.pin{top:64px}.pin h1{font-size:40px}.pin .sub{margin-bottom:14px}
.pin .total{padding:18px 20px}.pin .total .num{font-size:36px;margin:6px 0 10px}.pin .pnl{padding-top:10px}.pin .pnl b{font-size:19px}.pin .note{font-size:12px;margin-top:6px}}
.chips{display:flex;gap:8px;overflow-x:auto;margin:0 -24px 18px;padding:0 24px;scrollbar-width:none}.chips::-webkit-scrollbar{display:none}
.fchip{flex:none;padding:10px 20px;border-radius:22px;border:1px solid rgba(255,255,255,.12);background:#0c0c0f;color:#d4d4d8;font:500 16px Inter,sans-serif;cursor:pointer}
.fchip.on{background:#26262b;border-color:rgba(255,255,255,.22);color:var(--text)}
.alert{padding:20px 22px;margin-bottom:14px}.alert[hidden]{display:none}.alert[data-href]{cursor:pointer}
.ah>div{min-width:0}.ah{display:grid;grid-template-columns:44px minmax(0,1fr) auto;gap:14px;align-items:center}.ah .ic{grid-row:auto}
.alert .sym{font:600 19px Inter,sans-serif}.alert .amt{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font:13.5px "JetBrains Mono",monospace;color:var(--muted);margin-top:2px}
.alert .val{font:500 18px "JetBrains Mono",monospace;text-align:right}.alert .gain{font:500 14px "JetBrains Mono",monospace;text-align:right;margin-top:2px}
.mid{display:flex;justify-content:space-between;align-items:center;gap:14px;margin-top:16px}
.spark{flex:0 1 180px;min-width:60px;height:40px}
.why{margin:14px 0 0;font-size:16.5px;color:var(--text)}
.called{margin:12px 0 0;font:500 14px "JetBrains Mono",monospace;color:var(--muted)}
.af span{white-space:nowrap}.af{display:flex;justify-content:space-between;align-items:center;gap:10px;border-top:1px solid rgba(255,255,255,.07);margin-top:14px;padding-top:12px;font:12.5px "JetBrains Mono",monospace;color:var(--muted)}
.funnel{padding:22px 24px;margin-bottom:18px}.funnel .top{font:500 13px "JetBrains Mono",monospace;letter-spacing:.1em;color:var(--muted);margin-bottom:14px}
.fb{position:relative;height:24px;margin:8px 0;display:flex;align-items:center;justify-content:flex-end}
.fb i{position:absolute;left:0;top:6px;height:12px;border-radius:6px;background:var(--violet)}.fb span{position:relative;font:14px "JetBrains Mono",monospace;color:#d4d4d8;background:transparent}
.act{display:grid;grid-template-columns:36px 1fr auto;gap:14px;align-items:center;padding:14px 18px;margin-bottom:10px}
.ic.sm{width:36px;height:36px;font-size:13px;grid-row:auto}
.act .sym{font:600 17px Inter,sans-serif}.act .sym a{color:inherit;text-decoration:none}.act .sd{font-size:14.5px;color:var(--muted);margin-top:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.an{min-width:0}.ar{text-align:right}.ar b{display:block;font:600 15px Inter,sans-serif}.ar span{font:13px "JetBrains Mono",monospace;color:var(--muted)}
.amb{color:var(--amber)}.vio{color:var(--violet)}.blu{color:var(--blue)}.m{color:var(--muted)}
.tabs a{position:relative}.badge{position:absolute;top:2px;margin-left:22px;min-width:18px;height:18px;padding:0 5px;border-radius:9px;background:var(--red);color:#fff;font:700 11px/18px Inter,sans-serif;text-align:center}
@media (min-width:900px){.tabs{top:14px;bottom:auto;left:50%;right:auto;transform:translateX(-50%);border:1px solid rgba(255,255,255,.08);border-radius:22px;padding:6px;background:rgba(22,22,25,.9)}
.tabs a{flex-direction:row;padding:8px 16px;max-width:none;gap:8px}.tabs a svg{width:18px;height:18px}.tabs span.pill{padding:0;background:none!important}.tabs a.on{background:color-mix(in srgb,var(--violet) 16%,transparent)}
.ov{padding-bottom:60px;padding-top:56px;max-width:1040px}.alerts,.acts{display:grid;grid-template-columns:1fr 1fr;gap:0 14px;align-items:start}.alerts>.empty,.acts>.empty{grid-column:1/-1}.badge{top:-4px;margin-left:12px}.hold-grid{display:grid;grid-template-columns:1fr 1fr;gap:0 14px;align-items:start}}`;

const ICONS: Record<string, string> = {
  alerts: `<path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 21h4"/>`,
  activity: `<path d="M3 12h4l3-8 4 16 3-8h4"/>`,
  portfolio: `<rect x="3" y="6" width="18" height="14" rx="3"/><path d="M8 6V4h8v2M3 12h18"/>`,
  settings: `<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"/>`,
};
const TABS = ["alerts", "activity", "portfolio", "settings"] as const;
const tabBar = (on: string) =>
  `<nav class="tabs" aria-label="App">${TABS.map((t) => `<a href="/overview#${t}" data-go="${t}"${t === on ? ' class="on" aria-current="page"' : ""}><span class="pill"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[t]}</svg></span>${t[0].toUpperCase() + t.slice(1)}</a>`).join("")}</nav>`;

/** Skeleton shown behind onboarding: the shape of the Portfolio screen, no data. */
const SKELETON = `<div class="wrap ov"><h1>Portfolio</h1><p class="sub">Connect a wallet to begin</p>
<div class="card lift total"><div class="top"><span>TOTAL VALUE</span></div><div class="num">$ ——</div><div class="sk" style="width:55%"></div></div>
<div class="sec">Holdings</div>${[70, 55, 80].map((w) => `<div class="card hold"><div class="ic"></div><div><div class="sk" style="width:${w}%"></div></div><div></div></div>`).join("")}</div>${tabBar("portfolio")}`;

const TONE: Record<string, string> = { "High risk": "t-red", "Interesting but wait": "t-amber", "Worth watching": "t-blue", "Strong early signals": "t-green" };
const RANK: Record<string, number> = { "High risk": 1, "Interesting but wait": 2, "Worth watching": 3, "Strong early signals": 4 };
const ICON_TONE = ["t-red", "t-blue", "t-amber", "t-violet", "t-green"];
const compact = (n: number) => (n >= 1e9 ? `${+(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${+(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${+(n / 1e3).toFixed(1)}K` : `${+n.toFixed(n >= 1 ? 2 : 4)}`);
const money = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const signed = (n: number) => `${n >= 0 ? "+" : "−"}${money(Math.abs(n))}`;
const pct = (n: number | null) => (n === null ? "" : ` (${n >= 0 ? "+" : "−"}${Math.abs(n)}%)`);
const ago = (iso: string) => {
  const m = Math.max(1, Math.round((Date.now() - Date.parse(iso)) / 60000));
  return m < 60 ? `${m}m ago` : m < 1440 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`;
};

function portfolioTab(o: Overview) {
  const a = o.wallet.analytics;
  const scan = o.settings.walletScan;
  const head = `<h1>Portfolio</h1><p class="sub">Read-only · ${o.wallet.address ? "wallet linked" : "no wallet"}</p>`;
  if (!o.wallet.address) return head + `<div class="card empty">No wallet linked.</div>`;
  if (scan === "skipped" || scan === "pending")
    return head + `<div class="card lift total"><p class="m">You skipped the holdings scan, so Rook hasn't read this wallet. Turn it on to see what you hold and how it's doing.</p><button class="btn primary" style="margin-top:16px" data-open-consent type="button">Scan my wallet</button></div>`;
  if (o.wallet.error) return head + `<div class="card tint t-red empty">${esc(o.wallet.error)}</div>`;
  if (!a) return head + `<div class="card empty">No holdings data yet.</div>`;
  const memoFor = new Map<string, string>(Object.entries(o.holdingMemos ?? {}).map(([k, v]) => [k, v.memoId]));
  const p = a.pnl;
  const ch = a.change24hPct;
  const total = `<div class="card lift total"><div class="top"><span>TOTAL VALUE</span>${ch !== null ? `<span class="${ch >= 0 ? "up" : "dn"}">${ch >= 0 ? "+" : "−"}${Math.abs(ch)}% 24h</span>` : ""}</div>
<div class="num">${money(a.totalUsd)}</div>
<div class="pnl"><span class="m">Unrealized profit</span>${p && p.pnlUsd !== null ? `<b class="${p.pnlUsd >= 0 ? "up" : "dn"}">${signed(p.pnlUsd)}<span style="font-size:15px">${pct(p.pnlPct)}</span></b>` : `<span class="m mono">–</span>`}</div>
<p class="note">${p && p.pnlUsd !== null ? `Since you bought, on ${p.coveredPct}% of your holdings · paid ${money(p.costUsd ?? 0)} · an estimate from on-chain history` : "Rook couldn't trace what you paid yet. Profit shows once your buys are found on-chain."}</p></div>`;
  const rows = a.holdings.filter((h) => (h.valueUsd ?? 0) >= 0.01).slice(0, 12).map((h, i) => {
    const sym = h.symbol ?? h.mint.slice(0, 4);
    const tone = h.verdict ? TONE[h.verdict] : "";
    const c = h.cost;
    const gain = c?.status === "complete" && c.pnlUsd !== null ? `<div class="gain ${c.pnlUsd >= 0 ? "up" : "dn"}">${signed(c.pnlUsd)}${pct(c.pnlPct)}</div>` : `<div class="gain m">${h.mint.startsWith("So1111") ? "" : c?.status === "partial" ? "history incomplete" : "cost unknown"}</div>`;
    const paid = c?.status === "complete" && c.costUsd !== null ? `<span class="paid">Paid ${money(c.costUsd)}</span>` : "<span></span>";
    const memo = memoFor.get(h.mint);
    const isSol = h.mint.startsWith("So1111");
    const link = memo ? `<span class="lnk">Memo ›</span>` : isSol ? `<span class="lnk off">›</span>` : o.canResearch ? `<span class="lnk">Research this ›</span>` : `<span class="lnk off">Not researched yet</span>`;
    const held = o.holdingMemos?.[h.mint];
    const heldChip = !h.verdict && held && !held.approved ? `<span class="vchip t-grey"><i>–</i>Held back</span>` : "";
    const chip = h.verdict ? `<span class="vchip ${tone}"><i>${RANK[h.verdict]}</i>${esc(h.verdict)}</span>` : heldChip || paid;
    return `<a class="card hold ${tone ? `tint ${tone}` : ""}" href="/token/${encodeURIComponent(h.mint)}" aria-label="${esc(sym)}: open"><div class="ic ${ICON_TONE[i % ICON_TONE.length]}">${esc(sym.replace(/^\$/, "").slice(0, 2).toUpperCase())}</div>
<div><div class="sym">${esc(sym)}</div><div class="amt">${compact(h.amount)}</div></div><div><div class="val">${h.valueUsd === null ? "–" : money(h.valueUsd)}</div>${gain}</div>
<div class="foot">${chip}${h.verdict || heldChip ? paid : ""}${link}</div></a>`;
  });
  return `<div class="pin">${head}${total}<div class="sec">Holdings</div></div><div class="hold-grid">${rows.join("") || `<div class="card empty">Nothing priced in this wallet.</div>`}</div>
<p class="note">${a.tokenCount} tokens · ${a.unpricedCount} without a price · balances from Solana, prices by CoinGecko</p>`;
}

const hhmm = (iso: string) => `<time data-t="${esc(iso)}">${esc(iso.slice(11, 16))}</time>`;
const age = (iso: string | null) => {
  if (!iso) return null;
  const m = Math.max(1, Math.round((Date.now() - Date.parse(iso)) / 60000));
  return m < 60 ? `${m}m old` : m < 2880 ? `${Math.round(m / 60)}h old` : `${Math.round(m / 1440)}d old`;
};
const DEX: Record<string, string> = { raydium: "Raydium", "raydium-clmm": "Raydium", orca: "Orca", meteora: "Meteora", "meteora-damm-v2": "Meteora", pumpswap: "PumpSwap", "pump-fun": "Pump" };
const price = (n: number | null) => (n === null ? "–" : n >= 1 ? money(n) : `$${n.toPrecision(3).replace(/0+$/, "")}`);
const SHORT: Record<string, string> = { "Strong early signals": "strong", "Worth watching": "watch", "Interesting but wait": "wait", "High risk": "risk" };

function spark(values: number[], up: boolean) {
  if (values.length < 2) return "";
  const w = 120, h = 40, lo = Math.min(...values), hi = Math.max(...values), span = hi - lo || 1;
  const pts = values.map((v, i) => [(i / (values.length - 1)) * w, h - 3 - ((v - lo) / span) * (h - 6)]);
  const line = pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const c = up ? "var(--green)" : "var(--red)";
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true"><polygon points="0,${h} ${line} ${w},${h}" fill="${c}" opacity=".18"/><polyline points="${line}" fill="none" stroke="${c}" stroke-width="2" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg>`;
}

function alertsTab(o: Overview) {
  const cards = o.feed.map((x, i) => {
    const sym = x.symbol ?? x.mint.slice(0, 4);
    const ic = `<div class="ic ${ICON_TONE[i % ICON_TONE.length]}">${esc(sym.replace(/^\$/, "").slice(0, 2).toUpperCase())}</div>`;
    if (x.kind === "drain")
      return `<article class="card alert tint t-red" data-v="risk" data-at="${esc(x.at)}"><div class="ah">${ic}<div><div class="sym">${esc(sym)}</div><div class="amt">Watched token</div></div><div></div></div>
<p class="why">Liquidity dropped sharply. Check before you trade.</p><div class="af"><span>Alert ${hhmm(x.at)}</span></div></article>`;
    const m = x.memo;
    // The run's own verdict first: an alert sent before its AI memo was written has no memo summary to read it from.
    const v = [x.verdict, m?.verdict].find((s): s is string => !!s && s in SHORT) ?? null;
    const tone = v ? TONE[v] : "t-grey";
    const ch = m?.change24h ?? null;
    // Sent on Rook's safety checks while AI research was paused: no memo yet, so say so instead of leaving the card empty.
    const pending = !m && !x.memoId;
    const meta = pending ? "Sent on safety checks · AI memo pending" : [age(m?.poolCreatedAt ?? null), m?.dex ? (DEX[m.dex] ?? m.dex) : null].filter(Boolean).join(" · ");
    const why = m?.why ?? (pending ? "Passed triage and every safety check (authorities, liquidity, holders). Tap for live price, chart and the checks." : null);
    const href = `/token/${encodeURIComponent(x.mint)}?from=alerts`;
    return `<article class="card alert tint ${tone}" data-v="${v ? SHORT[v] : ""}" data-at="${esc(x.at)}" data-href="${esc(href)}" role="link" tabindex="0" aria-label="${esc(sym)}: open">
<div class="ah">${ic}<div><div class="sym">${esc(sym)}</div><div class="amt">${esc(meta)}</div></div>
<div>${m ? `<div class="val">${price(m.price ?? null)}</div>` : ""}${ch !== null ? `<div class="gain ${ch >= 0 ? "up" : "dn"}">${ch >= 0 ? "+" : "−"}${Math.abs(ch).toFixed(1)}%</div>` : ""}</div></div>
<div class="mid">${v ? `<span class="vchip ${tone}"><i>${RANK[v]}</i>${esc(v)}</span>` : "<span></span>"}${spark(m?.spark ?? [], (ch ?? 0) >= 0)}</div>
${why ? `<p class="why">${esc(why)}</p>` : ""}
<p class="called">${esc(x.calledAt ? calledLine(x.calledAt) : "Market cap when called: not recorded")}</p>
<div class="af"><span>${hhmm(x.at)}${m ? ` · ${m.sources} sources` : ""}</span>${x.memoId ? `<a class="lnk" href="/memo/${encodeURIComponent(x.memoId)}">Open memo ›</a>` : `<a class="lnk" href="${esc(href)}">Token details ›</a>`}</div></article>`;
  });
  // Each chip shows how many alerts it holds, so an empty verdict reads as "none yet", not as broken.
  const count = (k: string) => (k === "all" ? o.feed.length : (k === "risk" ? o.feed.filter((x) => x.kind === "drain").length : 0) + o.feed.filter((x) => x.kind === "memo" && [x.verdict, x.memo?.verdict].find((s) => !!s && s in SHORT) && SHORT[[x.verdict, x.memo?.verdict].find((s): s is string => !!s && s in SHORT)!] === k).length);
  const chips = [["all", "All"], ["strong", "Strong"], ["watch", "Watch"], ["wait", "Wait"], ["risk", "High risk"]]
    .map(([k, l], i) => `<button type="button" class="fchip${i ? "" : " on"}" data-filter="${k}" aria-pressed="${i ? "false" : "true"}">${l} ${count(k)}</button>`).join("");
  return `<h1>Alerts</h1><p class="sub"><span id="newcount">${o.feed.length} in the last 7 days</span> · only tokens that passed Rook's checks</p>
<div class="chips" role="group" aria-label="Filter by verdict">${chips}</div>
<div class="alerts">${cards.join("") || `<div class="card empty">No alerts yet. Rook only alerts after a memo passes its checks, for the verdicts you choose in Settings.</div>`}
<div class="card empty" id="nofilter" hidden>No alerts with this verdict.</div></div>`;
}

const STATE: Record<string, [string, string]> = {
  alerted: ["Approved", "up"], held: ["Held back", "amb"], researching: ["Researching", "vio"], failed: ["Failed", "dn"], dropped: ["Dropped", "m"],
  // AI research paused (no Claude credit, rate limit): the token cleared triage but hasn't been researched or
  // gated, so it isn't "passed"; only Approved means it cleared watch, triage, research and the gate.
  waiting: ["Awaiting AI", "vio"], paused: ["Not researched", "m"],
};
const VCOL: Record<string, string> = { "Strong early signals": "up", "Worth watching": "blu", "Interesting but wait": "amb", "High risk": "dn" };

function activityTab(o: Overview) {
  const h = o.scout.last24h;
  const seen = h.tokensSeen, researched = h.researchedAll, alerted = h.approved;
  const bar = (n: number, label: string, op: number) =>
    `<div class="fb"><i style="width:${seen ? Math.max(4, (n / seen) * 100) : 4}%;opacity:${op}"></i><span>${n.toLocaleString("en-US")} ${label}</span></div>`;
  const rows = o.activity.map((r, i) => {
    const sym = r.symbol ?? r.mint.slice(0, 4);
    const [label, cls] = STATE[r.state];
    const sub = r.state === "alerted" && r.verdict ? `<span class="${VCOL[r.verdict] ?? ""}">${esc(r.verdict)}</span>` : esc(r.detail);
    return `<a class="card act" href="/token/${encodeURIComponent(r.mint)}?from=activity"><div class="ic sm ${ICON_TONE[i % ICON_TONE.length]}">${esc(sym.replace(/^\$/, "").slice(0, 2).toUpperCase())}</div>
<div class="an"><div class="sym">${esc(sym)}</div><div class="sd">${sub}</div></div><div class="ar"><b class="${cls}">${label}</b><span>${hhmm(r.at)}</span></div><span class="chev" aria-hidden="true">›</span></a>`;
  });
  return `<h1>Agent activity</h1><p class="sub">What Rook looked at in the last 24 hours</p>
<div class="card lift funnel"><div class="top"><span>FUNNEL · LAST 24 HOURS</span></div>${bar(seen, "Seen", 0.35)}${bar(researched, "Researched", 0.65)}${bar(alerted, "Approved", 1)}</div>
${o.scout.lastHour.aiPaused ? `<p class="fnote amb">AI research was paused in the last hour, so memos are on hold. Rook keeps watching, triaging and running the safety checks; tokens that clear them are still alerted as Worth watching, without an AI memo.</p>` : ""}
<p class="fnote">Approved means the memo passed Rook's checks. It reaches your Telegram only if its verdict is switched on in Settings. Tap any token to see what Rook found.</p>
<div class="acts">${rows.join("") || `<div class="card empty">Nothing yet. Rook checks for new tokens every few minutes.</div>`}</div>`;
}

function settingsTab(o: Overview) {
  const st = o.settings;
  const scanOn = !(st.walletScan === "skipped" || st.walletScan === "pending");
  const sw = (name: string, on: boolean, disabled = false) => `<input class="sw" type="checkbox" role="switch" name="${esc(name)}"${on ? " checked" : ""}${disabled ? " disabled" : ""}>`;
  return `<h1>Settings</h1><form id="settingsForm">
<div class="sec">Alerts to</div><div class="card group">
<div class="it"><span>Telegram<small>${o.telegram.connected ? "Connected. Alerts arrive in your chat." : "Connect to get Rook's alerts as messages."}</small></span>${o.telegram.connected ? `<span class="val up">Connected ✓</span>` : `<button class="btn primary sm" id="tg" type="button">Connect ›</button>`}</div></div>
<p class="err" id="tgerr" hidden></p>
<div class="sec">Verdicts that alert</div><div class="card group">
${["Strong early signals", "Worth watching", "Interesting but wait", "High risk"].map((v) => `<label class="it"><span>${v}</span>${sw(`v:${v}`, st.verdicts.includes(v))}</label>`).join("")}</div>
<div class="sec">Your wallet</div><div class="card group">
<label class="it"><span>Holdings scan<small>Rook reads your public balances and traces what you paid</small></span>${sw("scan", scanOn)}</label>
<label class="it"><span>Watch my holdings<small>${o.telegram.connected ? "Alert me if a token I hold drains liquidity or turns High risk" : "Needs Telegram connected"}</small></span>${sw("watchHoldings", st.watchHoldings && o.telegram.connected, !o.telegram.connected || !scanOn)}</label>
<label class="it"><span>High risk on tokens I hold<small>Always on unless you turn it off</small></span>${sw("highRiskOnHeld", st.highRiskOnHeld)}</label></div>
<p class="err" id="serr" hidden></p>
<button class="btn primary save" type="submit" id="save">Save changes</button>
<button class="btn ghost" id="signout" type="button" style="width:100%;margin-top:12px">Sign out</button></form>`;
}

function overviewBody(o: Overview) {
  const tab = (name: string, html: string) => `<section data-tab="${name}"${name === "portfolio" ? "" : " hidden"}>${html}</section>`;
  return `<div class="wrap ov">${tab("portfolio", portfolioTab(o))}${tab("alerts", alertsTab(o))}${tab("activity", activityTab(o))}${tab("settings", settingsTab(o))}</div>${tabBar("portfolio")}`;
}

const CONNECT = `<div class="card lift modal" role="dialog" aria-modal="true" aria-labelledby="mt">
<section data-step="connect"><div class="label" style="color:var(--violet)">Step 1 of 2</div><h2 id="mt">Connect your Solana wallet</h2>
<p>Sign one message to prove the wallet is yours.</p>
<ul><li>No transaction, no fees</li><li>Read-only: Rook never moves funds</li><li>Rook never asks for your recovery phrase</li></ul>
<button class="btn primary" id="cwallet" type="button" style="margin-top:14px">Connect wallet</button><p class="err" id="cerr" hidden></p></section>
<section data-step="pick" hidden><button type="button" class="wback" data-back="connect" aria-label="Back">‹</button><h2>Connect a wallet</h2><p class="m">Pick the Solana wallet you use. Rook only asks it to sign one message.</p>
<div class="wlist" id="wallets"></div><p class="m wfoot">New to Solana wallets? <a href="https://phantom.com/download" target="_blank" rel="noopener">Get Phantom</a> or <a href="https://solflare.com/download" target="_blank" rel="noopener">Solflare</a>.</p></section>
<section data-step="busy" hidden><div class="think"><div class="orb"></div><div class="shimmer" id="busytext">Check your wallet and approve the message…</div></div></section>
${""}`;

const CONSENT = `<section data-step="consent" hidden><div class="label" style="color:var(--violet)">Step 2 of 2</div><h2>Let Rook scan your wallet?</h2>
<p>Rook will read your wallet's public balances to see what you hold, price them, and check each token against its research. It never moves funds.</p>
<button class="btn primary" id="allow" type="button">Continue</button><button class="btn ghost" id="skip" type="button">Skip for now</button></section>
<section data-step="scan" hidden><div class="think"><div class="orb"></div><div class="shimmer" id="scantext">Scanning your wallet…</div>
<div class="steps"><div data-s="0"><i></i>Reading balances from Solana</div><div data-s="1"><i></i>Pricing tokens with CoinGecko</div><div data-s="2"><i></i>Matching Rook's verdicts</div><div data-s="3"><i></i>Tracing what you paid</div><div data-s="4"><i></i>Working out your profit</div></div></div></section>`;

const JS = `
const $=(id)=>document.getElementById(id);
const step=(s)=>{for(const el of document.querySelectorAll('[data-step]'))el.hidden=el.dataset.step!==s;};
async function post(u,b){const r=await fetch(u,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b||{})});const j=await r.json().catch(()=>({}));if(!r.ok)throw Object.assign(new Error(j.error||'Something went wrong'),{kind:j.kind});return j;}
const b64=(u8)=>btoa(String.fromCharCode(...u8));
// Wallets: the well-known Solana wallets, plus any wallet that registers through the Wallet Standard.
const KNOWN=[
  {n:'Phantom',d:'phantom.com',get:()=>window.phantom&&window.phantom.solana,url:'https://phantom.com/download',deep:(u)=>'https://phantom.app/ul/browse/'+encodeURIComponent(u)+'?ref='+encodeURIComponent(location.origin),c:'#ab9ff2'},
  {n:'Solflare',d:'solflare.com',get:()=>window.solflare,url:'https://solflare.com/download',deep:(u)=>'https://solflare.com/ul/v1/browse/'+encodeURIComponent(u)+'?ref='+encodeURIComponent(location.origin),c:'#fc7227'},
  {n:'Backpack',d:'backpack.app',get:()=>window.backpack,url:'https://backpack.app/download',c:'#e33e3f'},
  {n:'Coinbase Wallet',d:'coinbase.com',get:()=>window.coinbaseSolana,url:'https://www.coinbase.com/wallet/downloads',deep:(u)=>'https://go.cb-w.com/dapp?cb_url='+encodeURIComponent(u),c:'#0052ff'},
  {n:'Trust Wallet',d:'trustwallet.com',get:()=>window.trustwallet&&window.trustwallet.solana,url:'https://trustwallet.com/download',deep:(u)=>'https://link.trustwallet.com/open_url?coin_id=501&url='+encodeURIComponent(u),c:'#3375bb'},
  {n:'OKX Wallet',d:'okx.com',get:()=>window.okxwallet&&window.okxwallet.solana,url:'https://www.okx.com/web3',c:'#cccccc'},
  {n:'Glow',d:'glow.app',get:()=>window.glowSolana,url:'https://glow.app',c:'#b26cf5'},
];
const std=[];
function fromStandard(w){const f=w.features||{};if(!f['standard:connect']||!f['solana:signMessage'])return null;let acct=null;
  return{connect:async()=>{const r=await f['standard:connect'].connect();acct=(r.accounts||w.accounts)[0];return{publicKey:{toString:()=>acct.address}};},
    signMessage:async(m)=>{const [o]=await f['solana:signMessage'].signMessage({account:acct,message:m});return{signature:o.signature};}};}
try{window.addEventListener('wallet-standard:register-wallet',(e)=>{try{e.detail({register:(...ws)=>{std.push(...ws);renderWallets();}});}catch{}});
  window.dispatchEvent(new CustomEvent('wallet-standard:app-ready',{detail:{register:(...ws)=>{std.push(...ws);renderWallets();}}}));}catch{}
const mobile=/Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
const providers=()=>{const out=[],seen=new Set();
  for(const w of std){if(!(w.chains||[]).some((c)=>c.startsWith('solana:')))continue;const p=fromStandard(w);if(!p)continue;const k=w.name.toLowerCase().replace(/ wallet$/,'');if(seen.has(k))continue;seen.add(k);out.push({n:w.name,icon:w.icon,p});}
  for(const k of KNOWN){const key=k.n.toLowerCase().replace(/ wallet$/,'');const p=k.get();if(seen.has(key)){continue;}seen.add(key);out.push({n:k.n,p,k});}
  return out;};
function renderWallets(){const box=$('wallets');if(!box)return;const list=providers();
  list.sort((a,b)=>(b.p?1:0)-(a.p?1:0));box.innerHTML='';
  for(const w of list){const b=document.createElement('button');b.type='button';b.className='wrow';
    const letter='<span class="wi" style="background:'+((w.k&&w.k.c)||'#b9a6ff')+'">'+w.n[0]+'</span>';
    const src=w.icon||(w.k&&w.k.d?'https://www.google.com/s2/favicons?sz=128&domain='+w.k.d:'');
    const ic=src?'<span class="wlogo">'+letter+'<img src="'+src.replace(/"/g,'')+'" alt="" referrerpolicy="no-referrer" onerror="this.remove()"></span>':letter;
    const tag=w.p?'<em class="det">Detected</em>':(mobile&&w.k&&w.k.deep)?'<em>Open app ›</em>':'<em>Install ›</em>';
    b.innerHTML=ic+'<span class="wn">'+w.n.replace(/[<>&]/g,'')+'</span>'+tag;
    b.onclick=()=>{if(w.p)return signIn(w.p);if(mobile&&w.k&&w.k.deep)return location.href=w.k.deep(location.href);window.open(w.k.url,'_blank','noopener');};
    box.appendChild(b);}}
async function signIn(p){
  $('cerr').hidden=true;step('busy');
  try{
    const res=await p.connect();const address=(res&&res.publicKey?res.publicKey:p.publicKey).toString();
    const {message,nonce}=await post('/api/web/sign-in',{address});
    const signed=await p.signMessage(new TextEncoder().encode(message),'utf8');
    const done=await post('/api/verify',{nonce,signature:b64(new Uint8Array(signed.signature||signed))});
    if(done.scan==='allowed'||done.scan===undefined)return location.reload();
    step('consent');
  }catch(e){step('connect');$('cerr').hidden=false;$('cerr').textContent=(e&&(e.code===4001||/reject|declin|cancel/i.test(e.message||'')))?'You declined the signature. Nothing was signed.':((e&&e.message)||'Something went wrong.');}
}
document.addEventListener('click',(e)=>{const t=e.target;if(t.id==='cwallet'){renderWallets();step('pick');}const bk=t.closest&&t.closest('[data-back]');if(bk)step(bk.dataset.back);});
async function scan(){
  step('scan');
  const rows=[...document.querySelectorAll('.steps [data-s]')];let i=0;
  const tick=()=>{rows.forEach((r,k)=>{r.className=k<i?'done':k===i?'on':'';});};tick();
  const timer=setInterval(()=>{if(i<rows.length-1){i++;tick();}},1400);
  // Let each step be seen even when the wallet is small and the scan is quick.
  const minShow=new Promise((r)=>setTimeout(r,rows.length*1400));
  try{await post('/api/scan',{allow:true});const r=await fetch('/api/overview',{cache:'no-store'});await r.json();}catch(e){}
  await minShow;
  clearInterval(timer);i=rows.length;tick();$('scantext').textContent='Done';setTimeout(()=>location.reload(),500);
}
document.addEventListener('click',(e)=>{
  const t=e.target;
  if(t.id==='allow')scan();
  if(t.id==='skip')post('/api/scan',{allow:false}).finally(()=>location.reload());
  if(t.id==='tg'){const w=window.open('','_blank');post('/api/telegram/connect').then((j)=>{if(j.connected)return location.reload();if(w)w.location=j.url;else location.href=j.url;t.textContent='Waiting for Telegram…';t.disabled=true;
    const poll=setInterval(async()=>{const o=await fetch('/api/overview',{cache:'no-store'}).then((r)=>r.json()).catch(()=>null);if(o&&o.telegram&&o.telegram.connected){clearInterval(poll);location.reload();}},2500);
  }).catch((e)=>{if(w)w.close();$('tgerr').hidden=false;$('tgerr').textContent=e.message;});}
  const wb=t.closest&&t.closest('#wbtn');if(wb){const m=$('wmenu');if(m.parentElement!==document.body)document.body.appendChild(m);const r=wb.getBoundingClientRect();m.style.top=(r.bottom+8)+'px';m.style.right=(innerWidth-r.right)+'px';m.hidden=!m.hidden;wb.setAttribute('aria-expanded',String(!m.hidden));return;}
  if(t.id==='wcopy'){navigator.clipboard&&navigator.clipboard.writeText(document.querySelector('.wfull').textContent);t.textContent='Copied ✓';return;}
  if(t.id==='wdisc'){t.disabled=true;t.textContent='Disconnecting…';fetch('/api/logout',{method:'POST'}).then(()=>location.href='/');return;}
  if($('wmenu')&&!$('wmenu').hidden&&!(t.closest&&t.closest('.wpill,#wmenu')))$('wmenu').hidden=true;
  if(t.id==='signout')fetch('/api/logout',{method:'POST'}).then(()=>location.reload());
  if(t.closest&&t.closest('[data-open-consent]')){document.body.classList.add('blurred');$('veil').hidden=false;step('consent');}
});
function showTab(n){if(!document.querySelector('[data-tab="'+n+'"]'))n='portfolio';for(const el of document.querySelectorAll('[data-tab]'))el.hidden=el.dataset.tab!==n;for(const a of document.querySelectorAll('.tabs a')){const on=a.dataset.go===n;a.classList.toggle('on',on);if(on)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current');}scrollTo(0,0);}
addEventListener('hashchange',()=>showTab(location.hash.slice(1)));if(location.hash)showTab(location.hash.slice(1));
const sf=$('settingsForm');if(sf)sf.addEventListener('submit',async(e)=>{e.preventDefault();const f=new FormData(sf);const btn=$('save');
  const verdicts=[...sf.querySelectorAll('input[name^="v:"]')].filter((i)=>i.checked).map((i)=>i.name.slice(2));
  btn.disabled=true;btn.textContent='Saving…';$('serr').hidden=true;
  try{await post('/api/settings',{verdicts,scan:f.has('scan'),watchHoldings:f.has('watchHoldings'),highRiskOnHeld:f.has('highRiskOnHeld')});btn.textContent='Saved ✓';btn.classList.add('ok');setTimeout(()=>{location.hash='settings';location.reload();},600);}
  catch(err){btn.disabled=false;btn.textContent='Save changes';$('serr').hidden=false;$('serr').textContent=err.message;}});
for(const t of document.querySelectorAll('time[data-t]')){const d=new Date(t.dataset.t);if(!isNaN(d))t.textContent=d.toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',hour12:false});}
document.addEventListener('click',(e)=>{if(!e.target.closest)return;if(e.target.closest('a,button'))return;const a=e.target.closest('.alert[data-href]');if(a)location.href=a.dataset.href;});
document.addEventListener('keydown',(e)=>{if(e.key!=='Enter'||!e.target.matches||!e.target.matches('.alert[data-href]'))return;location.href=e.target.dataset.href;});
document.addEventListener('click',(e)=>{const c=e.target.closest&&e.target.closest('.fchip');if(!c)return;const k=c.dataset.filter;let shown=0;
  for(const b of document.querySelectorAll('.fchip')){b.classList.toggle('on',b===c);b.setAttribute('aria-pressed',String(b===c));}
  for(const a of document.querySelectorAll('.alert')){const on=k==='all'||a.dataset.v===k;a.hidden=!on;if(on)shown++;}
  const nf=$('nofilter');if(nf)nf.hidden=shown>0||!document.querySelector('.alert');});
(function(){const KEY='rook.alertsSeen';const seen=localStorage.getItem(KEY)||'';const cards=[...document.querySelectorAll('.alert[data-at]')];
  const fresh=cards.filter((a)=>a.dataset.at>seen).length;const tab=document.querySelector('.tabs a[data-go="alerts"] .pill');
  if(seen&&fresh&&tab){const b=document.createElement('span');b.className='badge';b.textContent=fresh;b.setAttribute('aria-label',fresh+' new');tab.appendChild(b);
    const sinceT=new Date(seen);const nc=$('newcount');if(nc&&!isNaN(sinceT))nc.textContent=fresh+' new since '+sinceT.toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',hour12:false});}
  const mark=()=>{const top=cards[0];localStorage.setItem(KEY,top?top.dataset.at:new Date().toISOString());const b=document.querySelector('.badge');if(b)b.remove();};
  if(!seen)mark();addEventListener('hashchange',()=>{if(location.hash==='#alerts')mark();});if(location.hash==='#alerts')setTimeout(mark,1500);})();
// Activity is live: refresh it every minute while it's open.
setInterval(()=>{if(location.hash==='#activity'&&!document.hidden&&!document.body.classList.contains('blurred'))location.reload();},60000);
// Research a holding: start (or join) a job, show its steps, then reload to show the memo.
async function research(btn){
  const box=btn.nextElementSibling;const mint=btn.dataset.research;
  btn.disabled=true;btn.textContent='Researching…';box.hidden=false;box.innerHTML='<div class="shimmer">Rook is researching '+btn.dataset.sym.replace(/[<>&]/g,'')+'… about 1–3 minutes</div><ol></ol>';
  const show=(j)=>{const ol=box.querySelector('ol');if(ol)ol.innerHTML=(j.steps||[]).slice(-4).map((s)=>'<li>'+s.replace(/[<>&]/g,'')+'</li>').join('');};
  const fail=(m)=>{box.innerHTML='<p class="err">'+m.replace(/[<>&]/g,'')+'</p>';btn.disabled=false;btn.textContent='Try again ›';};
  let j;try{j=await post('/api/research',{mint});}catch(e){return fail(e.message);}
  const finish=(j)=>{if(j.status==='done'){box.querySelector('.shimmer')&&(box.querySelector('.shimmer').textContent='Done: '+(j.approved?(j.verdict||'memo ready'):'held back by Rook’s checks'));setTimeout(()=>location.reload(),900);return true;}
    if(j.status==='failed'){fail(j.error||'Research failed.');return true;}show(j);return false;};
  if(finish(j))return;
  const t=setInterval(async()=>{const r=await fetch('/api/research/'+mint,{cache:'no-store'}).then((r)=>r.json()).catch(()=>null);if(r&&finish(r))clearInterval(t);},2500);
}
document.addEventListener('click',(e)=>{const r=e.target.closest&&e.target.closest('[data-r]');if(!r)return;
  for(const b of document.querySelectorAll('[data-r]')){b.classList.toggle('on',b===r);b.setAttribute('aria-pressed',String(b===r));}
  for(const c of document.querySelectorAll('[data-range]'))c.hidden=c.dataset.range!==r.dataset.r;});
document.addEventListener('click',(e)=>{const b=e.target.closest&&e.target.closest('[data-research]');if(b&&!b.disabled)research(b);});
`;

/** The app page. connect: no session. consent: signed in, scan not decided. ready: overview. */
export function appPage(state: AppState, o: Overview | null) {
  const behind = o ? overviewBody(o) : SKELETON;
  const showVeil = state !== "ready";
  const firstStep = state === "connect" ? "connect" : "consent";
  const modal = (state === "connect" ? CONNECT : `<div class="card lift modal" role="dialog" aria-modal="true">`) + CONSENT + `</div>`;
  // In "ready" the consent dialog is still in the page (hidden) so "Scan my wallet" can open it.
  const html = `<div class="app"${showVeil ? ' aria-hidden="true"' : ""}>${behind}</div>
<div class="veil" id="veil"${showVeil ? "" : " hidden"}>${modal.replace(`data-step="${firstStep}" hidden`, `data-step="${firstStep}"`)}</div>`;
  return shell("Overview", html, {
    css: CSS,
    script: JS + (showVeil ? "document.body.classList.add('blurred');" : ""),
    nav: o ? walletPill(o.wallet.address) : `<a class="btn ghost sm" href="/">Back</a>`,
  });
}

// ---------- token page (tap a holding, like a wallet's token screen) ----------

const TRIGGER: Record<string, string> = { new_launch: "New launch", traction: "Older token gaining traction" };

/** Why the agent did what it did with this token: triage, then research and the gate. */
function trailBox(t: AgentTrail | undefined, sym: string) {
  if (!t || (!t.decision && !t.run)) return "";
  const d = t.decision, r = t.run;
  const runNewer = r && (!d || r.at >= d.at);
  let head = "", why = "", list = "", ok = false;
  if (runNewer && r) {
    if (r.status === "running") { head = "Researching now"; why = `Rook is researching ${esc(sym)}.`; }
    else if (r.status === "paused") {
      head = "Waiting for AI"; ok = true;
      why = `Rook's AI research was temporarily unavailable when it tried to write a memo for ${esc(sym)}, so there's no memo yet. That isn't a finding about the token. Rook retries while the token stays in its feed, or press Research once the AI is back.`;
      if (d) list = d.reasons.filter((x) => !x.startsWith("AI research paused")).map((x) => `<li>${esc(x)}</li>`).join("");
    }
    else if (r.status === "failed") { head = "Research failed"; why = esc(r.error ?? "The research run didn't finish."); }
    else if (r.approved && !r.memoId && r.gateReasons.some((x) => x.startsWith("AI memo pending"))) {
      head = "Approved"; ok = true;
      why = `It passed triage and every safety check while Rook's AI research was paused, so it was sent as <b>${esc(r.verdict ?? "Worth watching")}</b> without waiting for the AI. It has no AI memo.`;
    }
    else if (r.approved) { head = "Approved"; ok = true; why = `The memo passed every check${r.verdict ? `. Verdict: <b>${esc(r.verdict)}</b>` : ""}. It's sent to people whose alert settings include that verdict.`; }
    else { head = "Held back"; why = "Rook researched it, but the memo failed Rook's own checks, so it wasn't sent to anyone:"; list = r.gateReasons.map((x) => `<li>${esc(x)}</li>`).join(""); }
    if (r.memoId && r.status === "done") list += `</ul><a class="btn ghost sm" style="margin-top:12px" href="/memo/${encodeURIComponent(r.memoId)}">${r.approved ? "Read the memo" : "Read the draft memo, failed figures marked"} ›</a><ul class="tl">`;
  } else if (d) {
    if (d.passed && !d.selected && d.reasons.some((x) => x.startsWith("no AI research"))) {
      head = "Not researched by AI"; why = "It passed triage, but a quick safety check shows it couldn't become an alert, so Rook didn't spend an AI research run on it. Press Research to run one anyway:";
      list = d.reasons.filter((x) => !x.startsWith("no AI research")).map((x) => `<li>${esc(x.replace(/^safety check: /, ""))}</li>`).join("");
    }
    else if (d.passed && !d.selected && d.reasons.some((x) => x.startsWith("AI research paused"))) {
      head = "Waiting for AI"; ok = true; why = "It passed triage and the safety checks, but Rook's AI research is temporarily unavailable. Rook keeps watching and will research it when the AI is back:";
      list = d.reasons.map((x) => `<li>${esc(x)}</li>`).join("");
    }
    else if (d.passed && !d.selected) { head = "Queued, not researched"; why = "It passed every triage rule, but the hourly research budget was already used."; list = d.reasons.map((x) => `<li>${esc(x)}</li>`).join(""); ok = true; }
    else if (d.passed) { head = "Picked for research"; ok = true; why = "It passed every triage rule:"; list = d.reasons.map((x) => `<li>${esc(x)}</li>`).join(""); }
    else { head = "Dropped at triage"; why = `Rook looked at ${esc(sym)} and didn't research it. It didn't meet these rules:`; list = d.reasons.map((x) => `<li>${esc(dropReason(x))} <span class="m">(${esc(x)})</span></li>`).join(""); }
  }
  const tri = d ? `<div class="st">TRIAGE · ${hhmm(d.at)} · ${esc(TRIGGER[d.trigger ?? ""] ?? "Scan")} · score ${d.score}</div>` : "";
  return `<div class="card box trail"><h3>Agent's decision</h3><span class="vchip ${ok ? "t-green" : head === "Held back" || head.startsWith("Dropped") ? "t-grey" : "t-violet"}"><i>${ok ? "✓" : "–"}</i>${head}</span><p class="why">${why}</p>${list ? `<ul class="tl${ok ? " ok" : ""}">${list}</ul>` : ""}${tri}
<p class="m" style="margin-top:10px;font-size:13px">Rook drops tokens that are too new, barely traded, thin on liquidity or look wash-traded, and only researches the rest. Before any AI research it runs the on-chain safety checks, and only tokens that could become an alert get an automatic AI run. A memo is approved only if every figure matches its source.</p></div>`;
}

/** The wallet in the nav: tap it to disconnect. */
function walletPill(address: string | null) {
  if (!address) return "";
  return `<div class="wpill"><button type="button" class="wbtn mono" id="wbtn" aria-haspopup="true" aria-expanded="false">${esc(short(address))}<span aria-hidden="true">▾</span></button>
<div class="wmenu card" id="wmenu" hidden><div class="wfull mono">${esc(address)}</div><button type="button" class="btn ghost sm" id="wcopy">Copy address</button><button type="button" class="btn danger sm" id="wdisc">Disconnect wallet</button></div></div>`;
}

export interface TokenView {
  mint: string;
  market: TokenMarket | null;
  marketError: string | null;
  position: Holding | null;
  memo: { memoId: string; at: string; approved: boolean; summary: MemoSummary | null } | null;
  canResearch: boolean;
  address: string | null;
  trail?: AgentTrail;
  from?: "activity" | "portfolio" | "alerts";
}

const TOKEN_CSS = `
.tp{max-width:760px;margin:0 auto;padding-top:4px;padding-bottom:120px}
.back{display:inline-flex;gap:6px;align-items:center;color:var(--muted);text-decoration:none;font:500 15px Inter,sans-serif;margin:4px 0 18px}
.back:hover{color:var(--text)}
.th{display:flex;gap:14px;align-items:center}.tlogo{position:relative;width:52px;height:52px;flex:none}.tlogo img,.tlogo .ic{position:absolute;inset:0;width:52px;height:52px;border-radius:50%}.tlogo img{background:#0c0c0f}.th .ic{grid-row:auto;font-size:17px}
.th h1{font:400 40px/1 "Instrument Serif",Georgia,serif;margin:0}.th .s{font:14px "JetBrains Mono",monospace;color:var(--muted);margin-top:4px}
.tprice{font:600 44px/1.1 "JetBrains Mono",monospace;letter-spacing:-.02em;margin:22px 0 4px}
.tchg{font:500 16px "JetBrains Mono",monospace}
.chart{margin:18px 0 6px}.chart svg{width:100%;height:170px;display:block}
.ranges{display:flex;gap:8px;justify-content:center;margin:8px 0 6px}
.ranges button{padding:7px 16px;border-radius:16px;border:0;background:none;color:var(--muted);font:600 14px Inter,sans-serif;cursor:pointer}
.ranges button.on{background:#26262b;color:var(--text)}
.box{padding:20px 22px;margin-top:16px}.box h3{font:500 13px "JetBrains Mono",monospace;letter-spacing:.12em;text-transform:uppercase;color:var(--muted);margin-bottom:12px}
.kv2{display:grid;grid-template-columns:1fr 1fr;gap:14px 18px}.kv2 div span{display:block;font-size:13px;color:var(--muted)}.kv2 div b{font:500 18px "JetBrains Mono",monospace}
.rk .why{font-size:17px;margin:14px 0 6px}
.ck{display:flex;justify-content:space-between;gap:12px;padding:10px 0;border-bottom:1px solid rgba(255,255,255,.06);font-size:15px}.ck:last-of-type{border:0}
.ck b{font:500 14px "JetBrains Mono",monospace}.ck .pass{color:var(--green)}.ck .warn{color:var(--amber)}.ck .fail{color:var(--red)}.ck .unknown{color:var(--muted)}
.rk .btn{width:100%;margin-top:16px}
.rk .meta{font:12.5px "JetBrains Mono",monospace;color:var(--muted);margin-top:12px}
.rprog{margin-top:14px;padding:14px 16px;border-radius:14px;background:color-mix(in srgb,var(--violet) 9%,transparent);border:1px solid color-mix(in srgb,var(--violet) 28%,transparent)}
.rprog .shimmer{font-size:16px}.rprog ol{list-style:none;margin:10px 0 0;font:13px "JetBrains Mono",monospace;color:var(--muted)}
.rprog li{padding:2px 0}.rprog li::before{content:"✓ ";color:var(--green)}.rprog li:last-child::before{content:"● ";color:var(--violet)}.rprog .err{margin:0}
.src{font-size:12.5px;color:var(--dim);margin-top:18px;text-align:center}
@media (min-width:900px){.tp{padding-top:56px;max-width:1040px}.tgrid{display:grid;grid-template-columns:1.3fr 1fr;gap:0 20px;align-items:start}.tgrid .box:first-child{margin-top:16px}}`;

function bigChart(points: [number, number][], up: boolean) {
  if (points.length < 2) return `<p class="m" style="text-align:center;padding:60px 0">No price history yet.</p>`;
  const w = 600, h = 170, v = points.map((p) => p[1]), lo = Math.min(...v), hi = Math.max(...v), span = hi - lo || 1;
  const pts = points.map(([, y], i) => `${((i / (points.length - 1)) * w).toFixed(1)},${(h - 8 - ((y - lo) / span) * (h - 16)).toFixed(1)}`).join(" ");
  const c = up ? "var(--green)" : "var(--red)";
  return `<svg class="spark big" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" aria-label="Price chart"><defs><linearGradient id="cg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${c}" stop-opacity=".28"/><stop offset="1" stop-color="${c}" stop-opacity="0"/></linearGradient></defs>
<polygon points="0,${h} ${pts} ${w},${h}" fill="url(#cg)"/><polyline points="${pts}" fill="none" stroke="${c}" stroke-width="2.2" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg>`;
}

const compactUsd = (n: number | null) => (n === null ? "–" : n >= 1e9 ? `$${+(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `$${+(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `$${+(n / 1e3).toFixed(1)}K` : `$${n.toFixed(2)}`);

export function tokenPage(v: TokenView) {
  const m = v.market;
  const h = v.position;
  const sym = m?.symbol ?? h?.symbol ?? v.trail?.symbol ?? v.mint.slice(0, 4);
  const name = m?.name ?? h?.name ?? sym;
  const ch = m?.change24h ?? h?.change24hPct ?? null;
  const up = (ch ?? 0) >= 0;
  const initials = `<div class="ic t-violet">${esc(sym.replace(/^\$/, "").slice(0, 2).toUpperCase())}</div>`;
  // The logo sits over the initials; if it can't load, it removes itself and the initials show.
  const icon = `<span class="tlogo">${initials}${m?.image ? `<img src="${esc(m.image)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">` : ""}</span>`;
  const hero = v.from === "activity" ? `<a class="back" href="/overview#activity">‹ Agent activity</a>` : v.from === "alerts" ? `<a class="back" href="/overview#alerts">‹ Alerts</a>` : `<a class="back" href="/overview#portfolio">‹ Portfolio</a>`;
  const hero2 = `
<div class="th">${icon}<div><h1>${esc(name)}</h1><div class="s">${esc(sym)} · ${esc(v.mint.slice(0, 4))}…${esc(v.mint.slice(-4))}</div></div></div>
<div class="tprice">${price(m?.price ?? h?.priceUsd ?? null)}</div>
${ch !== null ? `<div class="tchg ${up ? "up" : "dn"}">${up ? "+" : "−"}${Math.abs(ch).toFixed(2)}% · 24h</div>` : ""}
<div class="chart"><div data-range="day">${bigChart(m?.chart.day ?? [], up)}</div><div data-range="month" hidden>${bigChart(m?.chart.month ?? [], (m?.chart.month.at(-1)?.[1] ?? 0) >= (m?.chart.month[0]?.[1] ?? 0))}</div></div>
<div class="ranges" role="group" aria-label="Chart range"><button type="button" class="on" data-r="day" aria-pressed="true">1D</button><button type="button" data-r="month" aria-pressed="false">1M</button></div>
${v.marketError ? `<p class="err" style="text-align:center">${esc(v.marketError)}</p>` : ""}`;

  const c = h?.cost;
  const pos = h
    ? `<div class="card box"><h3>Your position</h3><div class="kv2">
<div><span>Value</span><b>${h.valueUsd === null ? "–" : money(h.valueUsd)}</b></div>
<div><span>Amount</span><b>${compact(h.amount)}</b></div>
<div><span>Paid</span><b>${c?.status === "complete" && c.costUsd !== null ? money(c.costUsd) : "–"}</b></div>
<div><span>Unrealized profit</span><b class="${c?.pnlUsd !== null && c?.pnlUsd !== undefined ? (c.pnlUsd >= 0 ? "up" : "dn") : ""}">${c?.status === "complete" && c.pnlUsd !== null ? `${signed(c.pnlUsd)}${pct(c.pnlPct)}` : "–"}</b></div>
</div>${c?.status !== "complete" && !v.mint.startsWith("So1111") ? `<p class="note">${c?.status === "partial" ? "Part of this token's history couldn't be traced, so profit isn't shown." : "Rook couldn't find what you paid for this token on-chain."}</p>` : c?.firstBuyAt ? `<p class="note">Since your first buy on ${esc(c.firstBuyAt.slice(0, 10))} · an estimate from on-chain history</p>` : ""}</div>`
    : "";

  const s = v.memo?.summary ?? null;
  const verdict = s?.verdict ?? null;
  const held = v.memo && !v.memo.approved;
  const tone = held ? "t-grey" : verdict ? TONE[verdict] : "t-violet";
  const stale = v.memo ? Date.now() - Date.parse(v.memo.at) > 6 * 3_600_000 : false;
  const researchBtn = (label: string, cls: string) =>
    v.canResearch && !v.mint.startsWith("So1111") ? `<button type="button" class="btn ${cls}" data-research="${esc(v.mint)}" data-sym="${esc(sym)}">${label}</button><div class="rprog" hidden></div>` : "";
  const rook = v.memo && s
    ? `<div class="card box rk tint ${tone}"><h3>Rook's research</h3>
${held ? `<span class="vchip t-grey"><i>–</i>Held back</span><p class="why">Rook wrote a memo but it failed Rook's own checks${s.heldReason ? `: ${esc(s.heldReason)}` : "."} Read it as a draft.</p>` : verdict ? `<span class="vchip ${tone}"><i>${RANK[verdict]}</i>${esc(verdict)}</span><p class="why">${esc(s.why)}</p>` : ""}
${s.checks.map((k) => `<div class="ck"><span>${esc(k.label)}</span><b class="${k.status}">${esc(k.value)}</b></div>`).join("")}
<a class="btn primary" href="/memo/${encodeURIComponent(v.memo.memoId)}">Read the full memo ›</a>
${stale ? researchBtn("Research again", "ghost") : ""}
<p class="meta">Researched ${hhmm(v.memo.at)} on ${esc(v.memo.at.slice(0, 10))} · ${s.sources} sources</p></div>`
    : v.mint.startsWith("So1111")
      ? ""
      : `<div class="card box rk tint t-violet"><h3>Rook's research</h3><p class="why">Rook hasn't researched ${esc(sym)} yet.</p>
<p class="m">Rook checks who controls the token, whether you can get out, who's behind it, and the market, and cites every number to its source. It takes 1–3 minutes.</p>
${researchBtn("Research this token", "primary") || `<p class="m" style="margin-top:12px">Research isn't available on this server.</p>`}</div>`;

  const about = m
    ? `<div class="card box"><h3>About</h3><div class="kv2">
<div><span>Market cap</span><b>${compactUsd(m.marketCap ?? m.fdv)}</b></div><div><span title="CoinGecko total_reserve_in_usd: this token's side of its pools, roughly half of total pool liquidity. Research memos use the full sum of pool reserves.">Liquidity (token side)</span><b>${compactUsd(m.liquidity)}</b></div>
<div><span>Volume 24h</span><b>${compactUsd(m.volume24h)}</b></div><div><span>Pool age</span><b>${esc((age(m.poolCreatedAt) ?? "–").replace(" old", ""))}</b></div>
<div><span>Main pool</span><b>${esc(m.dex ? (DEX[m.dex] ?? m.dex) : "–")}</b></div><div><span>Fully diluted value</span><b>${compactUsd(m.fdv)}</b></div></div></div>`
    : "";

  const body = `<div class="wrap tp">${hero}${hero2}<div class="tgrid"><div>${trailBox(v.trail, sym)}${pos}${rook}</div><div>${about}</div></div>
<p class="src">Prices and charts by CoinGecko · balances from Solana</p></div>${tabBar(v.from === "activity" ? "activity" : v.from === "alerts" ? "alerts" : "portfolio")}`;
  return shell(sym, body, {
    css: CSS + TOKEN_CSS,
    script: JS,
    nav: walletPill(v.address),
  });
}
