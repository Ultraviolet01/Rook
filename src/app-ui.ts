/**
 * The web app at /overview: onboarding (connect wallet → consent to scan → scanning animation) over a
 * blurred app, then the overview. Placeholder overview layout until the final app designs land.
 */
import type { Overview } from "./overview.js";
import { esc, shell } from "./ui.js";

const usd = (n: number | null | undefined) => (n === null || n === undefined ? "–" : `$${n.toLocaleString("en-US", { maximumFractionDigits: n >= 100 ? 0 : 2 })}`);
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;

export type AppState = "connect" | "consent" | "ready";

const CSS = `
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
/* overview */
.ov{padding:8px 0 48px}
.ov h1{font:400 48px/1 "Instrument Serif",Georgia,serif;margin:6px 0 4px}
.grid{display:grid;grid-template-columns:1.3fr 1fr;gap:16px;margin-top:20px}
.panel{padding:22px 24px}
.panel h3{font:400 26px "Instrument Serif",Georgia,serif;margin-bottom:10px}
.big{font:600 44px "JetBrains Mono",monospace;letter-spacing:-.02em}
.row{display:flex;justify-content:space-between;gap:12px;padding:9px 0;border-bottom:1px solid rgba(255,255,255,.05);font-size:15px}
.row:last-child{border:0}.row a{color:var(--violet);text-decoration:none}
.sk{height:14px;border-radius:7px;background:#232328;margin:12px 0}
@media (max-width:900px){.grid{grid-template-columns:1fr}}`;

/** Skeleton shown behind the connect step: the shape of the app, no data. */
const SKELETON = `<div class="wrap ov"><div class="label">Overview</div><h1>Your Rook</h1>
<div class="grid"><div class="card panel"><h3>Portfolio</h3><div class="big">$ ——</div><div class="sk" style="width:60%"></div><div class="sk"></div><div class="sk" style="width:80%"></div><div class="sk" style="width:70%"></div></div>
<div class="card panel"><h3>Watching</h3><div class="sk"></div><div class="sk" style="width:75%"></div><div class="sk" style="width:55%"></div></div></div>
<div class="grid"><div class="card panel"><h3>Recent memos</h3><div class="sk"></div><div class="sk" style="width:65%"></div><div class="sk" style="width:85%"></div></div>
<div class="card panel"><h3>Rook, last 24h</h3><div class="sk"></div><div class="sk" style="width:50%"></div></div></div></div>`;

function overviewBody(o: Overview) {
  const a = o.wallet.analytics;
  const scan = o.settings.walletScan;
  const portfolio = !o.wallet.address
    ? `<p class="m">No wallet linked.</p>`
    : scan === "skipped" || scan === "pending"
      ? `<p class="m">You skipped the holdings scan, so Rook hasn't read this wallet's balances.</p><button class="btn primary sm" style="margin-top:14px" data-open-consent type="button">Scan my wallet</button>`
      : o.wallet.error
        ? `<p class="err">${esc(o.wallet.error)}</p>`
        : a
          ? `<div class="big">${usd(a.totalUsd)}</div>
<p class="m" style="margin:4px 0 12px">${a.change24hPct !== null ? `<span class="${a.change24hPct >= 0 ? "up" : "dn"} mono">${a.change24hPct >= 0 ? "+" : ""}${a.change24hPct}%</span> 24h · ` : ""}${a.tokenCount} tokens · top holding ${a.concentration.topHoldingPct ?? 0}%</p>
${a.risk.highRiskPct ? `<div class="card tint t-red" style="padding:10px 14px;margin-bottom:10px">✕ ${a.risk.highRiskPct}% is in tokens Rook rated High risk</div>` : ""}
${a.holdings.slice(0, 8).map((h) => `<div class="row"><span>${esc(h.symbol ?? short(h.mint))}${h.verdict ? ` <span class="m" style="font-size:13px">· ${esc(h.verdict)}</span>` : ""}</span><span class="mono">${usd(h.valueUsd)}</span></div>`).join("")}
<p class="m" style="font-size:12px;margin-top:10px">Balances from Solana · prices by CoinGecko</p>`
          : `<p class="m">No holdings data.</p>`;
  const list = (rows: string[], empty: string) => (rows.length ? rows.join("") : `<p class="m">${empty}</p>`);
  const s = o.scout.last24h;
  return `<div class="wrap ov"><div class="label">Overview${o.wallet.address ? ` · ${esc(short(o.wallet.address))}` : ""}</div><h1>Your Rook</h1>
<div class="grid">
  <div class="card lift panel"><h3>Portfolio</h3>${portfolio}</div>
  <div class="card panel"><h3>Watching</h3>${list(o.watchlist.map((w) => `<div class="row"><span>${esc(w.symbol ?? short(w.mint))}</span><span class="m">${esc(w.verdict ?? "not researched")}</span></div>`), o.telegram.connected ? "Nothing watched yet. Tap 👁 Watch on any memo in Telegram." : "Nothing watched yet. Connect Telegram in Settings to watch tokens and get alerts.")}</div>
</div>
<div class="grid">
  <div class="card panel"><h3>Recent memos</h3>${list(o.memos.slice(0, 8).map((m) => `<div class="row"><span>${m.memoId ? `<a href="/memo/${encodeURIComponent(m.memoId)}">${esc(m.symbol ?? short(m.mint))}</a>` : esc(m.symbol ?? short(m.mint))}</span><span class="m">${esc(m.verdict ?? m.status)}${m.approved === false ? " · held back" : ""}</span></div>`), "No memos yet.")}</div>
  <div class="card panel"><h3>Rook, last 24h</h3>
    <div class="row"><span class="m">Tokens seen</span><span class="mono">${s.tokensSeen}</span></div>
    <div class="row"><span class="m">Passed triage</span><span class="mono">${s.passedTriage}</span></div>
    <div class="row"><span class="m">Researched</span><span class="mono">${s.researched}</span></div>
    <div class="row"><span class="m">Approved · held back</span><span class="mono">${s.approved} · ${s.heldBack}</span></div>
  </div>
</div>
<div class="label" style="margin-top:32px" id="settings">Settings</div>
<div class="grid"><div class="card panel">
  <div class="row"><span><b>Telegram</b><br><span class="m" style="font-size:14px">${o.telegram.connected ? "Connected. Alerts arrive in your Telegram chat." : "Connect Telegram to get Rook's alerts as messages."}</span></span>
  <span>${o.telegram.connected ? `<span class="chip t-green">✓ Connected</span>` : `<button class="btn primary sm" id="tg" type="button">Connect Telegram</button>`}</span></div>
  <div class="row"><span><b>Holdings scan</b><br><span class="m" style="font-size:14px">${o.settings.walletScan === "skipped" || o.settings.walletScan === "pending" ? "Off. Rook isn't reading your balances." : "On. Rook reads your public balances."}</span></span>
  <span>${o.settings.walletScan === "skipped" || o.settings.walletScan === "pending" ? `<button class="btn ghost sm" data-open-consent type="button">Turn on</button>` : `<button class="btn ghost sm" id="scanoff" type="button">Turn off</button>`}</span></div>
  <p class="err" id="tgerr" hidden></p>
</div><div></div></div>
<button class="btn ghost sm" id="signout" type="button" style="margin-top:24px">Sign out</button></div>`;
}

const CONNECT = `<div class="card lift modal" role="dialog" aria-modal="true" aria-labelledby="mt">
<section data-step="connect"><div class="label" style="color:var(--violet)">Step 1 of 2</div><h2 id="mt">Connect your Solana wallet</h2>
<p>Sign one message to prove the wallet is yours.</p>
<ul><li>No transaction, no fees</li><li>Read-only: Rook never moves funds</li><li>Rook never asks for your recovery phrase</li></ul>
<div id="wallets"><p class="m" style="margin-top:14px">Looking for your wallet…</p></div><p class="err" id="cerr" hidden></p></section>
<section data-step="busy" hidden><div class="think"><div class="orb"></div><div class="shimmer" id="busytext">Check your wallet and approve the message…</div></div></section>
<section data-step="nowallet" hidden><h2>No wallet found</h2><p>Open this page in your wallet app's browser (Phantom, Solflare or Backpack), or install one on this device.</p></section>
${""}`;

const CONSENT = `<section data-step="consent" hidden><div class="label" style="color:var(--violet)">Step 2 of 2</div><h2>Let Rook scan your wallet?</h2>
<p>Rook will read your wallet's public balances to see what you hold, price them, and check each token against its research. It never moves funds.</p>
<button class="btn primary" id="allow" type="button">Continue</button><button class="btn ghost" id="skip" type="button">Skip for now</button></section>
<section data-step="scan" hidden><div class="think"><div class="orb"></div><div class="shimmer" id="scantext">Scanning your wallet…</div>
<div class="steps"><div data-s="0"><i></i>Reading balances from Solana</div><div data-s="1"><i></i>Pricing tokens with CoinGecko</div><div data-s="2"><i></i>Matching Rook's verdicts</div><div data-s="3"><i></i>Measuring concentration and risk</div></div></div></section>`;

const JS = `
const $=(id)=>document.getElementById(id);
const step=(s)=>{for(const el of document.querySelectorAll('[data-step]'))el.hidden=el.dataset.step!==s;};
async function post(u,b){const r=await fetch(u,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b||{})});const j=await r.json().catch(()=>({}));if(!r.ok)throw Object.assign(new Error(j.error||'Something went wrong'),{kind:j.kind});return j;}
const b64=(u8)=>btoa(String.fromCharCode(...u8));
const providers=()=>[['Phantom',window.phantom&&window.phantom.solana],['Solflare',window.solflare],['Backpack',window.backpack]].filter(([,p])=>p);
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
function initConnect(){
  const box=$('wallets');if(!box)return;
  const list=providers();if(!list.length)return step('nowallet');
  box.innerHTML='';for(const [n,p] of list){const b=document.createElement('button');b.type='button';b.className='btn primary';b.textContent='Continue with '+n;b.onclick=()=>signIn(p);box.appendChild(b);}
}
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
  if(t.id==='scanoff')post('/api/scan',{allow:false}).finally(()=>location.reload());
  if(t.id==='tg'){const w=window.open('','_blank');post('/api/telegram/connect').then((j)=>{if(j.connected)return location.reload();if(w)w.location=j.url;else location.href=j.url;t.textContent='Waiting for Telegram…';t.disabled=true;
    const poll=setInterval(async()=>{const o=await fetch('/api/overview',{cache:'no-store'}).then((r)=>r.json()).catch(()=>null);if(o&&o.telegram&&o.telegram.connected){clearInterval(poll);location.reload();}},2500);
  }).catch((e)=>{if(w)w.close();$('tgerr').hidden=false;$('tgerr').textContent=e.message;});}
  if(t.id==='signout')fetch('/api/logout',{method:'POST'}).then(()=>location.reload());
  if(t.closest&&t.closest('[data-open-consent]')){document.body.classList.add('blurred');$('veil').hidden=false;step('consent');}
});
let tries=0;(function wait(){if(providers().length||++tries>15)return initConnect();setTimeout(wait,100);})();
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
    nav: o ? `<span class="mono m" style="font-size:14px">${o.wallet.address ? esc(short(o.wallet.address)) : ""}</span>` : `<a class="btn ghost sm" href="/">Back</a>`,
  });
}
