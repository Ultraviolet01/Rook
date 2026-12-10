import { generateKeyPairSync, sign } from "node:crypto";
import type { AddressInfo } from "node:net";
import { PublicKey } from "@solana/web3.js";
import { afterEach, describe, expect, it } from "vitest";
import { Bot } from "../src/bot.js";
import { cached } from "../src/overview.js";
import { Store } from "../src/store.js";
import type { SendOptions, TelegramApi } from "../src/telegram.js";
import { analyzeWallet, renderPortfolio } from "../src/wallet.js";
import { createWeb } from "../src/web.js";

// Synthetic test data only: mints, balances and prices below are made up.
const SOL = "So11111111111111111111111111111111111111112";
const A = "AAAA1111111111111111111111111111111111111111";
const B = "BBBB1111111111111111111111111111111111111111";
const SPAM = "SPAM1111111111111111111111111111111111111111";

function deps() {
  const rpc = {
    url: "rpc",
    solBalance: async () => 10,
    walletTokens: async () => [
      { mint: A, amount: 1000 },
      { mint: B, amount: 50 },
      { mint: SPAM, amount: 9_999_999 },
    ],
  };
  const cg = {
    tokenPrices: async (mints: string[]) => ({
      url: "cg/prices",
      data: {
        data: {
          attributes: {
            token_prices: Object.fromEntries(mints.filter((m) => m !== SPAM).map((m) => [m, m === SOL ? "100" : m === A ? "2" : "10"])),
            h24_price_change_percentage: { [SOL]: "0", [A]: "100", [B]: "-50" },
          },
        },
      },
    }),
    tokensMulti: async () => ({ url: "cg/multi", data: { data: [{ attributes: { address: A, symbol: "AAA", name: "A" } }, { attributes: { address: B, symbol: "BBB", name: "B" } }] } }),
  };
  return { rpc: rpc as never, cg: cg as never, verdicts: () => new Map([[A, { verdict: "High risk", at: "2026-12-09T00:00:00Z" }]]), now: () => Date.parse("2026-12-10T00:00:00Z") };
}

describe("wallet analytics", () => {
  it("values holdings, shares, 24h change, concentration and risk exposure", async () => {
    const a = await analyzeWallet("Owner", deps());
    // SOL 10 x $100 = $1,000; A 1000 x $2 = $2,000; B 50 x $10 = $500. Total $3,500.
    expect(a.totalUsd).toBe(3500);
    expect(a.holdings.map((h) => [h.symbol, h.valueUsd, h.sharePct])).toEqual([["AAA", 2000, 57.14], ["SOL", 1000, 28.57], ["BBB", 500, 14.29]]);
    // Before: A $1,000 (doubled), B $1,000 (halved), SOL $1,000 → $3,000 to $3,500.
    expect(a.change24hUsd).toBe(500);
    expect(a.change24hPct).toBe(16.67);
    expect(a.concentration).toEqual({ topHoldingPct: 57.14, top3Pct: 100 });
    expect(a.risk.highRiskPct).toBe(57.14);
    expect(a.risk.notResearchedPct).toBe(14.29);
    expect(a.unpricedCount).toBe(1); // the spam token: counted, never valued
    expect(a.holdings.find((h) => h.symbol === "AAA")!.verdict).toBe("High risk");
  });
  it("renders a portfolio message that names the risk", async () => {
    const text = renderPortfolio(await analyzeWallet("OwnerWallet1111", deps()), (s) => s);
    expect(text).toContain("$3,500");
    expect(text).toContain("57.14% is in tokens Rook rated ✕ High risk");
    expect(text).toContain("1 token(s) have no price on CoinGecko");
  });
  it("cache reuses a result within its window", async () => {
    let calls = 0;
    let t = 0;
    const f = cached(1000, async () => ++calls, () => t);
    await f("x");
    await f("x");
    t = 2000;
    await f("x");
    expect(calls).toBe(2);
  });
});

class FakeApi implements TelegramApi {
  sent: string[] = [];
  edits: string[] = [];
  async send(_c: number, html: string, _o?: SendOptions) { this.sent.push(html); return this.sent.length; }
  async edit(_c: number, _id: number, html: string) { this.edits.push(html); }
  async answer() {}
  async updates() { return []; }
}

describe("/portfolio", () => {
  it("sends an unlinked chat to the website, and shows analytics once linked", async () => {
    const api = new FakeApi();
    const store = new Store(":memory:");
    const bot = new Bot({ api, store, research: async () => { throw new Error(); }, analyze: (o) => analyzeWallet(o, deps()) });
    await bot.handle({ update_id: 1, message: { message_id: 1, chat: { id: 5 }, text: "/portfolio" } });
    expect(api.sent.at(-1)).toContain("Connect Telegram");
    store.addChat(5, "2026-12-10T00:00:00Z");
    store.completeSignIn("n", "t", 5, "OwnerWallet1111");
    await bot.handle({ update_id: 2, message: { message_id: 2, chat: { id: 5 }, text: "/portfolio" } });
    expect(api.edits.at(-1)).toContain("$3,500");
  });
});

const servers: { close: () => void }[] = [];
afterEach(() => servers.splice(0).forEach((s) => s.close()));

describe("overview (web)", () => {
  it("needs a session, which signing in creates; logout ends it", async () => {
    const store = new Store(":memory:");
    const server = createWeb({ store, origin: "http://rook.test", analyze: (o) => analyzeWallet(o, deps()) });
    await new Promise<void>((r) => server.listen(0, r));
    servers.push(server);
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    expect((await fetch(`${base}/api/overview`)).status).toBe(401);

    // Sign in with a real Ed25519 key.
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const address = new PublicKey(publicKey.export({ format: "der", type: "spki" }).subarray(-32)).toBase58();
    store.addChat(9, new Date().toISOString());
    store.createLinkToken("tok", 9, new Date(Date.now() + 60_000).toISOString());
    const post = (p: string, b: unknown, h: Record<string, string> = {}) => fetch(base + p, { method: "POST", headers: { "content-type": "application/json", ...h }, body: JSON.stringify(b) });
    const a = (await (await post("/api/sign-in", { token: "tok", address })).json()) as { message: string; nonce: string };
    const v = await post("/api/verify", { nonce: a.nonce, signature: sign(null, Buffer.from(a.message), privateKey).toString("base64") });
    const setCookie = v.headers.get("set-cookie")!;
    expect(setCookie).toMatch(/^rook_session=[A-Za-z0-9_-]{43}; HttpOnly; SameSite=Lax/);
    const cookie = setCookie.split(";")[0];

    const o = (await (await fetch(`${base}/api/overview`, { headers: { cookie } })).json()) as any;
    expect(o.wallet.address).toBe(address);
    expect(o.wallet.analytics.totalUsd).toBe(3500);
    expect(o.scout.last24h).toMatchObject({ tokensSeen: 0, researched: 0 });
    expect(await (await fetch(`${base}/overview`, { headers: { cookie } })).text()).toContain("$3,500");

    await post("/api/logout", {}, { cookie });
    expect((await fetch(`${base}/api/overview`, { headers: { cookie } })).status).toBe(401);
  });
});
