import { describe, it, expect } from "vitest";
import { SolanaRpc, rpcLabel, PUBLIC_RPC } from "../src/solana.js";

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("Solana RPC with several endpoints", () => {
  it("never exposes an endpoint's key in what memos cite", () => {
    expect(rpcLabel("https://mainnet.helius-rpc.com/?api-key=SECRET")).toBe("https://mainnet.helius-rpc.com");
    expect(rpcLabel("https://x.solana-mainnet.quiknode.pro/SECRET/")).toBe("https://x.solana-mainnet.quiknode.pro");
  });
  it("keeps the public endpoint as the last fallback", () => {
    expect(new SolanaRpc("https://a.example/?api-key=1, https://b.example/k").urls).toEqual(["https://a.example/?api-key=1", "https://b.example/k", PUBLIC_RPC]);
  });
  it("moves to the next endpoint on rate limits and outages, and rests the failing one", async () => {
    const hits: string[] = [];
    const f = async (url: string) => {
      hits.push(new URL(url).host);
      if (url.includes("a.example")) return reply(429, { error: { message: "Too many requests" } });
      if (url.includes("b.example")) throw new Error("ECONNRESET");
      return reply(200, { result: 42 });
    };
    const rpc = new SolanaRpc("https://a.example/?api-key=1,https://b.example", f as any);
    expect(await rpc.call("getSlot", [])).toBe(42);
    expect(rpc.url).toBe(PUBLIC_RPC);
    expect(hits).toEqual(["a.example", "b.example", "api.mainnet-beta.solana.com"]);
    hits.length = 0;
    await rpc.call("getSlot", []);
    expect(hits).toEqual(["api.mainnet-beta.solana.com"]); // a and b are resting
  });
  it("does not retry elsewhere when the request itself is wrong", async () => {
    let n = 0;
    const rpc = new SolanaRpc("https://a.example", (async () => { n++; return reply(200, { error: { code: -32602, message: "Invalid param" } }); }) as any);
    await expect(rpc.call("getAccountInfo", ["x"])).rejects.toThrow("Invalid param");
    expect(n).toBe(1);
  });
});

import { anchorMatches, MEMO_PROGRAM_ID } from "../src/anchor.js";
describe("anchorMatches", () => {
  const memo = MEMO_PROGRAM_ID.toBase58();
  const tx = (over: Record<string, unknown> = {}) => ({
    meta: { err: null },
    transaction: { message: { accountKeys: [{ pubkey: "Payer1", signer: true }], instructions: [{ programId: memo, parsed: "rook:v1:abc" }] } },
    ...over,
  });
  it("needs a Memo instruction with exactly the hash, success and a signer", () => {
    expect(anchorMatches(tx(), "abc")).toBe(true);
    expect(anchorMatches(tx(), "abc", "Payer1")).toBe(true);
    expect(anchorMatches(tx(), "abc", "Other")).toBe(false);
    expect(anchorMatches(tx({ meta: { err: { x: 1 } } }), "abc")).toBe(false);
    expect(anchorMatches(tx(), "ab")).toBe(false);
    expect(anchorMatches({ meta: { err: null }, transaction: { message: { accountKeys: [{ pubkey: "P", signer: true }], instructions: [{ programId: "Other111", parsed: "rook:v1:abc" }] } } }, "abc")).toBe(false);
    expect(anchorMatches(null, "abc")).toBe(false);
  });
});
