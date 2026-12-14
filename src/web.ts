import { friendly } from "./ai-guard.js";
import { fileURLToPath } from "node:url";
import { readFileSync as readRelease } from "node:fs";

/** The deployed release: VERSION (written by the deploy, "<commit> <iso time>") next to src/, else ROOK_COMMIT, else "dev". */
const RELEASE = (() => {
  try {
    const [commit, builtAt] = readRelease(fileURLToPath(new URL("../VERSION", import.meta.url)), "utf8").trim().split(/\s+/);
    return { commit, builtAt: builtAt ?? null, repo: "https://github.com/Ultraviolet01/Rook" };
  } catch {
    return { commit: process.env.ROOK_COMMIT ?? "dev", builtAt: null, repo: "https://github.com/Ultraviolet01/Rook" };
  }
})();
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { basename, join } from "node:path";
import { landingPage, memoPage, memoSummary, shell, type MemoSummary } from "./ui.js";
import { appPage, tokenPage } from "./app-ui.js";
import { tokenMarket, type TokenMarket } from "./market.js";
import type { CoinGecko } from "./coingecko.js";
import { memoHash } from "./report.js";
import { isSolanaAddress, newNonce, SIGN_IN_TTL_MS, signInMessage, verifySignature } from "./siws.js";
import { buildOverview, type Overview } from "./overview.js";
import type { Store } from "./store.js";
import { VERDICTS } from "./verdict.js";
import type { Evidence } from "./evidence.js";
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
  verifyAnchor?: (signature: string, hash: string, rpc: string, signer?: string) => Promise<boolean>;
  /** Wallet analytics for the overview (cache it: it prices the whole wallet). */
  analyze?: (owner: string) => Promise<WalletAnalytics>;
  /** Research a token now (the same pipeline as /check): records the run and returns the memo card. */
  /** CoinGecko client for token pages (price, chart, stats). */
  cg?: Pick<CoinGecko, "onchainToken" | "onchainPoolOhlcv">;
  research?: (mint: string, onStep: (step: string) => void, trigger: string) => Promise<{ memoId?: string; verdict: string | null; approved: boolean }>;
  now?: () => number;
}

/** Research the web app asked for: one job per token, shared by everyone who asks. */
interface ResearchJob { status: "running" | "done" | "failed"; steps: string[]; memoId?: string; verdict?: string | null; approved?: boolean; error?: string; at: number }
const RESEARCH_PER_HOUR = 3;
const RESEARCH_FRESH_HOURS = 6;

const SESSION_COOKIE = "rook_session";
/** sign_ins.token value for a web sign-in (no Telegram link token). */
const WEB_TOKEN = "web";
const SESSION_DAYS = 30;
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

import { esc } from "./ui.js";

function page(title: string, body: string, script = "") {
  return shell(title, `<div class="wrap narrow page">${body}</div>`, { script });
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
      "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; connect-src 'self'; img-src 'self' data: https://assets.geckoterminal.com https://coin-images.coingecko.com",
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
  // Memo summaries for alert cards. Memos never change once written, so they're cached by id.
  const summaries = new Map<string, MemoSummary | null>();
  const jobs = new Map<string, ResearchJob>();
  const markets = new Map<string, { at: number; v: Promise<TokenMarket> }>();
  const marketOf = (mint: string) => {
    const hit = markets.get(mint);
    if (hit && now() - hit.at < 60_000) return hit.v;
    const v = tokenMarket(d.cg!, mint);
    markets.set(mint, { at: now(), v });
    v.catch(() => markets.delete(mint));
    if (markets.size > 300) markets.delete(markets.keys().next().value!);
    return v;
  };
  const summaryOf = (id: string): MemoSummary | null => {
    if (summaries.has(id)) return summaries.get(id)!;
    const dir = memoDir(id);
    let v: MemoSummary | null = null;
    if (dir) {
      try {
        const ev = existsSync(join(dir, "evidence.json")) ? (JSON.parse(readFileSync(join(dir, "evidence.json"), "utf8")) as Evidence[]) : [];
        v = memoSummary(readFileSync(join(dir, "memo.md"), "utf8"), ev);
      } catch {
        v = null;
      }
    }
    if (summaries.size > 500) summaries.clear();
    summaries.set(id, v);
    return v;
  };

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? "/", d.origin);
    const path = url.pathname;

    if (req.method === "GET" && path === "/health") return json(res, 200, { ok: true });
    // Which release is running: the git commit baked into the image at deploy time (compare with GitHub main).
    if (req.method === "GET" && path === "/version") return json(res, 200, RELEASE);

    if (req.method === "GET" && path === "/") {
      return send(res, 200, landingPage({ botUrl: d.botUrl }));
    }

    if (req.method === "GET" && path === "/connect") return send(res, 200, connectPage(d.botUrl));

    const sessionChat = () => {
      const t = cookie(req, SESSION_COOKIE);
      return t ? d.store.sessionChat(sha(t), new Date(now()).toISOString()) : null;
    };

    if (req.method === "GET" && path === "/api/overview") {
      const chat = sessionChat();
      if (chat === null) return json(res, 401, { error: "Sign in with your wallet from Telegram (/connect) to see your overview." });
      return json(res, 200, await buildOverview(chat, { store: d.store, analyze: d.analyze, memoSummary: summaryOf, canResearch: Boolean(d.research), now }));
    }

    if (req.method === "POST" && path === "/api/logout") {
      const t = cookie(req, SESSION_COOKIE);
      if (t) d.store.deleteSession(sha(t));
      return json(res, 200, { ok: true }, { "set-cookie": `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0` });
    }

    if (req.method === "GET" && path === "/overview") {
      const chat = sessionChat();
      if (chat === null) return send(res, 200, appPage("connect", null));
      const overview = await buildOverview(chat, { store: d.store, analyze: d.analyze, memoSummary: summaryOf, canResearch: Boolean(d.research), now });
      return send(res, 200, appPage(overview.settings.walletScan === "pending" ? "consent" : "ready", overview));
    }

    // A token's page: price and chart, the user's position, and Rook's research on it.
    const tokenMatch = path.match(/^\/token\/([1-9A-HJ-NP-Za-km-z]{32,44})$/);
    if (req.method === "GET" && tokenMatch) {
      const chat = sessionChat();
      if (chat === null) return send(res, 302, "", "text/plain", { location: "/overview" });
      const mint = tokenMatch[1];
      const address = d.store.wallet(chat);
      const scan = d.store.settings(chat).walletScan;
      const [market, analytics] = await Promise.all([
        d.cg ? marketOf(mint).then((m) => ({ m, e: null }), () => ({ m: null, e: "Couldn't load market data right now." })) : Promise.resolve({ m: null, e: null }),
        address && d.analyze && (scan === undefined || scan === "allowed") ? d.analyze(address).catch(() => null) : Promise.resolve(null),
      ]);
      const last = d.store.latestMemos([mint]).get(mint);
      return send(res, 200, tokenPage({
        mint,
        market: market.m,
        marketError: market.e,
        position: analytics?.holdings.find((h) => h.mint === mint) ?? null,
        memo: last ? { memoId: last.memoId, at: last.at, approved: last.approved, summary: summaryOf(last.memoId) } : null,
        canResearch: Boolean(d.research),
        address,
        trail: d.store.trail(mint),
        from: (["activity", "alerts"] as const).find((f) => f === url.searchParams.get("from")) ?? "portfolio",
      }));
    }

    // Web sign-in (no Telegram): the same Sign in with Solana message, tied to the wallet instead of a chat.
    if (req.method === "POST" && path === "/api/web/sign-in") {
      const b = await readJson(req);
      const address = String(b.address ?? "");
      if (!isSolanaAddress(address)) return json(res, 400, { error: "That isn't a Solana wallet address." });
      const nonce = newNonce();
      const issuedAt = new Date(now()).toISOString();
      const expirationTime = new Date(now() + SIGN_IN_TTL_MS).toISOString();
      const message = signInMessage({
        domain, address, nonce, issuedAt, expirationTime,
        statement: "Sign in to Rook. This proves you own this wallet. It is not a transaction and costs nothing.",
      });
      d.store.saveSignIn(nonce, WEB_TOKEN, address, message, expirationTime);
      return json(res, 200, { message, nonce });
    }

    // Settings → Connect Telegram: a one-time deep link; the bot's /start w_<token> moves this account to that chat.
    if (req.method === "POST" && path === "/api/telegram/connect") {
      const chat = sessionChat();
      if (chat === null) return json(res, 401, { error: "Sign in first." });
      if (!d.botUrl) return json(res, 503, { error: "Telegram isn't set up on this server." });
      if (d.store.isTelegramChat(chat)) return json(res, 200, { connected: true });
      const token = randomBytes(24).toString("base64url");
      d.store.createTelegramLink(token, chat, new Date(now() + 10 * 60_000).toISOString());
      return json(res, 200, { url: `${d.botUrl.replace(/\/$/, "")}?start=w_${token}` });
    }

    // The user's choice about scanning the wallet's holdings. Nothing is read until they allow it.
    if (req.method === "POST" && path === "/api/scan") {
      const chat = sessionChat();
      if (chat === null) return json(res, 401, { error: "Sign in first." });
      const b = await readJson(req);
      const s = d.store.settings(chat);
      s.walletScan = b.allow === true ? "allowed" : "skipped";
      d.store.setSettings(chat, s);
      return json(res, 200, { ok: true, scan: s.walletScan });
    }

    // Settings from the web app's Settings screen.
    if (req.method === "POST" && path === "/api/settings") {
      const chat = sessionChat();
      if (chat === null) return json(res, 401, { error: "Sign in first." });
      const b = await readJson(req);
      const s = d.store.settings(chat);
      if (Array.isArray(b.verdicts)) {
        if (!b.verdicts.every((v: unknown) => (VERDICTS as readonly unknown[]).includes(v))) return json(res, 400, { error: "Unknown verdict." });
        s.verdicts = VERDICTS.filter((v) => (b.verdicts as unknown[]).includes(v));
      }
      if (typeof b.highRiskOnHeld === "boolean") s.highRiskOnHeld = b.highRiskOnHeld;
      if (typeof b.scan === "boolean") s.walletScan = b.scan ? "allowed" : "skipped";
      if (typeof b.watchHoldings === "boolean") {
        if (b.watchHoldings && !d.store.isTelegramChat(chat)) return json(res, 400, { error: "Connect Telegram first to watch your holdings." });
        s.watchHoldings = b.watchHoldings && s.walletScan !== "skipped";
      }
      d.store.setSettings(chat, s);
      if (!s.watchHoldings) d.store.clearHoldingWatches(chat);
      return json(res, 200, { ok: true, settings: s });
    }

    // Research a token from the app. Costs real money per memo, so: signed in, rate-limited per account,
    // a fresh memo (under 6h old) is reused, and two people asking about one token share one job.
    const researchMatch = path.match(/^\/api\/research(?:\/([1-9A-HJ-NP-Za-km-z]{32,44}))?$/);
    if (researchMatch) {
      const chat = sessionChat();
      if (chat === null) return json(res, 401, { error: "Sign in first." });
      if (req.method === "GET" && researchMatch[1]) {
        const job = jobs.get(researchMatch[1]);
        return job ? json(res, 200, job) : json(res, 404, { error: "No research running for this token." });
      }
      if (req.method === "POST" && !researchMatch[1]) {
        if (!d.research) return json(res, 503, { error: "Research isn't available on this server." });
        const b = await readJson(req);
        const mint = String(b.mint ?? "");
        if (!isSolanaAddress(mint)) return json(res, 400, { error: "That isn't a Solana token address." });
        const running = jobs.get(mint);
        if (running && (running.status === "running" || now() - running.at < 10 * 60_000)) return json(res, 200, { mint, ...running });
        const recent = d.store.latestMemos([mint]).get(mint);
        if (recent && now() - Date.parse(recent.at) < RESEARCH_FRESH_HOURS * 3_600_000)
          return json(res, 200, { mint, status: "done", steps: [], memoId: recent.memoId, verdict: recent.verdict, approved: recent.approved, reused: true });
        const trigger = `web:${chat}`;
        if (d.store.webResearchCount(new Date(now() - 3_600_000).toISOString(), trigger) >= RESEARCH_PER_HOUR)
          return json(res, 429, { error: `You can ask Rook for ${RESEARCH_PER_HOUR} memos an hour. Try again a little later.` });
        const job: ResearchJob = { status: "running", steps: ["Starting research"], at: now() };
        jobs.set(mint, job);
        d.research(mint, (step) => job.steps.push(step), trigger)
          .then((c) => Object.assign(job, { status: "done", memoId: c.memoId, verdict: c.verdict, approved: c.approved, at: now() }))
          .catch((e) => Object.assign(job, { status: "failed", error: friendly(e) || `Research didn't finish: ${(e as Error).message}`.slice(0, 200), at: now() }));
        return json(res, 202, { mint, ...job });
      }
      return json(res, 405, { error: "Method not allowed." });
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
      let sig: Buffer;
      try {
        sig = Buffer.from(String(b.signature ?? ""), "base64");
      } catch {
        return json(res, 400, { error: "Invalid signature." });
      }
      // The signature must be over the exact message the server issued, by the address it was issued to.
      if (!verifySignature(row.message, sig, row.address)) return json(res, 401, { error: "The signature didn't match this wallet." });
      const secure = d.origin.startsWith("https:") ? "; Secure" : "";
      if (row.token === WEB_TOKEN) {
        d.store.useSignIn(nonce);
        const chat = d.store.accountForWallet(row.address, new Date(now()).toISOString());
        const token = randomBytes(32).toString("base64url");
        d.store.createSession(sha(token), chat, new Date(now() + SESSION_DAYS * 86_400_000).toISOString());
        return json(res, 200, { ok: true, short: `${row.address.slice(0, 4)}…${row.address.slice(-4)}`, scan: d.store.settings(chat).walletScan ?? "allowed" }, {
          "set-cookie": `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_DAYS * 86_400}${secure}`,
        });
      }
      const link = d.store.linkToken(row.token, new Date(now()).toISOString());
      if ("error" in link) return json(res, 400, { error: "This link has expired. Send /connect to the bot for a new one.", kind: link.error });
      d.store.completeSignIn(nonce, row.token, link.chatId, row.address);
      await d.onWalletLinked?.(link.chatId, row.address).catch(() => {});
      // Signing in also opens a web session for the overview. The browser keeps a random token; the server keeps its hash.
      const token = randomBytes(32).toString("base64url");
      d.store.createSession(sha(token), link.chatId, new Date(now() + SESSION_DAYS * 86_400_000).toISOString());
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
      const anchor = existsSync(anchorFile) ? (JSON.parse(readFileSync(anchorFile, "utf8")) as { signature: string; hash: string; rpc: string; signer?: string }) : null;

      if (memoMatch[1] === "memo") {
        let items: Evidence[] = [];
        try { items = JSON.parse(evidence) as Evidence[]; } catch { /* render without facts */ }
        const mint = d.store.runByMemoId(basename(dir))?.mint ?? basename(dir).match(/^([1-9A-HJ-NP-Za-km-z]{32,44})-/)?.[1] ?? null;
        return send(res, 200, memoPage({ id: basename(dir), mint, report, evidence: items, anchored: Boolean(anchor), botUrl: d.botUrl }));
      }

      // Proof page: the headline is the result of the check, never assumed.
      const hash = memoHash(report, evidence);
      if (!anchor) return send(res, 200, page("Memo proof", `<div class="card"><h1>Not anchored</h1><p class="m">This memo's fingerprint was not recorded on Solana, so it can't be proven unchanged.</p></div><p class="mono">sha256 ${hash}</p>`));
      let onChain: boolean | null = null;
      if (d.verifyAnchor) {
        try {
          onChain = await Promise.race([d.verifyAnchor(anchor.signature, hash, anchor.rpc, anchor.signer), new Promise<null>((r) => setTimeout(() => r(null), 8000))]);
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
