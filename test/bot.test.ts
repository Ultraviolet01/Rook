import { describe, expect, it } from "vitest";
import { Bot, checksCard, checksReceipt, drainPct, inQuietHours, renderCard, type MemoCard } from "../src/bot.js";
import { EvidenceLedger } from "../src/evidence.js";
import { alertBlockers } from "../src/verdict.js";
import { DEFAULT_SETTINGS, Store } from "../src/store.js";
import type { SendOptions, TelegramApi, TgUpdate } from "../src/telegram.js";

// Synthetic test data only: addresses and figures below are made up.
const MINT = "So11111111111111111111111111111111111111112";
const CHAT = 1001;

class FakeApi implements TelegramApi {
  sent: { chat: number; html: string; o?: SendOptions; id: number }[] = [];
  edits: { chat: number; id: number; html: string; o?: SendOptions }[] = [];
  answers: (string | undefined)[] = [];
  private n = 0;
  async send(chat: number, html: string, o?: SendOptions) {
    const id = ++this.n;
    this.sent.push({ chat, html, o, id });
    return id;
  }
  async edit(chat: number, id: number, html: string, o?: SendOptions) {
    this.edits.push({ chat, id, html, o });
  }
  async answer(_id: string, text?: string) {
    this.answers.push(text);
  }
  async updates(): Promise<TgUpdate[]> {
    return [];
  }
}

function card(over: Partial<MemoCard> = {}): MemoCard {
  return {
    mint: MINT,
    symbol: "$TEST",
    verdict: "Worth watching",
    approved: true,
    gateReasons: [],
    checks: [
      { id: "mint", label: "", status: "pass", detail: "mint authority revoked" },
      { id: "freeze", label: "", status: "pass", detail: "freeze authority revoked" },
      { id: "liquidity", label: "", status: "pass", detail: "$84,200 liquidity" },
      { id: "holders", label: "", status: "warn", detail: "top 10 wallets hold 38%" },
    ],
    summary: "Real buyers, but holders are concentrated.",
    liquidityUsd: 84_200,
    asOf: "2026-12-09T21:40:00.000Z",
    sources: [{ id: "E1", source: "https://example.test/onchain" }],
    supply: 1_000_000,
    ...over,
  };
}

const msg = (text: string, id = 1): TgUpdate => ({ update_id: id, message: { message_id: id, chat: { id: CHAT }, text } });
const tap = (data: string, messageId = 1): TgUpdate => ({ update_id: 99, callback_query: { id: "q", data, from: { id: CHAT }, message: { message_id: messageId, chat: { id: CHAT } } } });

function setup(research: (mint: string) => Promise<MemoCard> = async () => card(), now = Date.parse("2026-12-09T12:00:00Z")) {
  const api = new FakeApi();
  const store = new Store(":memory:");
  let liq: number | null = 100_000;
  const bot = new Bot({ api, store, research, liquidity: async () => liq, now: () => now, webUrl: "https://rook.test" });
  // Chats reach the bot linked from the website; the gate itself is tested separately.
  store.addChat(CHAT, "2026-12-09T00:00:00Z");
  store.completeSignIn("n", "t", CHAT, "WALLET111");
  return { api, store, bot, setLiq: (v: number | null) => (liq = v) };
}

describe("renderCard", () => {
  it("shows verdict, check count, flagged checks and attribution, with no evidence ids", () => {
    const { html, keyboard } = renderCard(card());
    expect(html).toContain("$TEST · ● Worth watching");
    expect(html).toContain("3 of 4 checks passed · 1 warning");
    expect(html).toContain("! top 10 wallets hold 38%");
    expect(html).toContain("Data by CoinGecko");
    expect(html).not.toMatch(/\bE\d+\b/);
    const texts = keyboard.flat().map((b) => b.text);
    expect(texts).toEqual(expect.arrayContaining(["👁 Watch", "Sources (1)", "DexScreener ↗", "Solscan ↗", "Swap on Jupiter ↗"]));
  });
  it("marks an alert sent during an AI outage as memo pending, with no memo link", () => {
    const { html, keyboard } = renderCard(card({ memoPending: true, memoUrl: undefined }));
    expect(html).toContain("AI memo pending");
    expect(html).not.toContain("Every figure matches its source");
    expect(keyboard.flat().some((b) => b.text === "Open memo")).toBe(false);
  });
  it("shows the on-chain proof of the checks on a memo-pending alert", () => {
    const c = card({ memoPending: true, memoUrl: undefined, anchored: true, proofUrl: "https://explorer.solana.com/tx/abc?cluster=devnet" });
    const { html, keyboard } = renderCard(c);
    expect(html).toContain("checks recorded on Solana · AI memo pending");
    expect(keyboard.flat().find((b) => b.text === "Proof on Solana ↗")).toMatchObject({ url: c.proofUrl });
    expect(checksReceipt(c)).toBe(checksReceipt(c));
    expect(JSON.parse(checksReceipt(c))).toMatchObject({ kind: "rook-checks-receipt", mint: c.mint });
  });
  it("spells out unknown holder concentration on the card", () => {
    const checks = [
      { id: "mint", label: "", status: "pass" as const, detail: "mint authority revoked" },
      { id: "holders", label: "", status: "unknown" as const, detail: "holder distribution unavailable" },
    ];
    const { html } = renderCard(card({ checks }));
    for (const line of ["Holder concentration: Unknown", "Reason: Holder distribution unavailable", "Confidence: Limited", "Strong signal verification: Not established"]) expect(html).toContain(line);
  });
  it("shows the market cap or FDV when called, and nothing when it wasn't recorded", () => {
    expect(renderCard(card({ calledAt: { usd: 2_500_000, kind: "market cap" } })).html).toContain("Market cap when called: $2.5M");
    expect(renderCard(card({ calledAt: { usd: 84_500, kind: "FDV" } })).html).toContain("FDV when called: $84.5K");
    expect(renderCard(card()).html).not.toContain("when called");
  });
  it("never offers a swap on High risk", () => {
    const { keyboard } = renderCard(card({ verdict: "High risk" }));
    expect(keyboard.flat().some((b) => b.text.includes("Swap"))).toBe(false);
  });
});

describe("checksCard: an alert from the safety checks alone", () => {
  const ledger = (mintAuthority: string | null) => {
    const l = new EvidenceLedger();
    l.add("onchain_token", "u", { symbol: "test", total_reserve_in_usd: "250000" });
    l.add("solana_mint_account", "rpc", { mintAuthority, freezeAuthority: null, decimals: 6, supply: 1000 });
    l.add("onchain_top_holders", "u", { holders: [{ percentage: "9.5" }, { percentage: "6" }] });
    return l;
  };
  it("is Worth watching, approved exactly when no alert blocker applies, and says the memo is pending", () => {
    const clean = ledger(null);
    const c = checksCard("MINT1111", clean);
    expect(c).toMatchObject({ symbol: "$TEST", verdict: "Worth watching", memoPending: true, supply: 1000 });
    expect(c.approved).toBe(alertBlockers(clean).length === 0);
    expect(c.summary).toMatch(/no AI memo/);
    const risky = checksCard("MINT1111", ledger("Auth1111111111111111111111111111111111111111"));
    expect(risky.approved).toBe(false);
    expect(risky.gateReasons.join(" ")).toMatch(/mint authority/);
  });
});

describe("Bot commands", () => {
  it("/start in a linked chat lists every command, then the alert settings", async () => {
    const { api, store, bot } = setup();
    await bot.handle(msg("/start"));
    expect(store.chatIds()).toEqual([CHAT]);
    for (const c of ["/check", "/watch", "/unwatch", "/watchlist", "/portfolio", "/settings", "/quiet", "/unlink", "/help"])
      expect(api.sent[0].html).toContain(c);
    expect(api.sent[0].html).not.toContain("/connect");
    expect(api.sent[1].html).toContain("Max 6 an hour");
  });
  it("a chat not linked from the website is sent there for every command, and gets no broadcasts", async () => {
    const { api, store, bot } = setup();
    for (const t of ["/start", "/check JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", "/portfolio", "/help"]) {
      api.sent = [];
      await bot.handle({ update_id: 1, message: { message_id: 1, chat: { id: 77 }, text: t } });
      expect(api.sent).toHaveLength(1);
      expect(api.sent[0].html).toContain("Connect Telegram");
      expect(api.sent[0].html).toContain("https://rook.test/overview");
      expect(api.sent[0].o?.keyboard?.flat()[0]).toMatchObject({ text: "Open Rook", url: "https://rook.test/overview" });
    }
    expect(store.chatIds()).toEqual([CHAT]);
    expect(await bot.broadcast(card())).toBe(1);
  });
  it("/unlink disconnects the chat, after which it is sent to the website", async () => {
    const { api, store, bot } = setup();
    await bot.handle(msg("/unlink"));
    expect(api.sent.at(-1)!.html).toContain("Disconnected");
    expect(store.chatIds()).toEqual([]);
    await bot.handle(msg("/watchlist"));
    expect(api.sent.at(-1)!.html).toContain("Connect Telegram");
  });
  it("/check edits one message from researching into the card", async () => {
    const { api, bot } = setup();
    await bot.handle(msg(`/check ${MINT}`));
    expect(api.sent).toHaveLength(1);
    expect(api.sent[0].html).toContain("Researching");
    expect(api.edits.at(-1)!.html).toContain("● Worth watching");
    expect(api.edits.at(-1)!.id).toBe(api.sent[0].id);
  });
  it("/check shows held-back reasons instead of an unapproved memo", async () => {
    const { api, bot } = setup(async () => card({ approved: false, gateReasons: ["1 figure(s) failed the grounding check"] }));
    await bot.handle(msg(`/check ${MINT}`));
    const last = api.edits.at(-1)!.html;
    expect(last).toContain("memo held back");
    expect(last).toContain("failed the grounding check");
    expect(last).not.toContain("Worth watching");
  });
  it("/check rejects a non-address and reports research failures honestly", async () => {
    const { api, bot } = setup(async () => { throw new Error("fetch failed"); });
    await bot.handle(msg("/check hello"));
    expect(api.sent[0].html).toContain("doesn't look like a Solana address");
    await bot.handle(msg(`/check ${MINT}`, 2));
    expect(api.edits.at(-1)!.html).toContain("couldn't finish researching");
  });
  it("Watch button adds to the watchlist and flips to Stop watching", async () => {
    const { api, store, bot } = setup();
    await bot.handle(msg(`/check ${MINT}`));
    await bot.handle(tap(`w:${MINT}`));
    expect(store.watches(CHAT).map((w) => w.mint)).toEqual([MINT]);
    expect(api.edits.at(-1)!.o?.keyboard?.flat().some((b) => b.text === "Stop watching")).toBe(true);
  });
  it("settings toggles persist", async () => {
    const { store, bot } = setup();
    await bot.handle(msg("/settings"));
    await bot.handle(tap("s:v1")); // Worth watching off
    await bot.handle(tap("s:drain"));
    const s = store.settings(CHAT);
    expect(s.verdicts).toEqual(["Strong early signals"]);
    expect(s.drainAlerts).toBe(false);
  });
  it("/quiet validates input", async () => {
    const { api, store, bot } = setup();
    await bot.handle(msg("/quiet 25 7"));
    expect(api.sent[0].html).toContain("Send /quiet");
    await bot.handle(msg("/quiet 23 7", 2));
    expect(store.settings(CHAT).quiet).toEqual([23, 7]);
  });
});

describe("broadcast", () => {
  it("sends approved memos only for chosen verdicts, respecting mutes", async () => {
    const { api, bot } = setup();
    await bot.handle(msg("/start"));
    api.sent = [];
    expect(await bot.broadcast(card({ verdict: "Interesting but wait" }))).toBe(0);
    expect(await bot.broadcast(card({ approved: false }))).toBe(0);
    expect(await bot.broadcast(card())).toBe(1);
    await bot.handle(tap(`m:${MINT}`));
    expect(await bot.broadcast(card())).toBe(0);
  });
  it("sends High risk only to chats watching that token", async () => {
    const { bot } = setup();
    await bot.handle(msg("/start"));
    expect(await bot.broadcast(card({ verdict: "High risk" }))).toBe(0);
    await bot.handle(msg(`/watch ${MINT}`, 2));
    expect(await bot.broadcast(card({ verdict: "High risk" }))).toBe(1);
  });
  it("caps alerts per hour", async () => {
    const { store, bot } = setup();
    await bot.handle(msg("/start"));
    store.setSettings(CHAT, { ...DEFAULT_SETTINGS, maxPerHour: 2 });
    const results = [];
    for (let i = 0; i < 3; i++) results.push(await bot.broadcast(card({ mint: `${MINT.slice(0, -1)}${i}` })));
    expect(results).toEqual([1, 1, 0]);
  });
});

describe("watchlist drain alerts", () => {
  it("alerts once liquidity falls 30% or more, and treats unknown as no data", async () => {
    const { api, bot, setLiq } = setup(async () => card({ liquidityUsd: 100_000 }));
    await bot.handle(msg(`/check ${MINT}`));
    await bot.handle(tap(`w:${MINT}`));
    api.sent = [];
    setLiq(80_000);
    expect((await bot.checkWatches()).alerts).toBe(0);
    setLiq(null);
    expect((await bot.checkWatches()).alerts).toBe(0);
    setLiq(50_000);
    expect((await bot.checkWatches()).alerts).toBe(1);
    expect(api.sent.at(-1)!.html).toContain("liquidity fell 37.5%");
  });
  it("helpers", () => {
    expect(drainPct(100, 66)).toBe(34);
    expect(drainPct(null, 5)).toBeNull();
    expect(inQuietHours({ ...DEFAULT_SETTINGS, quiet: [23, 7] }, Date.parse("2026-12-09T02:00:00Z"))).toBe(true);
    expect(inQuietHours({ ...DEFAULT_SETTINGS, quiet: [23, 7] }, Date.parse("2026-12-09T12:00:00Z"))).toBe(false);
  });
});

describe("holders get High risk alerts", () => {
  it("sends High risk to a chat holding the token even if not watching", async () => {
    const api = new FakeApi();
    const store = new Store(":memory:");
    const bot = new Bot({ api, store, research: async () => card(), holding: async () => 12_400 });
    store.addChat(CHAT, "2026-12-09T00:00:00Z");
    store.completeSignIn("n", "t", CHAT, "Wallet1111111111111111111111111111111111111");
    expect(await bot.broadcast(card({ verdict: "High risk" }))).toBe(1);
    expect(api.sent.at(-1)!.html).toContain("You hold 12,400 (1.24% of supply)");
  });
});

describe("holdings watching (opt-in)", () => {
  it("adds nothing unless the user turned it on, and syncs/clears without touching manual watches", () => {
    const store = new Store(":memory:");
    store.addChat(1, "2026-12-09T00:00:00Z");
    expect(store.settings(1).watchHoldings).toBe(false);
    expect(store.holdingWatchChats()).toEqual([]);
    store.watch(1, "MANUAL", "MAN", "t", null, null);
    store.syncHoldingWatches(1, [{ mint: "A", symbol: "AAA" }, { mint: "B", symbol: "BBB" }], "t");
    store.syncHoldingWatches(1, [{ mint: "A", symbol: "AAA" }], "t2");
    expect(store.watches(1).map((w) => w.mint).sort()).toEqual(["A", "MANUAL"]);
    store.clearHoldingWatches(1);
    expect(store.watches(1).map((w) => w.mint)).toEqual(["MANUAL"]);
  });
});

describe("connect Telegram from the web app", () => {
  it("moves the web account (wallet, settings, watches, sessions) onto the Telegram chat, once", async () => {
    const { api, store, bot } = setup();
    store.unlinkWallet(CHAT); // a chat that hasn't been linked yet
    const web = store.accountForWallet("WALLET111", "2026-12-09T11:00:00Z");
    store.setSettings(web, { ...store.settings(web), walletScan: "allowed" });
    store.watch(web, "MINT1", "M1", "t", null, null);
    store.createSession("h", web, "2099-01-01T00:00:00Z");
    store.createTelegramLink("tok", web, "2026-12-09T12:10:00Z");
    expect(store.chatIds()).toEqual([]);

    await bot.handle(msg("/start w_tok"));
    expect(api.sent[0].html).toContain("Telegram connected");
    expect(store.wallet(CHAT)).toBe("WALLET111");
    expect(store.settings(CHAT).walletScan).toBe("allowed");
    expect(store.watches(CHAT).map((w) => w.mint)).toEqual(["MINT1"]);
    expect(store.sessionChat("h", "2026-12-09T12:00:00Z")).toBe(CHAT);
    expect(store.chatIds()).toEqual([CHAT]);

    await bot.handle(msg("/start w_tok", 2));
    expect(api.sent.at(-1)!.html).toMatch(/already used/);
  });
});
