import { generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PublicKey } from "@solana/web3.js";
import { afterEach, describe, expect, it } from "vitest";
import { Bot, renderCard } from "../src/bot.js";
import { renderMarkdown } from "../src/markdown.js";
import { memoHash } from "../src/report.js";
import { signInMessage, verifySignature } from "../src/siws.js";
import { Store } from "../src/store.js";
import { createWeb } from "../src/web.js";

// Synthetic test data only. Keys are generated per test run.
function wallet() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  const address = new PublicKey(raw).toBase58();
  return { address, sign: (msg: string) => sign(null, Buffer.from(msg, "utf8"), privateKey) };
}

describe("Sign in with Solana", () => {
  it("verifies a real Ed25519 signature and rejects tampering", () => {
    const w = wallet();
    const msg = signInMessage({ domain: "rook.test", address: w.address, statement: "s", nonce: "n", issuedAt: "a", expirationTime: "b" });
    const sig = w.sign(msg);
    expect(verifySignature(msg, sig, w.address)).toBe(true);
    expect(verifySignature(msg + "x", sig, w.address)).toBe(false);
    expect(verifySignature(msg, sig, wallet().address)).toBe(false);
    expect(verifySignature(msg, sig.subarray(1), w.address)).toBe(false);
  });
});

describe("markdown", () => {
  it("escapes HTML and links evidence ids", () => {
    const html = renderMarkdown("# T\nPrice $1 [E1] <script>x</script>\n\n| Id | Tool |\n|---|---|\n| E1 | a |");
    expect(html).not.toContain("<script>");
    expect(html).toContain('<a class="ev" href="#E1">E1</a>');
    expect(html).toContain('<tr id="E1">');
    expect(renderMarkdown("Volume 80.8% [E15, E3].")).toContain('<a class="ev" href="#E15">E15</a>, <a class="ev" href="#E3">E3</a>');
  });
});

const servers: { close: () => void }[] = [];
afterEach(() => servers.splice(0).forEach((s) => s.close()));

async function start(opts: { verifyAnchor?: () => Promise<boolean>; memoRoot?: string } = {}) {
  const store = new Store(":memory:");
  const linked: [number, string][] = [];
  const server = createWeb({ store, origin: "https://rook.test", memoRoot: opts.memoRoot, onWalletLinked: async (c, a) => void linked.push([c, a]), verifyAnchor: opts.verifyAnchor });
  await new Promise<void>((r) => server.listen(0, r));
  servers.push(server);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = async (path: string, body: unknown) => {
    const r = await fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as any };
  };
  return { store, linked, base, post };
}

describe("web: wallet linking", () => {
  it("links a wallet to the chat behind a one-time token", async () => {
    const { store, linked, post } = await start();
    store.addChat(42, new Date().toISOString());
    store.createLinkToken("tok", 42, new Date(Date.now() + 60_000).toISOString());
    const w = wallet();
    const a = await post("/api/sign-in", { token: "tok", address: w.address });
    expect(a.status).toBe(200);
    expect(a.body.message).toContain("rook.test wants you to sign in with your Solana account:");
    expect(a.body.message).toContain("This is not a transaction");
    const v = await post("/api/verify", { nonce: a.body.nonce, signature: w.sign(a.body.message).toString("base64") });
    expect(v.status).toBe(200);
    expect(store.wallet(42)).toBe(w.address);
    expect(linked).toEqual([[42, w.address]]);
    // Single use: neither the nonce nor the link can be replayed.
    expect((await post("/api/verify", { nonce: a.body.nonce, signature: w.sign(a.body.message).toString("base64") })).status).toBe(400);
    expect((await post("/api/sign-in", { token: "tok", address: w.address })).body.kind).toBe("used");
  });
  it("rejects a signature from a different wallet, and expired links", async () => {
    const { store, post } = await start();
    store.addChat(7, new Date().toISOString());
    store.createLinkToken("t1", 7, new Date(Date.now() + 60_000).toISOString());
    store.createLinkToken("old", 7, new Date(Date.now() - 1).toISOString());
    const owner = wallet();
    const a = await post("/api/sign-in", { token: "t1", address: owner.address });
    const v = await post("/api/verify", { nonce: a.body.nonce, signature: wallet().sign(a.body.message).toString("base64") });
    expect(v.status).toBe(401);
    expect(store.wallet(7)).toBeNull();
    expect((await post("/api/sign-in", { token: "old", address: owner.address })).body.kind).toBe("expired");
    expect((await post("/api/sign-in", { token: "nope", address: owner.address })).body.kind).toBe("invalid");
  });
});

describe("web: memo and proof pages", () => {
  function memoFixture(anchored: "match" | "tampered" | "none") {
    const root = mkdtempSync(join(tmpdir(), "rook-"));
    const dir = join(root, "TEST-2026-12-09T21-40-00-000Z");
    mkdirSync(dir);
    const report = "# $TEST memo\n**Verdict:** Interesting but wait.\nLiquidity $84.2k [E1].";
    writeFileSync(join(dir, "memo.md"), report);
    writeFileSync(join(dir, "evidence.json"), "[]");
    const hash = memoHash(report, "[]");
    if (anchored !== "none") writeFileSync(join(dir, "anchor.json"), JSON.stringify({ signature: "sig", hash: anchored === "match" ? hash : "0".repeat(64), rpc: "https://api.devnet.solana.com" }));
    return { root, id: "TEST-2026-12-09T21-40-00-000Z" };
  }
  it("renders a memo and blocks path traversal", async () => {
    const f = memoFixture("match");
    const { base } = await start({ memoRoot: f.root });
    const ok = await fetch(`${base}/memo/${f.id}`);
    expect(await ok.text()).toContain("recorded on Solana");
    expect((await fetch(`${base}/memo/..%2F..%2Fetc`)).status).toBe(404);
  });
  it("proof headline reflects the actual check", async () => {
    const good = memoFixture("match");
    const a = await start({ memoRoot: good.root, verifyAnchor: async () => true });
    expect(await (await fetch(`${a.base}/proof/${good.id}`)).text()).toContain("✓ Unchanged since it was anchored");
    const bad = memoFixture("tampered");
    const b = await start({ memoRoot: bad.root, verifyAnchor: async () => true });
    expect(await (await fetch(`${b.base}/proof/${bad.id}`)).text()).toContain("doesn't match its record");
    const none = memoFixture("none");
    const c = await start({ memoRoot: none.root });
    expect(await (await fetch(`${c.base}/proof/${none.id}`)).text()).toContain("Not anchored");
  });
});

describe("bot: wallet features", () => {
  it("connect link carries a one-time token, not the chat id", () => {
    const store = new Store(":memory:");
    const bot = new Bot({ api: {} as never, store, research: async () => { throw new Error(); }, webUrl: "https://rook.test/" });
    const url = bot.connectUrl(555)!;
    expect(url).toMatch(/^https:\/\/rook\.test\/connect\?t=[A-Za-z0-9_-]{24}$/);
    expect(url).not.toContain("555");
  });
  it("card shows the user's holding", () => {
    const { html } = renderCard(
      { mint: "M", symbol: "$T", verdict: "High risk", approved: true, gateReasons: [], checks: [], summary: "", liquidityUsd: 1, asOf: "2026-12-09T21:40:00Z", sources: [], supply: 1000 },
      { holding: { amount: 21, pctOfSupply: 2.1 } },
    );
    expect(html).toContain("You hold 21 (2.1% of supply)");
  });
});

describe("web app onboarding (no Telegram)", () => {
  it("signs in with a wallet, asks before scanning, and respects skip/allow", async () => {
    let scans = 0;
    const store = new Store(":memory:");
    const server = createWeb({
      store, origin: "https://rook.test",
      analyze: async (owner) => { scans++; return { owner, totalUsd: 10, change24hPct: null, tokenCount: 0, holdings: [], concentration: { topHoldingPct: 0, top3Pct: 0 }, risk: { highRiskPct: 0, notResearchedPct: 0, byVerdict: {} } } as any; },
    });
    await new Promise<void>((r) => server.listen(0, r));
    servers.push(server);
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const w = wallet();

    // Not signed in: the app opens blurred with the connect step.
    const first = await (await fetch(base + "/overview")).text();
    expect(first).toContain("Connect your Solana wallet");
    expect(first).toContain("blurred");

    const a = await (await fetch(base + "/api/web/sign-in", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address: w.address }) })).json() as any;
    const v = await fetch(base + "/api/verify", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ nonce: a.nonce, signature: w.sign(a.message).toString("base64") }) });
    const vb = await v.json() as any;
    expect(vb.scan).toBe("pending");
    const cookie = v.headers.get("set-cookie")!.split(";")[0];
    const get = (p: string) => fetch(base + p, { headers: { cookie } });
    const post = (p: string, b: unknown) => fetch(base + p, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(b) });

    // Signed in, choice pending: consent dialog, and nothing has been read.
    expect(await (await get("/overview")).text()).toContain("Let Rook scan your wallet?");
    await get("/api/overview");
    expect(scans).toBe(0);

    // Skip: overview without a scan, with a way to scan later.
    await post("/api/scan", { allow: false });
    expect(await (await get("/overview")).text()).toContain("Scan my wallet");
    expect(scans).toBe(0);

    // Allow: now the holdings are read.
    await post("/api/scan", { allow: true });
    await get("/api/overview");
    expect(scans).toBe(1);

    // Web-only accounts never get Telegram messages.
    expect(store.chatIds()).toEqual([]);

    // Settings offers Connect Telegram; without a bot configured the server says so.
    expect(await (await get("/overview")).text()).toContain("Connect to get Rook's alerts");
    expect((await post("/api/telegram/connect", {})).status).toBe(503);

    // Settings: verdict toggles save; watching holdings needs Telegram.
    expect((await post("/api/settings", { verdicts: ["High risk", "Worth watching"] })).status).toBe(200);
    const ov = await (await get("/api/overview")).json() as any;
    expect(ov.settings.verdicts).toEqual(["Worth watching", "High risk"]);
    expect((await post("/api/settings", { verdicts: ["Moon"] })).status).toBe(400);
    expect((await post("/api/settings", { watchHoldings: true })).status).toBe(400);
    await post("/api/settings", { scan: false });
    expect((await (await get("/api/overview")).json() as any).settings.walletScan).toBe("skipped");
  });
});

describe("research from the app", () => {
  it("starts one job per token, reports steps, reuses fresh memos and limits each account", async () => {
    const store = new Store(":memory:");
    let calls = 0;
    let release!: () => void;
    const server = createWeb({
      store, origin: "https://rook.test",
      research: async (mint, onStep, trigger) => {
        calls++;
        const id = store.startRun(mint, trigger, new Date().toISOString());
        onStep("Reading the token from CoinGecko");
        await new Promise<void>((r) => (release = r));
        store.finishRun(id, new Date().toISOString(), { status: "done", verdict: "Worth watching", approved: true, memoDir: `/m/${mint}-1` });
        return { memoId: `${mint}-1`, verdict: "Worth watching", approved: true };
      },
    });
    await new Promise<void>((r) => server.listen(0, r));
    servers.push(server);
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const w = wallet();
    const a = await (await fetch(base + "/api/web/sign-in", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address: w.address }) })).json() as any;
    const v = await fetch(base + "/api/verify", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ nonce: a.nonce, signature: w.sign(a.message).toString("base64") }) });
    const cookie = v.headers.get("set-cookie")!.split(";")[0];
    const post = (b: unknown) => fetch(base + "/api/research", { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(b) });
    const M = (n: number) => `${"So1".padEnd(40, "1")}${n}AAA`.slice(0, 43);

    expect((await fetch(base + "/api/research", { method: "POST", body: "{}" })).status).toBe(401);
    expect((await post({ mint: "nope" })).status).toBe(400);
    const r1 = await post({ mint: M(1) });
    expect(r1.status).toBe(202);
    expect((await (await post({ mint: M(1) })).json() as any).status).toBe("running"); // joins, doesn't start another
    expect(calls).toBe(1);
    const progress = await (await fetch(base + `/api/research/${M(1)}`, { headers: { cookie } })).json() as any;
    expect(progress.steps).toContain("Reading the token from CoinGecko");
    release();
    await new Promise((r) => setTimeout(r, 20));
    const done = await (await fetch(base + `/api/research/${M(1)}`, { headers: { cookie } })).json() as any;
    expect(done).toMatchObject({ status: "done", memoId: `${M(1)}-1`, verdict: "Worth watching" });

    // Two more allowed this hour, then refused.
    for (const n of [2, 3]) { const p = post({ mint: M(n) }); await new Promise((r) => setTimeout(r, 10)); release(); await p; await new Promise((r) => setTimeout(r, 10)); }
    expect((await post({ mint: M(4) })).status).toBe(429);
    expect(calls).toBe(3);
  });
});

describe("web: release", () => {
  it("reports the running commit at /version", async () => {
    const { base } = await start();
    const r = await fetch(base + "/version");
    expect(r.status).toBe(200);
    const b = (await r.json()) as any;
    expect(typeof b.commit).toBe("string");
    expect(b.repo).toContain("github.com/Ultraviolet01/Rook");
  });
});
