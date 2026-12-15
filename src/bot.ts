import { friendly } from "./ai-guard.js";
import { WSOL_MINT } from "./solana.js";
import { randomBytes } from "node:crypto";
import type { MemoResult } from "./agent.js";
import type { EvidenceLedger } from "./evidence.js";
import { type ChatSettings, type Store } from "./store.js";
import { renderPortfolio, type WalletAnalytics } from "./wallet.js";
import { esc, type Keyboard, type TelegramApi, type TgCallback, type TgMessage, type TgUpdate } from "./telegram.js";
import { alertBlockers, calledLine, runChecks, securityFacts, summarizeChecks, valuationAtCall, VERDICTS, type CallValuation, type Check, type Verdict } from "./verdict.js";

export const VERDICT_ICON: Record<Verdict, string> = {
  "Strong early signals": "▲",
  "Worth watching": "●",
  "Interesting but wait": "◐",
  "High risk": "✕",
};

/** A finished, gated research run, reduced to what a Telegram card needs. */
export interface MemoCard {
  mint: string;
  symbol: string;
  verdict: Verdict | null;
  approved: boolean;
  gateReasons: string[];
  checks: Check[];
  summary: string;
  liquidityUsd: number | null;
  asOf: string;
  sources: { id: string; source: string }[];
  /** Token supply read on-chain, for "you hold x% of supply". */
  supply: number | null;
  /** Saved memo folder name; the web app serves it at /memo/<memoId>. */
  memoId?: string;
  /** Set when the memo hash was anchored on Solana. */
  anchored?: boolean;
  memoUrl?: string;
  /** Explorer link to the transaction holding this card's fingerprint. */
  proofUrl?: string;
  /** Sent while AI research was paused: the verdict comes from Rook's own checks and there is no AI memo. */
  memoPending?: boolean;
  /** Market cap (or FDV when no market cap is available) when Rook made this call. */
  calledAt?: CallValuation | null;
}

/** The connected wallet's position in a token, read from chain at alert time. */
export interface Holding {
  amount: number;
  pctOfSupply: number | null;
}

export function toCard(mint: string, r: MemoResult, memoId?: string): MemoCard {
  const mintAcc = r.ledger.all().filter((e) => e.tool === "solana_mint_account").at(-1)?.data as { supply?: number } | undefined;
  const token = r.ledger.all().filter((e) => e.tool === "onchain_token").at(-1)?.data as { symbol?: string } | undefined;
  const verdictLine = r.memo.match(/\*\*Verdict:?\*\*:?\s*(.+)/i)?.[1] ?? "";
  const summary = r.gate.verdict ? verdictLine.slice(r.gate.verdict.length).replace(/^[\s.:—–-]+/, "").trim() : verdictLine.trim();
  const times = r.ledger.all().map((e) => e.fetchedAt).sort();
  return {
    mint,
    symbol: token?.symbol ? `$${token.symbol.toUpperCase()}` : `${mint.slice(0, 4)}…${mint.slice(-4)}`,
    verdict: r.gate.verdict,
    approved: r.gate.approved,
    gateReasons: r.gate.reasons,
    checks: runChecks(r.ledger),
    summary,
    liquidityUsd: securityFacts(r.ledger).liquidityUsd,
    asOf: times.at(-1) ?? new Date().toISOString(),
    sources: r.ledger.all().map((e) => ({ id: e.id, source: e.source })),
    supply: typeof mintAcc?.supply === "number" ? mintAcc.supply : null,
    memoId,
    calledAt: valuationAtCall(r.ledger, mint),
  };
}

/** Verdict for a token that passed every safety check while AI research is paused. Only the AI can call a token "Strong early signals". */
export const NO_MEMO_VERDICT: Verdict = "Worth watching";
export const NO_MEMO_SUMMARY = "Passed every safety check. Sent while Rook's AI research was paused, so there's no AI memo for this alert.";

/**
 * An alert card built from the pre-screen's evidence alone, for when Claude can't take requests (credit ran out,
 * rate limit). It is approved only when no alert blocker applies, the same rule the gate uses for "Worth watching".
 */
export function checksCard(mint: string, ledger: EvidenceLedger, symbol?: string | null): MemoCard {
  const mintAcc = ledger.all().filter((e) => e.tool === "solana_mint_account").at(-1)?.data as { supply?: number } | undefined;
  const token = ledger.all().filter((e) => e.tool === "onchain_token").at(-1)?.data as { symbol?: string } | undefined;
  const sym = (token?.symbol ?? symbol ?? "").replace(/^\$/, "");
  const times = ledger.all().map((e) => e.fetchedAt).sort();
  const blockers = alertBlockers(ledger);
  return {
    mint,
    symbol: sym ? `$${sym.toUpperCase()}` : `${mint.slice(0, 4)}…${mint.slice(-4)}`,
    verdict: NO_MEMO_VERDICT,
    approved: blockers.length === 0,
    gateReasons: blockers.map((b) => b.detail),
    checks: runChecks(ledger),
    summary: NO_MEMO_SUMMARY,
    liquidityUsd: securityFacts(ledger).liquidityUsd,
    asOf: times.at(-1) ?? new Date().toISOString(),
    sources: ledger.all().map((e) => ({ id: e.id, source: e.source })),
    supply: typeof mintAcc?.supply === "number" ? mintAcc.supply : null,
    memoPending: true,
    calledAt: valuationAtCall(ledger, mint),
  };
}

const hhmm = (iso: string) => `${iso.slice(11, 16)} UTC`;
const short = (mint: string) => `${mint.slice(0, 4)}…${mint.slice(-4)}`;

/** Links every Solana trader expects next to a token. */
export function marketLinks(mint: string): Keyboard[number] {
  return [
    { text: "DexScreener ↗", url: `https://dexscreener.com/solana/${mint}` },
    { text: "Birdeye ↗", url: `https://birdeye.so/token/${mint}?chain=solana` },
    { text: "Solscan ↗", url: `https://solscan.io/token/${mint}` },
  ];
}

/** The memo card: verdict, check count, short reason, freshness, attribution, buttons. Evidence ids stay out of chat. */
export function renderCard(c: MemoCard, o: { watching?: boolean; holding?: Holding | null } = {}): { html: string; keyboard: Keyboard } {
  const head = c.verdict ? `${VERDICT_ICON[c.verdict]} ${c.verdict}` : "No verdict";
  const lines = [`<b>${esc(c.symbol)} · ${esc(head)}</b>`, esc(summarizeChecks(c.checks))];
  if (c.calledAt) lines.push(`💰 ${esc(calledLine(c.calledAt))}`);
  if (o.holding && o.holding.amount > 0) {
    const pct = o.holding.pctOfSupply !== null ? ` (${o.holding.pctOfSupply}% of supply)` : "";
    lines.push(`👛 <b>You hold ${o.holding.amount.toLocaleString("en-US", { maximumFractionDigits: 2 })}${pct}</b>`);
  }
  if (c.summary) lines.push("", esc(c.summary));
  // Holder concentration is always shown, so the supply left out as pools or curves, and the unclassified supply, are visible.
  const flagged = c.checks.filter((k) => k.status !== "pass" || (k.id === "holders" && k.detail.includes("excluded as pools")));
  if (flagged.length) {
    lines.push("");
    for (const k of flagged) {
      // Unknown holder concentration is allowed for "Worth watching", so the card says plainly what isn't known.
      if (k.id === "holders" && k.status === "unknown") {
        lines.push("? Holder concentration: Unknown", `Reason: ${esc(k.detail.charAt(0).toUpperCase() + k.detail.slice(1))}`, "Confidence: Limited", "Strong signal verification: Not established");
      } else lines.push(`${k.status === "pass" ? "✓" : k.status === "unknown" ? "?" : k.status === "fail" ? "✕" : "!"} ${esc(k.detail)}`);
    }
  }
  const trust = c.memoPending ? `⏳ Checked by Rook's safety rules${c.anchored ? " · checks recorded on Solana" : ""} · AI memo pending` : `✓ Every figure matches its source${c.anchored ? " · fingerprint recorded on Solana" : ""}`;
  lines.push("", trust, `<i>Data as of ${hhmm(c.asOf)} · Data by CoinGecko</i>`);

  const row1: Keyboard[number] = [];
  if (c.memoUrl) row1.push({ text: "Open memo", url: c.memoUrl });
  row1.push(o.watching ? { text: "Stop watching", callback_data: `u:${c.mint}` } : { text: "👁 Watch", callback_data: `w:${c.mint}` });
  const row2: Keyboard[number] = [{ text: `Sources (${c.sources.length})`, callback_data: `src:${c.mint}` }, { text: "Mute", callback_data: `m:${c.mint}` }];
  if (c.proofUrl) row2.push({ text: "Proof on Solana ↗", url: c.proofUrl });
  const keyboard: Keyboard = [row1, row2, marketLinks(c.mint)];
  if (c.verdict !== "High risk") keyboard.push([{ text: "Swap on Jupiter ↗", url: `https://jup.ag/swap/SOL-${c.mint}` }]);
  return { html: lines.join("\n"), keyboard };
}

/** Shown instead of a memo when the gate rejects it. Nothing unverified is presented as a finding. */
export function renderHeldBack(c: MemoCard): string {
  return [
    `<b>${esc(c.symbol)} · memo held back</b>`,
    "Rook researched it, but the result failed its own checks, so it isn't shown as a finding:",
    ...c.gateReasons.map((r) => `• ${esc(r)}`),
    "",
    "Try /check again later.",
  ].join("\n");
}

export const START_TEXT = [
  "I'm <b>Rook</b>. I research new Solana launches and older tokens that start gaining traction, and message you only when every number checks out against its source.",
  "",
  "Connect a wallet so I can flag tokens you hold. I'll only ask you to sign a message, never a transaction.",
].join("\n");

export function defaultsText(s: ChatSettings) {
  const v = s.verdicts.map((x) => `${VERDICT_ICON[x as Verdict] ?? ""} ${x}`).join(" and ");
  return [
    `Alerts are on for ${v}${s.highRiskOnHeld ? ", plus ✕ High risk on tokens you hold or watch" : ""}. Max ${s.maxPerHour} an hour${s.quiet ? `, quiet ${s.quiet[0]}:00–${s.quiet[1]}:00 UTC` : ""}.`,
    "",
    "/settings to change · /check &lt;CA&gt; to research any token · /watchlist",
  ].join("\n");
}

/** Every command with what it does. Also registered as Telegram's "/" menu. */
export const COMMANDS: [string, string, string][] = [
  ["start", "", "show this list"],
  ["check", " &lt;CA&gt;", "research a token by its contract address (CA)"],
  ["watch", " &lt;CA&gt;", "watch a token: alerts if its liquidity drains"],
  ["unwatch", " &lt;CA&gt;", "stop watching a token"],
  ["watchlist", "", "the tokens you're watching"],
  ["portfolio", "", "your linked wallet: value, profit, 24h change, risk"],
  ["settings", "", "choose which verdicts alert you"],
  ["quiet", " &lt;start&gt; &lt;end&gt;", "quiet hours in UTC, or /quiet off"],
  ["unlink", "", "disconnect this chat from your Rook account"],
  ["help", "", "show this list again"],
];

export const HELP_TEXT = ["<b>Rook commands</b>", ...COMMANDS.map(([c, a, d]) => `/${c}${a} — ${d}`)].join("\n");

const SOL_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export interface BotDeps {
  api: TelegramApi;
  store: Store;
  /** Run a full research pass on a mint (the same agent and gate the scout uses). */
  research: (mint: string, onStep?: (step: string) => void) => Promise<MemoCard>;
  /** Current liquidity for a mint, for drain checks on watched tokens. */
  liquidity?: (mint: string) => Promise<number | null>;
  /** A wallet's balance of a token, read on-chain. */
  holding?: (owner: string, mint: string) => Promise<number>;
  /** Wallet analytics for /portfolio. */
  analyze?: (owner: string) => Promise<WalletAnalytics>;
  /** Base URL of the web app; when set, cards link to <base>/memo/<id> and /connect links to <base>/connect. */
  webUrl?: string;
  now?: () => number;
  log?: (line: string) => void;
}

/** Fraction of liquidity lost that triggers a drain alert. */
export const DRAIN_PCT = 30;

export function drainPct(before: number | null, after: number | null): number | null {
  if (before === null || after === null || before <= 0) return null;
  return Math.round(((before - after) / before) * 1000) / 10;
}

/** Holdings watching: the top 10 tokens worth $10+; stablecoins are skipped. */
export const HOLDING_WATCH_MAX = 10;
export const HOLDING_WATCH_MIN_USD = 10;
const STABLES = new Set(["EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB"]);

export function inQuietHours(s: ChatSettings, nowMs: number): boolean {
  if (!s.quiet) return false;
  const h = new Date(nowMs).getUTCHours();
  const [a, b] = s.quiet;
  return a <= b ? h >= a && h < b : h >= a || h < b;
}

export class Bot {
  private readonly now: () => number;
  private readonly log: (l: string) => void;
  /** Latest card per mint, so Watch, Sources and Mute buttons work without re-running research. */
  private readonly cards = new Map<string, MemoCard>();
  private readonly inflight = new Set<string>();

  constructor(private readonly d: BotDeps) {
    this.now = d.now ?? Date.now;
    this.log = d.log ?? (() => {});
  }

  private iso() {
    return new Date(this.now()).toISOString();
  }

  private base() {
    return this.d.webUrl?.replace(/\/$/, "");
  }

  private memoUrl(c: MemoCard) {
    return this.base() && c.memoId ? `${this.base()}/memo/${encodeURIComponent(c.memoId)}` : undefined;
  }

  /** One-time, 10-minute link that ties a wallet sign-in to this chat. The chat id is never in the URL. */
  connectUrl(chat: number): string | undefined {
    if (!this.base()) return undefined;
    const token = randomBytes(18).toString("base64url");
    this.d.store.addChat(chat, this.iso());
    this.d.store.createLinkToken(token, chat, new Date(this.now() + 10 * 60_000).toISOString());
    return `${this.base()}/connect?t=${token}`;
  }

  private async holdingFor(chat: number, c: MemoCard): Promise<Holding | null> {
    const wallet = this.d.store.wallet(chat);
    if (!wallet || !this.d.holding) return null;
    try {
      const amount = await this.d.holding(wallet, c.mint);
      return { amount, pctOfSupply: c.supply && c.supply > 0 ? Math.round((amount / c.supply) * 10_000) / 100 : null };
    } catch (e) {
      this.log(`holding for ${chat} failed: ${(e as Error).message}`);
      return null;
    }
  }

  /** Called by the web app once a wallet has signed in. */
  async walletLinked(chat: number, address: string) {
    await this.d.api.send(chat, `👛 Wallet ${esc(short(address))} linked. I'll tell you when a token you hold gets a High risk verdict.

Rook only reads your public balances. /unlink removes it.`);
  }

  async handle(u: TgUpdate) {
    if (u.message?.text) await this.onMessage(u.message);
    else if (u.callback_query) await this.onCallback(u.callback_query);
  }

  private async onMessage(m: TgMessage) {
    const chat = m.chat.id;
    const [rawCmd, ...args] = (m.text ?? "").trim().split(/\s+/);
    const cmd = rawCmd.toLowerCase().replace(/@\w+$/, "");
    const { api, store } = this.d;

    // The bot works only for chats linked from the website (Settings → Connect Telegram).
    if (!(cmd === "/start" && args[0]?.startsWith("w_")) && !store.wallet(chat)) return this.sendToSite(chat);

    switch (cmd) {
      case "/start": {
        // Opened from the web app's "Connect Telegram": move that account here.
        if (args[0]?.startsWith("w_")) {
          const r = store.connectTelegram(args[0].slice(2), chat, this.iso());
          if ("ok" in r) {
            await api.send(chat, `✓ <b>Telegram connected.</b>${r.wallet ? ` Wallet ${esc(short(r.wallet))} and your watchlist are linked here.` : ""} Rook will send alerts to this chat.`);
            await api.send(chat, HELP_TEXT);
            return void (await api.send(chat, defaultsText(store.settings(chat))));
          }
          await api.send(chat, r.error === "expired" ? "That link expired. Press Connect Telegram in the app's settings again." : "That link was already used or isn't valid. Press Connect Telegram in the app's settings again.");
          return;
        }
        await api.send(chat, HELP_TEXT);
        await api.send(chat, defaultsText(store.settings(chat)));
        return;
      }
      case "/help":
        return void (await api.send(chat, HELP_TEXT));
      case "/check":
        return this.check(chat, args[0], m.message_id);
      case "/watch":
        return this.watchCmd(chat, args[0]);
      case "/unwatch": {
        if (!args[0]) return void (await api.send(chat, "Send /unwatch followed by the token's contract address (CA)."));
        const ok = store.unwatch(chat, args[0]);
        return void (await api.send(chat, ok ? `Stopped watching ${esc(short(args[0]))}.` : "You weren't watching that token."));
      }
      case "/watchlist":
        return this.watchlist(chat);
      case "/settings":
        store.addChat(chat, this.iso());
        return void (await api.send(chat, this.settingsText(chat), { keyboard: this.settingsKeyboard(chat) }));
      case "/quiet":
        return this.quiet(chat, args);
      case "/portfolio":
        return this.portfolio(chat);
      case "/unlink":
        store.unlinkWallet(chat);
        store.clearHoldingWatches(chat);
        return void (await api.send(chat, `Disconnected. This chat is no longer linked to your Rook account and won't get alerts. To use the bot again, tap Connect Telegram in Settings on ${esc(this.siteUrl() ?? "the Rook website")}.`));
      default:
        if (SOL_ADDRESS.test(cmd.replace(/^\//, ""))) return this.check(chat, cmd.replace(/^\//, ""), m.message_id);
        if (cmd.startsWith("/")) return void (await api.send(chat, `I don't know that command.\n\n${HELP_TEXT}`));
    }
  }

  private siteUrl(): string | undefined {
    const w = this.d.webUrl?.replace(/\/$/, "");
    return w ? `${w}/overview` : undefined;
  }

  /** Chats that weren't linked from the website get pointed there. */
  private async sendToSite(chat: number) {
    const url = this.siteUrl();
    const text = [
      "I'm <b>Rook</b>. I research new Solana launches and older tokens that start gaining traction, and message you only when every number checks out against its source.",
      "",
      "Rook starts on the website:",
      "1. Connect your Solana wallet (you only sign a message, never a transaction).",
      "2. In <b>Settings</b>, tap <b>Connect Telegram</b>. It brings you back here, linked.",
      ...(url ? ["", `👉 ${esc(url)}`] : []),
    ].join("\n");
    await this.d.api.send(chat, text, url ? { keyboard: [[{ text: "Open Rook", url }]] } : undefined);
  }

  private connectText(chat: number) {
    const url = this.connectUrl(chat);
    return url
      ? `Open this link to connect your wallet. You'll only sign a message, never a transaction. The link works once, for 10 minutes.\n${esc(url)}`
      : "Wallet connect isn't set up on this server (ROOK_WEB_URL is empty). Rook still works without a wallet: alerts, /check and /watch.";
  }

  /** /check: one message that is edited from "researching" into the memo card. */
  async check(chat: number, mint: string | undefined, replyTo?: number) {
    const { api } = this.d;
    if (!mint) return void (await api.send(chat, "Send /check followed by the token's contract address (CA)."));
    if (!SOL_ADDRESS.test(mint)) {
      return void (await api.send(chat, "That doesn't look like a Solana address. Check it, or copy the token's contract address (CA) from CoinGecko or Solscan.", { replyTo }));
    }
    if (this.inflight.has(mint)) return void (await api.send(chat, `Already researching ${esc(short(mint))}. The memo will arrive here.`, { replyTo }));

    this.inflight.add(mint);
    const steps: string[] = [];
    const progress = () => [`🔎 Researching ${esc(short(mint))}, usually under a minute`, ...steps.map((s) => `✓ ${esc(s)}`)].join("\n");
    const msgId = await api.send(chat, progress(), { replyTo });
    let lastEdit = 0;
    try {
      const card = await this.d.research(mint, (step) => {
        steps.push(step);
        // Telegram rate-limits edits; update at most every 3 seconds.
        if (this.now() - lastEdit > 3000) {
          lastEdit = this.now();
          api.edit(chat, msgId, progress()).catch(() => {});
        }
      });
      card.memoUrl ??= this.memoUrl(card);
      this.cards.set(mint, card);
      if (!card.approved) return void (await api.edit(chat, msgId, renderHeldBack(card)));
      const watching = this.d.store.watches(chat).some((w) => w.mint === mint);
      const { html, keyboard } = renderCard(card, { watching, holding: await this.holdingFor(chat, card) });
      await api.edit(chat, msgId, html, { keyboard });
    } catch (e) {
      this.log(`check ${mint} failed: ${(e as Error).message}`);
      const paused = friendly(e, esc(short(mint)));
      if (paused) return void (await api.edit(chat, msgId, paused));
      await api.edit(chat, msgId, `I couldn't finish researching ${esc(short(mint))}: the data source didn't answer. Nothing is shown until it can be checked. Try again in a few minutes.`);
    } finally {
      this.inflight.delete(mint);
    }
  }

  private async portfolio(chat: number) {
    const { api, store } = this.d;
    const wallet = store.wallet(chat);
    if (!wallet) return void (await api.send(chat, "No wallet linked yet. Send /connect to link one; Rook only reads public balances."));
    if (!this.d.analyze) return void (await api.send(chat, "Wallet analytics aren't available on this server."));
    const msgId = await api.send(chat, "📊 Reading your wallet…");
    try {
      const a = await this.d.analyze(wallet);
      const keyboard: Keyboard = this.base() ? [[{ text: "Open overview", url: `${this.base()}/overview` }]] : [];
      await api.edit(chat, msgId, renderPortfolio(a, esc), keyboard.length ? { keyboard } : undefined);
    } catch (e) {
      this.log(`portfolio for ${chat} failed: ${(e as Error).message}`);
      await api.edit(chat, msgId, "I couldn't read your wallet right now: Solana or CoinGecko didn't answer. Try again in a minute.");
    }
  }

  private async watchCmd(chat: number, mint: string | undefined) {
    if (!mint || !SOL_ADDRESS.test(mint)) return void (await this.d.api.send(chat, "Send /watch followed by the token's contract address (CA)."));
    this.addWatch(chat, mint);
    await this.d.api.send(chat, `Watching ${esc(this.cards.get(mint)?.symbol ?? short(mint))}. I'll tell you if its verdict changes or its liquidity drains.`);
  }

  private addWatch(chat: number, mint: string) {
    this.d.store.addChat(chat, this.iso());
    const c = this.cards.get(mint);
    this.d.store.watch(chat, mint, c?.symbol ?? null, this.iso(), c?.verdict ?? null, c?.liquidityUsd ?? null);
  }

  private async watchlist(chat: number) {
    const rows = this.d.store.watches(chat);
    if (!rows.length) return void (await this.d.api.send(chat, "You're not watching anything yet. Tap 👁 Watch on any memo, or send /watch &lt;CA&gt;."));
    // Most urgent first: High risk, then everything else by most recent change.
    const rank = (v: string | null) => (v === "High risk" ? 0 : 1);
    rows.sort((a, b) => rank(a.last_verdict) - rank(b.last_verdict) || (b.last_checked ?? "").localeCompare(a.last_checked ?? ""));
    const lines = rows.map((w) => {
      const v = w.last_verdict as Verdict | null;
      return `${esc(w.symbol ?? short(w.mint))}${w.via_holdings ? " 👛" : ""} · ${v ? `${VERDICT_ICON[v]} ${v}` : "not researched yet"}`;
    });
    await this.d.api.send(chat, [`<b>Watching ${rows.length}</b>`, ...lines].join("\n"), {
      keyboard: rows.map((w) => [{ text: `Stop watching ${w.symbol ?? short(w.mint)}`, callback_data: `u:${w.mint}` }]),
    });
  }

  private settingsText(chat: number) {
    const s = this.d.store.settings(chat);
    return [
      "<b>Settings</b>",
      `Quiet hours: ${s.quiet ? `${s.quiet[0]}:00–${s.quiet[1]}:00 UTC` : "off"} (/quiet 23 7 or /quiet off)`,
      `Max alerts per hour: ${s.maxPerHour}`,
      "Tap to switch alerts on or off:",
    ].join("\n");
  }

  private settingsKeyboard(chat: number): Keyboard {
    const s = this.d.store.settings(chat);
    const mark = (on: boolean) => (on ? "✅" : "⬜️");
    return [
      ...VERDICTS.filter((v) => v !== "High risk").map((v, i) => [{ text: `${mark(s.verdicts.includes(v))} ${VERDICT_ICON[v]} ${v}`, callback_data: `s:v${i}` }]),
      [{ text: `${mark(s.verdicts.includes("High risk"))} ✕ High risk on new tokens`, callback_data: "s:v3" }],
      [{ text: `${mark(s.highRiskOnHeld)} ✕ High risk on tokens I watch`, callback_data: "s:held" }],
      [{ text: `${mark(s.drainAlerts)} Liquidity drain on watched tokens`, callback_data: "s:drain" }],
      [{ text: `${mark(s.watchHoldings)} Watch my wallet's holdings (needs /connect)`, callback_data: "s:hold" }],
    ];
  }

  private async quiet(chat: number, args: string[]) {
    const { store, api } = this.d;
    store.addChat(chat, this.iso());
    const s = store.settings(chat);
    if (args[0] === "off") s.quiet = null;
    else {
      const [a, b] = args.map(Number);
      if (![a, b].every((x) => Number.isInteger(x) && x >= 0 && x <= 23) || a === b) {
        return void (await api.send(chat, "Send /quiet followed by start and end hours in UTC, e.g. /quiet 23 7, or /quiet off."));
      }
      s.quiet = [a, b];
    }
    store.setSettings(chat, s);
    await api.send(chat, s.quiet ? `Quiet hours set: ${s.quiet[0]}:00–${s.quiet[1]}:00 UTC.` : "Quiet hours off.");
  }

  private async onCallback(q: TgCallback) {
    const chat = q.message?.chat.id ?? q.from.id;
    const data = q.data ?? "";
    const colon = data.indexOf(":");
    const kind = colon < 0 ? data : data.slice(0, colon);
    const arg = colon < 0 ? "" : data.slice(colon + 1);
    const { api, store } = this.d;

    if (!store.wallet(chat)) {
      await api.answer(q.id);
      return this.sendToSite(chat);
    }
    switch (kind) {
      case "w": {
        this.addWatch(chat, arg);
        await api.answer(q.id, "Watching. I'll tell you if it changes.");
        return this.refreshCard(chat, q.message, arg);
      }
      case "u": {
        store.unwatch(chat, arg);
        await api.answer(q.id, "Stopped watching.");
        return this.refreshCard(chat, q.message, arg);
      }
      case "m": {
        store.addChat(chat, this.iso());
        store.mute(chat, arg);
        return void (await api.answer(q.id, "Muted. You won't get alerts for this token."));
      }
      case "rc": {
        await api.answer(q.id, "Researching…");
        return this.check(chat, arg);
      }
      case "src": {
        await api.answer(q.id);
        const c = this.cards.get(arg);
        if (!c) return void (await api.send(chat, "Those sources have expired. Send /check again for a fresh memo."));
        return void (await api.send(chat, [`<b>Sources for ${esc(c.symbol)}</b>`, ...c.sources.map((s) => `${s.id} · ${esc(s.source)}`)].join("\n")));
      }
      case "s": {
        store.addChat(chat, this.iso());
        const s = store.settings(chat);
        if (arg === "held") s.highRiskOnHeld = !s.highRiskOnHeld;
        else if (arg === "drain") s.drainAlerts = !s.drainAlerts;
        else if (arg === "hold") {
          s.watchHoldings = !s.watchHoldings;
          if (!s.watchHoldings) store.clearHoldingWatches(chat);
          else if (!store.wallet(chat)) await api.send(chat, "Holdings watching is on, but no wallet is linked yet. Send /connect to link one; nothing is read until you do.");
        }
        else if (/^v[0-3]$/.test(arg)) {
          const v = VERDICTS[Number(arg[1])];
          s.verdicts = s.verdicts.includes(v) ? s.verdicts.filter((x) => x !== v) : [...s.verdicts, v];
        }
        store.setSettings(chat, s);
        await api.answer(q.id, "Saved");
        if (q.message) await api.edit(chat, q.message.message_id, this.settingsText(chat), { keyboard: this.settingsKeyboard(chat) });
        return;
      }
      default:
        await api.answer(q.id);
    }
  }

  private async refreshCard(chat: number, msg: TgMessage | undefined, mint: string) {
    const c = this.cards.get(mint);
    if (!msg || !c || !c.approved) return;
    const watching = this.d.store.watches(chat).some((w) => w.mint === mint);
    const { html, keyboard } = renderCard(c, { watching });
    await this.d.api.edit(chat, msg.message_id, html, { keyboard });
  }

  /** Can this chat receive another alert right now? Quiet hours and the hourly cap apply to every alert. */
  private canAlert(chat: number, s: ChatSettings) {
    if (inQuietHours(s, this.now())) return false;
    return this.d.store.alertsSince(chat, new Date(this.now() - 3_600_000).toISOString()) < s.maxPerHour;
  }

  /** Called by the scout after each gated research run. Only approved memos reach anyone. */
  async broadcast(card: MemoCard): Promise<number> {
    if (!card.approved || !card.verdict) return 0;
    card.memoUrl ??= this.memoUrl(card);
    this.cards.set(card.mint, card);
    let sent = 0;
    for (const chat of this.d.store.chatIds()) {
      const s = this.d.store.settings(chat);
      const watching = this.d.store.watches(chat).some((w) => w.mint === card.mint);
      if (this.d.store.isMuted(chat, card.mint)) continue;
      // Balances are read only when they can change the decision or the card.
      const holding = s.verdicts.includes(card.verdict) || card.verdict === "High risk" ? await this.holdingFor(chat, card) : null;
      const held = Boolean(holding && holding.amount > 0);
      const wanted = s.verdicts.includes(card.verdict) || ((watching || held) && card.verdict === "High risk" && s.highRiskOnHeld);
      if (!wanted || !this.canAlert(chat, s)) continue;
      const { html, keyboard } = renderCard(card, { watching, holding });
      try {
        await this.d.api.send(chat, html, { keyboard });
        this.d.store.logAlert(chat, card.mint, "memo", this.iso());
        sent++;
      } catch (e) {
        this.log(`alert to ${chat} failed: ${(e as Error).message}`);
      }
      if (watching) this.d.store.updateWatch(chat, card.mint, { verdict: card.verdict, liquidity: card.liquidityUsd, at: this.iso() });
    }
    return sent;
  }

  /** For chats that opted in, mirror the linked wallet's top holdings (by value) into the watchlist. */
  async syncHoldings(): Promise<void> {
    if (!this.d.analyze) return;
    for (const { chatId, wallet } of this.d.store.holdingWatchChats()) {
      try {
        const a = await this.d.analyze(wallet);
        const held = a.holdings
          .filter((h) => h.mint !== WSOL_MINT && !STABLES.has(h.mint) && (h.valueUsd ?? 0) >= HOLDING_WATCH_MIN_USD)
          .slice(0, HOLDING_WATCH_MAX)
          .map((h) => ({ mint: h.mint, symbol: h.symbol ?? null }));
        this.d.store.syncHoldingWatches(chatId, held, this.iso());
      } catch (e) {
        this.log(`holdings sync for ${chatId} failed: ${(e as Error).message}`);
      }
    }
  }

  /** Re-check watched tokens: alert on a liquidity drain of DRAIN_PCT or more since the last check. */
  async checkWatches(): Promise<{ checked: number; alerts: number }> {
    if (!this.d.liquidity) return { checked: 0, alerts: 0 };
    await this.syncHoldings();
    const rows = this.d.store.watches();
    const current = new Map<string, number | null>();
    let alerts = 0;
    for (const w of rows) {
      if (!current.has(w.mint)) {
        try {
          current.set(w.mint, await this.d.liquidity(w.mint));
        } catch (e) {
          this.log(`liquidity for ${w.mint} failed: ${(e as Error).message}`);
          current.set(w.mint, null);
        }
      }
      const now = current.get(w.mint) ?? null;
      if (now === null) continue; // unknown is not reported as a drain, and the baseline is kept
      const drop = drainPct(w.last_liquidity, now);
      const s = this.d.store.settings(w.chat_id);
      if (drop !== null && drop >= DRAIN_PCT && s.drainAlerts && !this.d.store.isMuted(w.chat_id, w.mint) && this.canAlert(w.chat_id, s)) {
        const name = esc(w.symbol ?? short(w.mint));
        const usd = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;
        try {
          await this.d.api.send(w.chat_id, `⚠ <b>${name} liquidity fell ${drop}%</b>\n${usd(w.last_liquidity!)} → ${usd(now)} since ${hhmm(w.last_checked ?? w.added_at)}.\n\nSend /check ${esc(w.mint)} for a fresh memo.\n<i>Data by CoinGecko</i>`, {
            keyboard: [[{ text: "Re-check now", callback_data: `rc:${w.mint}` }, { text: "Stop watching", callback_data: `u:${w.mint}` }], marketLinks(w.mint)],
          });
          this.d.store.logAlert(w.chat_id, w.mint, "drain", this.iso());
          alerts++;
        } catch (e) {
          this.log(`drain alert to ${w.chat_id} failed: ${(e as Error).message}`);
        }
      }
      this.d.store.updateWatch(w.chat_id, w.mint, { liquidity: now, at: this.iso() });
    }
    return { checked: current.size, alerts };
  }
}

/** Deterministic record of a memo-less alert: what Rook checked, what it found and where the data came from. */
export function checksReceipt(c: MemoCard): string {
  return JSON.stringify({
    kind: "rook-checks-receipt", v: 1, mint: c.mint, symbol: c.symbol, at: c.asOf,
    verdict: c.verdict, approved: c.approved, gateReasons: c.gateReasons,
    checks: c.checks.map((k) => ({ id: k.id, status: k.status, detail: k.detail })),
    calledAt: c.calledAt ?? null, sources: c.sources,
  }, null, 2);
}
