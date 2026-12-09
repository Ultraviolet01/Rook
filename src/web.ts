import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { basename, join } from "node:path";
import { renderMarkdown } from "./markdown.js";
import { memoHash } from "./report.js";
import { isSolanaAddress, newNonce, SIGN_IN_TTL_MS, signInMessage, verifySignature } from "./siws.js";
import { buildOverview, type Overview } from "./overview.js";
import type { Store } from "./store.js";
import type { WalletAnalytics } from "./wallet.js";

/**
 * Rook's web app: the wallet sign-in page linked from Telegram, memo pages, and memo proof pages.
 * Plain node:http and server-rendered HTML; the only client script is the sign-in flow.
 */
export interface WebDeps {
  store: Store;
  /** Public origin, e.g. https://rook.example. Used as the sign-in domain. */
  origin: string;
  memoRoot?: string;
  /** Telegram deep link back to the bot, e.g. https://t.me/<bot>. */
  botUrl?: string;
  onWalletLinked?: (chatId: number, address: string) => Promise<void>;
  /** Check an anchored hash on-chain. */
  verifyAnchor?: (signature: string, hash: string, rpc: string) => Promise<boolean>;
  /** Wallet analytics for the overview (cache it: it prices the whole wallet). */
  analyze?: (owner: string) => Promise<WalletAnalytics>;
  now?: () => number;
}

const SESSION_COOKIE = "rook_session";
const SESSION_DAYS = 30;
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const CSS = `
*{box-sizing:border-box}body{margin:0;background:#0d0e0c;color:#e9ece4;font:16px/1.55 Geist,system-ui,sans-serif}
a{color:#e9ece4}main{max-width:760px;margin:0 auto;padding:24px 20px 64px}
header{display:flex;align-items:center;gap:10px;font-weight:700;font-size:18px;margin-bottom:28px}
h1{font-size:30px;line-height:1.15;letter-spacing:-.02em;margin:0 0 12px}h2{font-size:22px;margin:32px 0 8px}h3{font-size:18px;margin:24px 0 6px}
.m{color:#a9ae9f}.k{font:500 12px 'Geist Mono',ui-monospace,monospace;color:#8d9283;letter-spacing:.06em;text-transform:uppercase}
.card{background:#161814;border:1px solid #2a2d26;border-radius:14px;padding:16px 18px;margin:12px 0}
.bad{border-color:#ff6b4a}.btn{display:flex;align-items:center;justify-content:center;gap:10px;width:100%;min-height:52px;border-radius:12px;border:0;font:600 16px Geist,system-ui,sans-serif;cursor:pointer;text-decoration:none;margin:8px 0}
.b1{background:#e9ece4;color:#0d0e0c}.b2{background:transparent;color:#e9ece4;border:1px solid #3a3d35}
button:focus-visible,a:focus-visible{outline:2px solid #e9ece4;outline-offset:2px}
code,.mono{font-family:'Geist Mono',ui-monospace,monospace;font-size:13px;word-break:break-all}
a.ev{font-family:'Geist Mono',ui-monospace,monospace;color:#d4ff3a;text-decoration:none}
.tbl{overflow-x:auto}table{border-collapse:collapse;font-size:13px;width:100%}td,th{border-bottom:1px solid #2a2d26;padding:6px 8px;text-align:left;vertical-align:top}
tr:target{background:#2a2d26}[hidden]{display:none!important}
`;

const ROOK_SVG = `<svg width="22" height="22" viewBox="0 0 26 26" aria-hidden="true"><path d="M5 23h16v-3l-2-2V9l2-2V3h-3v2h-2V3h-4v2H8V3H5v4l2 2v9l-2 2z" fill="#e9ece4"/></svg>`;

function page(title: string, body: string, script = "") {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · Rook</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600;700&family=Geist+Mono:wght@400;500&display=swap" rel="stylesheet">
<style>${CSS}</style></head><body><main><header>${ROOK_SVG}Rook</header>${body}</main>${script ? `<script>${script}</script>` : ""}</body></html>`;
}

/** Client side of Sign in with Solana. Uses the wallet's injected provider: connect, then signMessage. Never a transaction. */
const CONNECT_JS = `
const $ = (id) => document.getElementById(id);
const token = new URLSearchParams(location.search).get('t');
const providers = () => [
  ['Phantom', window.phantom && window.phantom.solana],
  ['Solflare', window.solflare],
  ['Backpack', window.backpack],
].filter(([, p]) => p);
function show(id, text) {
  for (const s of document.querySelectorAll('[data-state]')) s.hidden = s.dataset.state !== id;
  if (text) $(id + '-text').textContent = text;
}
async function post(url, body) {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || 'Something went wrong'), { kind: j.kind });
  return j;
}
const b64 = (u8) => btoa(String.fromCharCode(...u8));
async function signIn(provider) {
  show('busy');
  try {
    const res = await provider.connect();
    const address = (res && res.publicKey ? res.publicKey : provider.publicKey).toString();
    const { message, nonce } = await post('/api/sign-in', { token, address });
    $('busy-text').textContent = 'Check your wallet and approve the message.';
    const signed = await provider.signMessage(new TextEncoder().encode(message), 'utf8');
    const sig = signed.signature || signed;
    const done = await post('/api/verify', { nonce, signature: b64(new Uint8Array(sig)) });
    $('done-addr').textContent = done.short;
    show('done');
  } catch (e) {
    if (e && (e.code === 4001 || /reject|declin|cancel/i.test(e.message || ''))) return show('declined');
    if (e && (e.kind === 'expired' || e.kind === 'used' || e.kind === 'invalid')) return show('expired');
    show('error', (e && e.message) || 'Something went wrong.');
  }
}
function init() {
  if (!token) return show('expired');
  const list = providers();
  if (!list.length) return show('nowallet');
  const box = $('wallets');
  for (const [name, p] of list) {
    const b = document.createElement('button');
    b.className = 'btn b1';
    b.textContent = 'Continue with ' + name;
    b.onclick = () => signIn(p);
    box.appendChild(b);
  }
  show('choose');
}
for (const b of document.querySelectorAll('[data-retry]')) b.onclick = () => { show('choose'); };
// Wallets inject their providers shortly after the page starts; poll briefly instead of waiting for fonts and images.
let tries = 0;
(function wait() {
  if (providers().length || ++tries > 15) return init();
  setTimeout(wait, 100);
})();
`;

function connectPage(botUrl?: string) {
  const back = botUrl ? `<a class="btn b2" href="${esc(botUrl)}">Back to Telegram</a>` : "";
  return page(
    "Connect wallet",
    `<h1>Link your wallet to Rook</h1>
<p class="m">Rook will read your public balances so it can warn you when a token you hold turns risky. You'll sign a message to prove the wallet is yours.</p>
<div class="card"><span class="k">What you're agreeing to</span><br>✓ Sign one message · no transaction, no fees<br>✓ Read-only: Rook never moves funds<br>✓ Rook never asks for your recovery phrase</div>
<section data-state="loading"><p class="m">Looking for your wallet…</p></section>
<section data-state="choose" hidden><div id="wallets"></div></section>
<section data-state="busy" hidden><p id="busy-text">Connecting…</p></section>
<section data-state="done" hidden><div class="card"><h2 style="margin-top:0">✓ Wallet linked</h2><p>Wallet <span class="mono" id="done-addr"></span> is linked to your Telegram chat.</p></div><a class="btn b1" href="/overview">Open your overview</a>${back}</section>
<section data-state="declined" hidden><div class="card"><b>You declined the signature</b><p class="m">Nothing was signed. Rook only needs it to prove the wallet is yours.</p></div><button class="btn b1" data-retry>Try again</button>${back}</section>
<section data-state="nowallet" hidden><div class="card"><b>No wallet found</b><p class="m">Open this link inside your wallet app's browser (Phantom, Solflare or Backpack), or install one on this device.</p></div>${back}</section>
<section data-state="expired" hidden><div class="card"><b>This link has expired</b><p class="m">Links work once, for 10 minutes. Send /connect to the bot for a fresh one.</p></div>${back}</section>
<section data-state="error" hidden><div class="card bad"><b>Couldn't link the wallet</b><p class="m" id="error-text"></p></div><button class="btn b1" data-retry>Try again</button></section>`,
    CONNECT_JS,
  );
}

const usd = (n: number | null | undefined) => (n === null || n === undefined ? "–" : `$${n.toLocaleString("en-US", { maximumFractionDigits: n >= 100 ? 0 : 2 })}`);
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;

/** Placeholder overview page. The final UI will read the same data from /api/overview. */
function overviewPage(o: Overview) {
  const a = o.wallet.analytics;
  const wallet = !o.wallet.address
    ? `<div class="card"><b>No wallet linked</b><p class="m">Send /connect in Telegram to see your portfolio here.</p></div>`
    : o.wallet.error
      ? `<div class="card bad">${esc(o.wallet.error)}</div>`
      : a
        ? `<div class="card"><span class="k">Wallet ${esc(short(a.owner))}</span><h1 style="margin:6px 0 0">${usd(a.totalUsd)}</h1>
<p class="m">${a.change24hPct !== null ? `24h ${a.change24hPct >= 0 ? "+" : ""}${a.change24hPct}% (${usd(a.change24hUsd)})` : "24h change unavailable"} · largest holding ${a.concentration.topHoldingPct ?? 0}% · top 3 ${a.concentration.top3Pct ?? 0}%</p>
${a.risk.highRiskPct ? `<p>⚠ ${a.risk.highRiskPct}% is in tokens Rook rated ✕ High risk</p>` : ""}${a.risk.notResearchedPct ? `<p class="m">${a.risk.notResearchedPct}% is in tokens Rook hasn't researched</p>` : ""}
<div class="tbl"><table><thead><tr><th>Token</th><th>Value</th><th>Share</th><th>24h</th><th>Rook</th></tr></thead><tbody>
${a.holdings.map((h) => `<tr><td>${esc(h.symbol ?? short(h.mint))}</td><td>${usd(h.valueUsd)}</td><td>${h.sharePct ?? "–"}%</td><td>${h.change24hPct ?? "–"}%</td><td>${esc(h.verdict ?? (h.symbol === "SOL" ? "" : "not researched"))}</td></tr>`).join("")}
</tbody></table></div><p class="m" style="font-size:13px">${a.unpricedCount ? `${a.unpricedCount} unpriced token(s) not counted. ` : ""}Balances from Solana · prices by CoinGecko · ${esc(a.asOf.slice(11, 16))} UTC</p></div>`
        : "";
  const list = (title: string, rows: string[], empty: string) => `<h2>${title}</h2>${rows.length ? `<div class="card">${rows.join("<br>")}</div>` : `<p class="m">${empty}</p>`}`;
  const s = o.scout.last24h;
  return page(
    "Overview",
    `<p class="k">Overview · placeholder layout</p>${wallet}
<h2>Rook, last 24h</h2><div class="card">${s.tokensSeen} tokens seen · ${s.passedTriage} passed triage · ${s.researched} researched · ${s.approved} approved · ${s.heldBack} held back${s.failed ? ` · ${s.failed} failed` : ""}</div>
${list("Watching", o.watchlist.map((w) => `${esc(w.symbol ?? short(w.mint))} · ${esc(w.verdict ?? "not researched")}`), "Nothing watched yet.")}
${list("Recent alerts", o.alerts.map((x) => `${esc(x.symbol ?? short(x.mint))} · ${esc(x.kind)} · ${esc(x.sentAt.slice(0, 16).replace("T", " "))} UTC`), "No alerts yet.")}
${list("Recent memos", o.memos.map((m) => `${m.memoId ? `<a href="/memo/${encodeURIComponent(m.memoId)}">${esc(m.symbol ?? short(m.mint))}</a>` : esc(m.symbol ?? short(m.mint))} · ${esc(m.verdict ?? m.status)}${m.approved === false ? " · held back" : ""}`), "No memos yet.")}
<button class="btn b2" id="signout" type="button">Sign out</button>`,
    `document.getElementById('signout').onclick=()=>fetch('/api/logout',{method:'POST'}).then(()=>location.reload());`,
  );
}

async function readJson(req: IncomingMessage, limit = 8 * 1024): Promise<Record<string, unknown>> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > limit) throw new Error("body too large");
    chunks.push(c as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<string, unknown>;
}

function send(res: ServerResponse, status: number, body: string, type = "text/html; charset=utf-8", extra: Record<string, string> = {}) {
  res.writeHead(status, {
    ...extra,
    "content-type": type,
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "x-frame-options": "DENY",
    "content-security-policy":
      "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; connect-src 'self'; img-src 'self' data:",
  });
  res.end(body);
}
const json = (res: ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}) =>
  send(res, status, JSON.stringify(body), "application/json", { "cache-control": "no-store", ...extra });

function cookie(req: IncomingMessage, name: string): string | null {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return null;
}

/** A memo folder id is the folder's own name: no slashes, no dots, nothing outside memoRoot. */
const MEMO_ID = /^[A-Za-z0-9-]{8,120}$/;

export function createWeb(d: WebDeps): Server {
  const now = d.now ?? Date.now;
  const memoRoot = d.memoRoot ?? "memos";
  const domain = new URL(d.origin).host;

  const memoDir = (id: string) => (MEMO_ID.test(id) && existsSync(join(memoRoot, id, "memo.md")) ? join(memoRoot, id) : null);

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? "/", d.origin);
    const path = url.pathname;

    if (req.method === "GET" && path === "/health") return json(res, 200, { ok: true });

    if (req.method === "GET" && path === "/") {
      return send(res, 200, page("Rook", `<h1>Research before the alert.</h1><p class="m">Rook researches new Solana tokens and messages you on Telegram only when every number checks out against its source.</p>${d.botUrl ? `<a class="btn b1" href="${esc(d.botUrl)}">Start on Telegram</a>` : ""}<p class="m" style="font-size:13px">Data by <a href="https://www.coingecko.com/en/api">CoinGecko</a>. Not financial advice.</p>`));
    }

    if (req.method === "GET" && path === "/connect") return send(res, 200, connectPage(d.botUrl));

    const sessionChat = () => {
      const t = cookie(req, SESSION_COOKIE);
      return t ? d.store.sessionChat(sha(t), new Date(now()).toISOString()) : null;
    };

    if (req.method === "GET" && path === "/api/overview") {
      const chat = sessionChat();
      if (chat === null) return json(res, 401, { error: "Sign in with your wallet from Telegram (/connect) to see your overview." });
      return json(res, 200, await buildOverview(chat, { store: d.store, analyze: d.analyze, now }));
    }

    if (req.method === "POST" && path === "/api/logout") {
      const t = cookie(req, SESSION_COOKIE);
      if (t) d.store.deleteSession(sha(t));
      return json(res, 200, { ok: true }, { "set-cookie": `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0` });
    }

    if (req.method === "GET" && path === "/overview") {
      const chat = sessionChat();
      if (chat === null) {
        return send(res, 401, page("Overview", `<h1>Sign in to see your overview</h1><p class="m">Send /connect to the Rook bot on Telegram and sign in with your wallet. You'll come back here.</p>${d.botUrl ? `<a class="btn b1" href="${esc(d.botUrl)}">Open Telegram</a>` : ""}`));
      }
      return send(res, 200, overviewPage(await buildOverview(chat, { store: d.store, analyze: d.analyze, now })));
    }

    if (req.method === "POST" && path === "/api/sign-in") {
      const b = await readJson(req);
      const token = String(b.token ?? "");
      const address = String(b.address ?? "");
      const link = d.store.linkToken(token, new Date(now()).toISOString());
      if ("error" in link) return json(res, 400, { error: "This link has expired. Send /connect to the bot for a new one.", kind: link.error });
      if (!isSolanaAddress(address)) return json(res, 400, { error: "That isn't a Solana wallet address." });
      const nonce = newNonce();
      const issuedAt = new Date(now()).toISOString();
      const expirationTime = new Date(now() + SIGN_IN_TTL_MS).toISOString();
      const message = signInMessage({
        domain,
        address,
        statement: "Link this wallet to Rook on Telegram. Rook will only read public balances. This is not a transaction and costs nothing.",
        nonce,
        issuedAt,
        expirationTime,
      });
      d.store.saveSignIn(nonce, token, address, message, expirationTime);
      return json(res, 200, { message, nonce });
    }

    if (req.method === "POST" && path === "/api/verify") {
      const b = await readJson(req);
      const nonce = String(b.nonce ?? "");
      const row = d.store.signIn(nonce);
      if (!row || row.used) return json(res, 400, { error: "This sign-in was already used. Start again from Telegram.", kind: "used" });
      if (row.expires_at < new Date(now()).toISOString()) return json(res, 400, { error: "The sign-in expired. Send /connect again.", kind: "expired" });
      const link = d.store.linkToken(row.token, new Date(now()).toISOString());
      if ("error" in link) return json(res, 400, { error: "This link has expired. Send /connect to the bot for a new one.", kind: link.error });
      let sig: Buffer;
      try {
        sig = Buffer.from(String(b.signature ?? ""), "base64");
      } catch {
        return json(res, 400, { error: "Invalid signature." });
      }
      // The signature must be over the exact message the server issued, by the address it was issued to.
      if (!verifySignature(row.message, sig, row.address)) return json(res, 401, { error: "The signature didn't match this wallet." });
      d.store.completeSignIn(nonce, row.token, link.chatId, row.address);
      await d.onWalletLinked?.(link.chatId, row.address).catch(() => {});
      // Signing in also opens a web session for the overview. The browser keeps a random token; the server keeps its hash.
      const token = randomBytes(32).toString("base64url");
      d.store.createSession(sha(token), link.chatId, new Date(now() + SESSION_DAYS * 86_400_000).toISOString());
      const secure = d.origin.startsWith("https:") ? "; Secure" : "";
      return json(res, 200, { ok: true, short: `${row.address.slice(0, 4)}…${row.address.slice(-4)}` }, {
        "set-cookie": `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_DAYS * 86_400}${secure}`,
      });
    }

    const memoMatch = path.match(/^\/(memo|proof)\/([^/]+)$/);
    if (req.method === "GET" && memoMatch) {
      const id = decodeURIComponent(memoMatch[2]);
      const dir = memoDir(id);
      if (!dir) return send(res, 404, page("Not found", `<h1>Memo not found</h1><p class="m">It may have been removed, or the link is wrong.</p>`));
      const report = readFileSync(join(dir, "memo.md"), "utf8");
      const evidence = existsSync(join(dir, "evidence.json")) ? readFileSync(join(dir, "evidence.json"), "utf8") : "[]";
      const anchorFile = join(dir, "anchor.json");
      const anchor = existsSync(anchorFile) ? (JSON.parse(readFileSync(anchorFile, "utf8")) as { signature: string; hash: string; rpc: string }) : null;

      if (memoMatch[1] === "memo") {
        const proof = anchor ? ` · <a href="/proof/${encodeURIComponent(basename(dir))}">Verified on Solana ↗</a>` : "";
        // A memo the gate rejected is never presented as a finding.
        const held = report.match(/\*\*Gate: not approved\.\*\*\s*(.*)/);
        const banner = held
          ? `<div class="card bad" role="alert"><b>Held back: this memo failed Rook's own checks</b><p class="m" style="margin:6px 0 0">${esc(held[1])} It was not sent to anyone. Read it as a draft, not a finding.</p></div>`
          : "";
        return send(res, 200, page("Memo", `${banner}<p class="m" style="font-size:14px">Rook memo${held ? "" : proof}</p>${renderMarkdown(report)}`));
      }

      // Proof page: the headline is the result of the check, never assumed.
      const hash = memoHash(report, evidence);
      if (!anchor) return send(res, 200, page("Memo proof", `<div class="card"><h1>Not anchored</h1><p class="m">This memo's fingerprint was not recorded on Solana, so it can't be proven unchanged.</p></div><p class="mono">sha256 ${hash}</p>`));
      let onChain: boolean | null = null;
      if (d.verifyAnchor) {
        try {
          onChain = await Promise.race([d.verifyAnchor(anchor.signature, hash, anchor.rpc), new Promise<null>((r) => setTimeout(() => r(null), 8000))]);
        } catch {
          onChain = null;
        }
      }
      const localMatch = anchor.hash === hash;
      const cluster = anchor.rpc.includes("devnet") ? "devnet" : anchor.rpc.includes("testnet") ? "testnet" : "";
      const tx = `https://explorer.solana.com/tx/${anchor.signature}${cluster ? `?cluster=${cluster}` : ""}`;
      const network = cluster ? `Solana ${cluster} (test network)` : "Solana mainnet";
      const head = !localMatch || onChain === false
        ? `<div class="card bad"><h1>✕ This memo doesn't match its record</h1><p class="m">It may have been edited after it was anchored. Don't rely on it.</p></div>`
        : onChain === true
          ? `<div class="card"><h1>✓ Unchanged since it was anchored</h1><p class="m">We recomputed this memo's fingerprint and it matches the record Rook wrote to ${network}.</p></div>`
          : `<div class="card"><h1>Fingerprint matches; chain not reachable</h1><p class="m">The memo matches its saved fingerprint, but we couldn't reach ${network} to confirm the record just now. Check the transaction yourself below.</p></div>`;
      return send(
        res,
        200,
        page(
          "Memo proof",
          `${head}<div class="card"><span class="k">Recorded on</span><br>${network} · Memo program</div>
<a class="btn b1" href="${esc(tx)}" rel="noopener noreferrer">View transaction ↗</a><a class="btn b2" href="/memo/${encodeURIComponent(basename(dir))}">Read the memo</a>
<details class="card"><summary>Technical details</summary><p class="mono">sha256 ${hash}<br>memo rook:v1:${esc(anchor.hash)}<br>tx ${esc(anchor.signature)}</p><p class="m">Recompute it yourself: <code>rook verify ${esc(dir)}</code></p></details>`,
        ),
      );
    }

    send(res, 404, page("Not found", `<h1>Page not found</h1>`));
  }

  return createServer((req, res) => {
    handle(req, res).catch((e) => {
      if (!res.headersSent) json(res, 400, { error: (e as Error).message === "body too large" ? "Request too large." : "Bad request." });
    });
  });
}
