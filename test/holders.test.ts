import { generateKeyPairSync, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { EvidenceLedger } from "../src/evidence.js";
import {
  b58decode, b58encode, bondingCurveAddress, breakdown, classifyAccount, findProgramAddress, isOnCurve,
  PUMP_AMM_PROGRAM, PUMP_PROGRAM, SYSTEM_PROGRAM, type OwnerAccountInfo, type TokenAccountInfo,
} from "../src/holders.js";
import { SolanaRpc } from "../src/solana.js";
import { alertBlockers, checkVerdict, runChecks } from "../src/verdict.js";

const u = (s: string) => new TextEncoder().encode(s);
/** A fresh wallet address: a real ed25519 public key, so it's on the curve. */
const wallet = () => b58encode(new Uint8Array(generateKeyPairSync("ed25519").publicKey.export({ format: "der", type: "spki" }).subarray(-32)));
const anyAddress = () => b58encode(new Uint8Array(randomBytes(32)));
const MINT = anyAddress();
const SUPPLY = 1_000_000_000;

const BC_DISC = [23, 183, 248, 55, 96, 216, 172, 96];
const POOL_DISC = [241, 154, 109, 4, 17, 177, 109, 188];
/** A PumpSwap Pool account's first 203 bytes, with its two vault addresses at the documented offsets. */
function poolData(base: string, quote: string) {
  const d = new Uint8Array(203);
  d.set(POOL_DISC, 0);
  d.set(b58decode(base), 139);
  d.set(b58decode(quote), 171);
  return d;
}
const RAYDIUM_V4_AUTHORITY = findProgramAddress([u("amm authority")], "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8");
const CPMM_AUTHORITY = findProgramAddress([u("vault_and_lp_mint_auth_seed")], "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C");
const DAMM_V2_AUTHORITY = findProgramAddress([u("pool_authority")], "cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG");
const WHIRLPOOL = "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc";

/** Build a scenario: each holder is a token account with an owner, and what the owner's account looks like. */
type Holder = { amount: number; owner: string; ownerAccount?: OwnerAccountInfo | null; account?: string; mint?: string; unreadable?: boolean };
function scenario(holders: Holder[], opts: { ownersUnread?: boolean } = {}) {
  const rows = holders.map((h) => ({ account: h.account ?? anyAddress(), amount: h.amount }));
  const tokens: (TokenAccountInfo | null)[] = holders.map((h) => (h.unreadable ? null : { owner: h.owner, mint: h.mint ?? MINT, amount: h.amount }));
  const owners = new Map<string, OwnerAccountInfo | null>();
  if (!opts.ownersUnread) for (const h of holders) owners.set(h.owner, h.ownerAccount ?? null);
  return breakdown(MINT, SUPPLY, rows, tokens, owners);
}
const sys = (): OwnerAccountInfo => ({ program: SYSTEM_PROGRAM, data: new Uint8Array() });
const pct = (p: number) => (p / 100) * SUPPLY;
function holdersCheck(b: ReturnType<typeof breakdown>) {
  const l = new EvidenceLedger();
  l.add("solana_mint_account", "rpc", { mintAuthority: null, freezeAuthority: null, decimals: 6, supply: SUPPLY, extensions: null });
  l.add("onchain_token", "u", { total_reserve_in_usd: "250000" });
  l.add("solana_holder_breakdown", "rpc", b);
  return { l, check: runChecks(l).find((c) => c.id === "holders")! };
}

describe("program addresses", () => {
  it("derives the addresses Pump.fun documents", () => {
    // docs/PUMP_SWAP_README.md and docs/PUMP_PROGRAM_README.md in pump-fun/pump-public-docs
    expect(findProgramAddress([u("global_config")], PUMP_AMM_PROGRAM)).toBe("ADyA8hdefvWN2dbGGWFotbzWxrAvLW83WG6QCVXvJKqw");
    expect(findProgramAddress([u("global")], PUMP_PROGRAM)).toBe("4wTV1YmiEkRvAtNtsSGPtUrqRYQMe5SKy2uB4Jjaxnjf");
  });
  it("derives Raydium AMM v4's vault authority", () => {
    expect(RAYDIUM_V4_AUTHORITY).toBe("5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1");
  });
  it("puts wallets on the curve and program addresses off it", () => {
    for (let i = 0; i < 20; i++) expect(isOnCurve(b58decode(wallet()))).toBe(true);
    for (const a of [RAYDIUM_V4_AUTHORITY, CPMM_AUTHORITY, DAMM_V2_AUTHORITY, bondingCurveAddress(MINT)]) expect(isOnCurve(b58decode(a))).toBe(false);
  });
  it("round-trips base58", () => {
    for (const a of ["11111111111111111111111111111111", PUMP_PROGRAM, MINT]) expect(b58encode(b58decode(a))).toBe(a);
  });
});

describe("Pump.fun before graduation", () => {
  it("leaves the coin's bonding curve out of wallet concentration and reports its balance separately", () => {
    const curve = bondingCurveAddress(MINT);
    const b = scenario([
      { amount: pct(72), owner: curve, ownerAccount: { program: PUMP_PROGRAM, data: Uint8Array.from(BC_DISC) } },
      ...Array.from({ length: 10 }, () => ({ amount: pct(1.5), owner: wallet(), ownerAccount: sys() })),
    ]);
    expect(b.excluded).toEqual([expect.objectContaining({ label: "Pump.fun bonding curve", kind: "bonding_curve", pctOfSupply: 72 })]);
    expect(b.walletTop10Pct).toBe(15);
    expect(b.unclassifiedPct).toBe(0);
    const { check } = holdersCheck(b);
    expect(check.status).toBe("pass");
    expect(check.detail).toMatch(/top 10 wallets hold 15% of supply/);
    expect(check.detail).toMatch(/Pump\.fun bonding curve 72%/);
    expect(check.detail).not.toMatch(/locked|withdrawable/);
  });
  it("without the curve taken out, the same token looks concentrated", () => {
    const curve = bondingCurveAddress(MINT);
    const b = scenario([{ amount: pct(72), owner: curve, ownerAccount: null }, { amount: pct(3), owner: wallet(), ownerAccount: sys() }]);
    expect(b.walletTop10Pct).toBe(3); // the curve's 72% is not a holder
  });
  it("recognises another coin's bonding curve holding this token, by program and account type", () => {
    const c = classifyAccount(MINT, { account: anyAddress(), amount: 1 }, { owner: anyAddress(), mint: MINT, amount: 1 }, { program: PUMP_PROGRAM, data: Uint8Array.from(BC_DISC) });
    expect(c.kind).toBe("bonding_curve");
  });
  it("doesn't trust a Pump.fun program account that isn't a bonding curve", () => {
    const c = classifyAccount(MINT, { account: anyAddress(), amount: 1 }, { owner: anyAddress(), mint: MINT, amount: 1 }, { program: PUMP_PROGRAM, data: new Uint8Array(8) });
    expect(c.kind).toBe("unclassified");
  });
});

describe("Pump.fun after graduation to PumpSwap", () => {
  it("excludes the pool's vault, matched against the vaults stored in the Pool account", () => {
    const pool = findProgramAddress([u("pool"), b58decode(MINT)], PUMP_AMM_PROGRAM);
    const baseVault = anyAddress();
    const b = scenario([
      { amount: pct(20), owner: pool, account: baseVault, ownerAccount: { program: PUMP_AMM_PROGRAM, data: poolData(baseVault, anyAddress()) } },
      { amount: pct(0.2), owner: bondingCurveAddress(MINT), ownerAccount: { program: PUMP_PROGRAM, data: Uint8Array.from(BC_DISC) } },
      ...Array.from({ length: 12 }, () => ({ amount: pct(1), owner: wallet(), ownerAccount: sys() })),
    ]);
    expect(b.excluded.map((g) => [g.label, g.pctOfSupply])).toEqual([["PumpSwap pool", 20], ["Pump.fun bonding curve", 0.2]]);
    expect(b.walletTop10Pct).toBe(10);
    expect(holdersCheck(b).check.status).toBe("pass");
  });
  it("keeps an account owned by a PumpSwap pool but not one of its vaults unclassified", () => {
    const b = scenario([{ amount: pct(5), owner: anyAddress(), ownerAccount: { program: PUMP_AMM_PROGRAM, data: poolData(anyAddress(), anyAddress()) } }]);
    expect(b.accounts[0].kind).toBe("unclassified");
    expect(b.unclassifiedPct).toBe(5);
  });
});

describe("other pools", () => {
  it("excludes several DEX pools and groups each by protocol", () => {
    const b = scenario([
      { amount: pct(10), owner: RAYDIUM_V4_AUTHORITY, ownerAccount: sys() },
      { amount: pct(6), owner: CPMM_AUTHORITY, ownerAccount: null },
      { amount: pct(4), owner: anyAddress(), ownerAccount: { program: WHIRLPOOL, data: new Uint8Array(8) } },
      { amount: pct(3), owner: DAMM_V2_AUTHORITY, ownerAccount: null },
      { amount: pct(2), owner: anyAddress(), ownerAccount: { program: "LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo", data: new Uint8Array(8) } },
      { amount: pct(1), owner: anyAddress(), ownerAccount: { program: "CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK", data: new Uint8Array(8) } },
      { amount: pct(5), owner: wallet(), ownerAccount: sys() },
    ]);
    expect(b.excluded.map((g) => g.label)).toEqual(["Raydium AMM v4 pool", "Raydium CPMM pool", "Orca Whirlpool", "Meteora DAMM v2 pool", "Meteora DLMM pool", "Raydium CLMM pool"]);
    expect(b.excludedPct).toBe(26);
    expect(b.walletTop10Pct).toBe(5);
  });
});

describe("exchange, protocol and unidentified accounts", () => {
  it("never counts an account owned by an unrecognised program as a wallet or a pool", () => {
    const b = scenario([{ amount: pct(30), owner: anyAddress(), ownerAccount: { program: anyAddress(), data: new Uint8Array(8) } }, { amount: pct(4), owner: wallet(), ownerAccount: sys() }]);
    expect(b.accounts[0]).toMatchObject({ kind: "unclassified" });
    expect(b.walletTop10Pct).toBe(4);
    expect(b.unclassifiedPct).toBe(30);
    expect(b.excluded).toEqual([]);
  });
  it("never counts a program address with no data (not a recognised pool) as a wallet", () => {
    const pda = findProgramAddress([u("vault")], anyAddress());
    const b = scenario([{ amount: pct(9), owner: pda, ownerAccount: null }]);
    expect(b.accounts[0]).toMatchObject({ kind: "unclassified", label: expect.stringMatching(/program address/) });
  });
  it("is unknown, not a pass, when unclassified accounts could push the top 10 over the threshold", () => {
    const b = scenario([{ amount: pct(30), owner: anyAddress(), ownerAccount: { program: anyAddress(), data: new Uint8Array(8) } }, { amount: pct(4), owner: wallet(), ownerAccount: sys() }]);
    const { l, check } = holdersCheck(b);
    expect(check.status).toBe("unknown");
    expect(check.detail).toMatch(/unclassified accounts could take it to 34%/);
    // Unknown holder data allows a cautious alert, never the stronger one.
    expect(checkVerdict("**Verdict:** Worth watching.", l)).toEqual([]);
    expect(checkVerdict("**Verdict:** Strong early signals.", l).length).toBeGreaterThan(0);
  });
  it("counts wallets on the curve with no SOL as wallets", () => {
    const b = scenario([{ amount: pct(2), owner: wallet(), ownerAccount: null }]);
    expect(b.accounts[0].kind).toBe("wallet");
  });
});

describe("when ownership can't be resolved", () => {
  it("keeps unreadable token accounts unclassified", () => {
    const b = scenario([{ amount: pct(40), owner: wallet(), unreadable: true }, { amount: pct(3), owner: wallet(), ownerAccount: sys() }]);
    expect(b.accounts[0]).toMatchObject({ kind: "unclassified", owner: null });
    expect(b.unclassifiedPct).toBe(40);
    expect(holdersCheck(b).check.status).toBe("unknown");
  });
  it("keeps accounts unclassified when the owner accounts couldn't be read", () => {
    const b = scenario([{ amount: pct(2), owner: wallet() }, { amount: pct(1), owner: wallet() }], { ownersUnread: true });
    expect(b.accounts.every((a) => a.kind === "unclassified")).toBe(true);
    expect(b.walletTop10Pct).toBe(0);
  });
  it("ignores a token account that belongs to another mint", () => {
    const b = scenario([{ amount: pct(5), owner: wallet(), ownerAccount: sys(), mint: anyAddress() }]);
    expect(b.accounts[0].kind).toBe("unclassified");
  });
});

describe("concentration after excluding protocol accounts", () => {
  it("adds up one owner's token accounts and flags high concentration among wallets", () => {
    const whale = wallet();
    const b = scenario([
      { amount: pct(50), owner: bondingCurveAddress(MINT), ownerAccount: { program: PUMP_PROGRAM, data: Uint8Array.from(BC_DISC) } },
      { amount: pct(15), owner: whale, ownerAccount: sys() },
      { amount: pct(14), owner: whale, ownerAccount: sys() },
      { amount: pct(1), owner: wallet(), ownerAccount: sys() },
    ]);
    expect(b.walletsCounted).toBe(2);
    expect(b.walletTop10Pct).toBe(30);
    const { l, check } = holdersCheck(b);
    expect(check.status).toBe("warn");
    expect(check.detail).toMatch(/^high concentration: top 10 wallets hold 30% of supply/);
    expect(checkVerdict("**Verdict:** Strong early signals.", l).some((i) => /warnings/.test(i.reason))).toBe(true);
    expect(checkVerdict("**Verdict:** Worth watching.", l)).toEqual([]);
  });
  it("allows for unlisted holders when Solana's list of 20 is full", () => {
    // 19 pool accounts and one wallet: up to 9 more unlisted wallets could each be as large as the smallest listed account.
    const holders: Holder[] = Array.from({ length: 19 }, () => ({ amount: pct(4), owner: RAYDIUM_V4_AUTHORITY, ownerAccount: sys() }));
    holders.push({ amount: pct(3), owner: wallet(), ownerAccount: sys() });
    const b = scenario(holders);
    expect(b.walletTop10Pct).toBe(3);
    expect(b.top10UpperBoundPct).toBe(30);
    expect(holdersCheck(b).check.status).toBe("unknown");
  });
  it("keeps the hard safety gates unchanged", () => {
    const b = scenario([{ amount: pct(2), owner: wallet(), ownerAccount: sys() }]);
    const { l } = holdersCheck(b);
    l.add("solana_mint_account", "rpc", { mintAuthority: "M111", freezeAuthority: null, decimals: 6, supply: SUPPLY, extensions: null });
    expect(alertBlockers(l).map((x) => x.kind)).toEqual(["authority"]);
  });
});

describe("SolanaRpc.holderBreakdown", () => {
  const curve = bondingCurveAddress(MINT);
  const curveAta = anyAddress();
  const w = wallet();
  const wAta = anyAddress();
  function rpc(fail?: string) {
    const f = (async (_url: string, init?: RequestInit) => {
      const { method, params } = JSON.parse(String(init?.body));
      const ok = (result: unknown) => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { status: 200 });
      if (method === fail) return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32602, message: "bad" } }), { status: 200 });
      if (method === "getAccountInfo") return ok({ value: { owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", data: { parsed: { type: "mint", info: { decimals: 6, supply: String(SUPPLY * 1e6), mintAuthority: null, freezeAuthority: null } } } } });
      if (method === "getTokenLargestAccounts") return ok({ value: [{ address: curveAta, uiAmount: pct(80) }, { address: wAta, uiAmount: pct(5) }] });
      if (method === "getMultipleAccounts" && params[1].encoding === "jsonParsed")
        return ok({ value: params[0].map((a: string) => ({ owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", data: { parsed: { type: "account", info: { owner: a === curveAta ? curve : w, mint: MINT, tokenAmount: { uiAmount: a === curveAta ? pct(80) : pct(5) } } } } })) });
      if (method === "getMultipleAccounts")
        return ok({ value: params[0].map((a: string) => (a === curve ? { owner: PUMP_PROGRAM, data: [Buffer.from(BC_DISC).toString("base64"), "base64"] } : { owner: SYSTEM_PROGRAM, data: ["", "base64"] })) });
      return new Response("{}", { status: 404 });
    }) as typeof fetch;
    return new SolanaRpc("http://rpc", f);
  }
  it("resolves owners over RPC and separates the bonding curve", async () => {
    const b = await rpc().holderBreakdown(MINT);
    expect(b.excluded).toEqual([expect.objectContaining({ label: "Pump.fun bonding curve", pctOfSupply: 80 })]);
    expect(b.walletTop10Pct).toBe(5);
  });
  it("leaves everything unclassified when owners can't be fetched", async () => {
    const b = await rpc("getMultipleAccounts").holderBreakdown(MINT);
    expect(b.accounts.every((a) => a.kind === "unclassified")).toBe(true);
    expect(b.unclassifiedPct).toBe(85);
  });
});
