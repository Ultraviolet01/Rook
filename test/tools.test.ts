import { describe, expect, it } from "vitest";
import { CoinGecko } from "../src/coingecko.js";
import { loadConfig } from "../src/config.js";
import { EvidenceLedger } from "../src/evidence.js";
import { SolanaRpc } from "../src/solana.js";
import { runTool } from "../src/tools.js";

const MINT = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";

function fakeFetch(routes: Record<string, unknown>) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    let body: unknown;
    if (init?.method === "POST") { const r = routes[`rpc:${JSON.parse(String(init.body)).method}`]; body = r && { jsonrpc: "2.0", id: 1, result: r }; }
    else body = Object.entries(routes).find(([k]) => url.includes(k))?.[1];
    return new Response(JSON.stringify(body ?? { error: "no route" }), { status: body ? 200 : 404 });
  }) as typeof fetch;
  return { f, calls };
}

function deps(routes: Record<string, unknown>) {
  const cfg = loadConfig({ COINGECKO_API_KEY: "test-key", COINGECKO_PLAN: "pro" });
  const { f, calls } = fakeFetch(routes);
  const ledger = new EvidenceLedger();
  return { d: { cg: new CoinGecko(cfg, f), rpc: new SolanaRpc("http://rpc", f), ledger }, calls, ledger };
}

describe("tools", () => {
  it("records evidence, sends the key as a header and keeps it out of the cited URL", async () => {
    const { d, calls, ledger } = deps({ "/info": { data: { attributes: { holders: { count: 812345 } } } } });
    const r = await runTool("onchain_token_info", { address: MINT }, d);
    expect(r.isError).toBe(false);
    expect(JSON.parse(r.content).evidence_id).toBe("E1");
    expect((calls[0].init?.headers as Record<string, string>)["x-cg-pro-api-key"]).toBe("test-key");
    expect(ledger.get("E1")!.source).not.toContain("test-key");
  });

  it("reads mint authorities from Solana RPC", async () => {
    const { d } = deps({
      "rpc:getAccountInfo": { value: { owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", data: { parsed: { type: "mint", info: { decimals: 6, supply: "6999990000000000", mintAuthority: null, freezeAuthority: null } } } } },
    });
    const r = await runTool("solana_mint_account", { address: MINT }, d);
    const data = JSON.parse(r.content).data;
    expect(data).toMatchObject({ mintAuthority: null, freezeAuthority: null, decimals: 6, supply: 6999990000 });
  });

  it("rejects bad addresses before any request", async () => {
    const { d, calls } = deps({});
    const r = await runTool("onchain_token", { address: "not-an-address" }, d);
    expect(r.isError).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it("returns API failures as tool errors, not exceptions", async () => {
    const { d } = deps({});
    const r = await runTool("onchain_top_holders", { address: MINT }, d);
    expect(r).toMatchObject({ isError: true });
    expect(r.content).toMatch(/HTTP 404/);
  });

  it("calculate reads its inputs from the evidence, never from typed numbers", async () => {
    const { d } = deps({});
    expect((await runTool("calculate", { formula: "a + 1", label: "x", operands: [{ name: "a", ref: "E1.a" }] }, d)).isError).toBe(true);
    d.ledger.add("x", "s", { pools: [{ reserve_usd: "1520000" }], market: { cap: 48000000 } });
    const ok = await runTool("calculate", { formula: "(a / b) * 100", label: "liq %", operands: [{ name: "a", ref: "E1.pools[0].reserve_usd" }, { name: "b", ref: "E1.market.cap" }] }, d);
    const data = JSON.parse(ok.content).data;
    expect(data.result).toBeCloseTo(3.1667, 3);
    expect(data.inputs[0]).toMatchObject({ ref: "E1.pools[0].reserve_usd", value: 1520000 });
    // a made-up number in the formula is refused
    const typed = await runTool("calculate", { formula: "a / 48000000", label: "x", operands: [{ name: "a", ref: "E1.pools[0].reserve_usd" }] }, d);
    expect(typed).toMatchObject({ isError: true }); expect(typed.content).toMatch(/isn't allowed/);
    // a path that isn't a number is refused
    expect((await runTool("calculate", { formula: "a", label: "x", operands: [{ name: "a", ref: "E1.pools" }] }, d)).isError).toBe(true);
    expect((await runTool("calculate", { formula: "a * b", label: "x", operands: [{ name: "a", ref: "E1.market.cap" }] }, d)).isError).toBe(true);
    // Anything outside the arithmetic grammar is refused before evaluation (no string becomes code).
    for (const bad of ["process.exit()", "a.constructor", "a; b", "a ** 2", "z + a", "(a"])
      expect((await runTool("calculate", { formula: bad, label: "x", operands: [{ name: "a", ref: "E1.pools[0].reserve_usd" }, { name: "b", ref: "E1.pools[0].reserve_usd" }] }, d)).isError, bad).toBe(true);
  });

  it("technical_signals falls back to hourly candles for young pools", async () => {
    const hourly = Array.from({ length: 48 }, (_, i) => [1_700_000_000 + i * 3600, 1, 1.1, 0.9, 1 + i * 0.01, 50]);
    const { d, calls } = deps({ "ohlcv/day": { data: { attributes: { ohlcv_list: [[1, 1, 1, 1, 1, 1]] } } }, "ohlcv/hour": { data: { attributes: { ohlcv_list: hourly } } } });
    const r = await runTool("technical_signals", { pool: MINT }, d);
    expect(JSON.parse(r.content).data).toMatchObject({ timeframe: "hour", bars: 48, trend: "up" });
    expect(calls.map((c) => c.url).join(" ")).toMatch(/ohlcv\/hour\?limit=72/);
  });

  it("category_comparables combines category stats with its top coins", async () => {
    const { d } = deps({
      "/coins/markets": [{ id: "bonk", symbol: "bonk", name: "Bonk", current_price: 0.00002, market_cap: 1.5e9, total_volume: 2e8, price_change_percentage_24h: -3 }],
      "/coins/categories": [{ id: "solana-meme-coins", name: "Solana Meme", market_cap: 9e9, market_cap_change_24h: 2.1, volume_24h: 1e9 }],
    });
    const data = JSON.parse((await runTool("category_comparables", { category_id: "solana-meme-coins" }, d)).content).data;
    expect(data.category).toMatchObject({ name: "Solana Meme", market_cap_change_pct_24h: 2.1 });
    expect(data.comparables[0]).toMatchObject({ id: "bonk", market_cap_usd: 1.5e9 });
  });
});
