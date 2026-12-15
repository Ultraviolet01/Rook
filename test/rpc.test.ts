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

import { readFileSync } from "node:fs";
import { anchorMatches, base58Decode, MEMO_PROGRAM_ID, verifyAnchor } from "../src/anchor.js";
const real = JSON.parse(readFileSync(new URL("./fixtures/anchor-devnet-tx.json", import.meta.url), "utf8"));
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function b58(bytes: Uint8Array) {
  let n = 0n; for (const b of bytes) n = n * 256n + BigInt(b);
  let s = ""; while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const b of bytes) { if (b !== 0) break; s = "1" + s; }
  return s;
}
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

describe("anchorMatches on a real Rook devnet transaction", () => {
  it("accepts the recorded RPC response, with and without the expected signer", () => {
    expect(anchorMatches(real.tx, real.hash, real.signer)).toBe(true);
    expect(anchorMatches(real.tx, real.hash)).toBe(true);
    expect(anchorMatches(real.tx, real.hash, "SomeoneElse111111111111111111111111111111111")).toBe(false);
    expect(anchorMatches(real.tx, real.hash.replace(/.$/, "0"))).toBe(false);
  });
  it("decodes raw base58 instruction data when the RPC doesn't parse the memo", () => {
    const raw = structuredClone(real.tx);
    const ix = raw.transaction.message.instructions[0];
    delete ix.parsed; delete ix.program;
    ix.data = b58(new TextEncoder().encode(`rook:v1:${real.hash}`));
    expect(new TextDecoder().decode(base58Decode(ix.data)!)).toBe(`rook:v1:${real.hash}`);
    expect(anchorMatches(raw, real.hash, real.signer)).toBe(true);
    ix.data = b58(new TextEncoder().encode(`rook:v1:${real.hash}x`));
    expect(anchorMatches(raw, real.hash, real.signer)).toBe(false);
  });
  // Live check against devnet: ROOK_LIVE_DEVNET=1 npm test
  it.skipIf(!process.env.ROOK_LIVE_DEVNET)("verifies the real transaction on devnet at finalized commitment", async () => {
    expect(await verifyAnchor(real.signature, real.hash, "https://api.devnet.solana.com", real.signer)).toBe(true);
    expect(await verifyAnchor(real.signature, real.hash.replace(/.$/, "0"), "https://api.devnet.solana.com", real.signer)).toBe(false);
  }, 30000);
});

import { readCapped } from "../src/solana.js";
describe("readCapped", () => {
  it("reads a small body and refuses one past the cap without buffering it all", async () => {
    expect(await readCapped(new Response("x".repeat(100)), 1000)).toBe("x".repeat(100));
    await expect(readCapped(new Response("x".repeat(5000)), 1000)).rejects.toThrow(/too large/);
    const big = new Response("x".repeat(5000), { headers: { "content-length": "5000" } });
    await expect(readCapped(big, 1000)).rejects.toThrow(/too large/);
  });
});
