import { createHash, generateKeyPairSync, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { EvidenceLedger } from "../src/evidence.js";
import {
  b58decode, b58encode, bondingCurveAddress, breakdown, classifyAccount, findProgramAddress, isOnCurve,
  OWNER_DATA_LEN, POOL_LAYOUT, PUMP_AMM_PROGRAM, PUMP_PROGRAM, SYSTEM_PROGRAM, type OwnerAccountInfo, type TokenAccountInfo,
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
const CLMM = "CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK";
const DLMM = "LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo";
/** Anchor's account discriminator: the first 8 bytes of sha256("account:<Name>"). */
const anchorDisc = (name: string) => [...createHash("sha256").update(`account:${name}`).digest().subarray(0, 8)];
/**
 * A pool account's first bytes as the program stores them: its discriminator, the token mints and the two vault
 * addresses at their offsets. Whirlpool (orca-so/whirlpools state/whirlpool.rs, Borsh): token_mint_a 101,
 * token_vault_a 133, token_mint_b 181, token_vault_b 213. Raydium CLMM PoolState (raydium-clmm states/pool.rs,
 * packed): token_mint_0 73, token_mint_1 105, token_vault_0 137, token_vault_1 169. Meteora DLMM LbPair
 * (dlmm-sdk idls/dlmm.json): token_x_mint 88, token_y_mint 120, reserve_x 152, reserve_y 184.
 */
const LAYOUTS = {
  whirlpool: { program: WHIRLPOOL, name: "Whirlpool", mints: [101, 181], vaults: [133, 213] },
  clmm: { program: CLMM, name: "PoolState", mints: [73, 105], vaults: [137, 169] },
  dlmm: { program: DLMM, name: "LbPair", mints: [88, 120], vaults: [152, 184] },
} as const;
function poolAccount(kind: keyof typeof LAYOUTS, vaultA: string, vaultB: string, disc: number[] = anchorDisc(LAYOUTS[kind].name)): OwnerAccountInfo {
  const L = LAYOUTS[kind];
  const d = new Uint8Array(OWNER_DATA_LEN);
  d.set(disc, 0);
  d.set(b58decode(MINT), L.mints[0]);
  d.set(b58decode("So11111111111111111111111111111111111111112"), L.mints[1]);
  d.set(b58decode(vaultA), L.vaults[0]);
  d.set(b58decode(vaultB), L.vaults[1]);
  return { program: L.program, data: d };
}

/** Build a scenario: each holder is a token account with an owner, and what the owner's account looks like. */
type Holder = { amount: number; owner: string; ownerAccount?: OwnerAccountInfo | null; account?: string; mint?: string; unreadable?: boolean };
/** By default the holders are the mint's full list of token accounts; complete: false makes them Solana's sample of 20. */
function scenario(holders: Holder[], opts: { ownersUnread?: boolean; complete?: boolean } = {}) {
  const rows = holders.map((h) => ({ account: h.account ?? anyAddress(), amount: h.amount }));
  const tokens: (TokenAccountInfo | null)[] = holders.map((h) => (h.unreadable ? null : { owner: h.owner, mint: h.mint ?? MINT, amount: h.amount }));
  const owners = new Map<string, OwnerAccountInfo | null>();
  if (!opts.ownersUnread) for (const h of holders) owners.set(h.owner, h.ownerAccount ?? null);
  return breakdown(MINT, SUPPLY, rows, tokens, owners, { complete: opts.complete ?? true, accountsScanned: rows.length, ownersScanned: new Set(holders.map((h) => h.owner)).size });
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
  it("uses the account discriminators the programs define", () => {
    // The DLMM, PumpSwap and Pump.fun values are the ones in their published IDLs; all follow Anchor's rule.
    expect(POOL_LAYOUT[DLMM].disc).toEqual([33, 11, 49, 98, 181, 101, 177, 13]);
    expect(POOL_LAYOUT[DLMM].disc).toEqual(anchorDisc("LbPair"));
    expect(POOL_LAYOUT[PUMP_AMM_PROGRAM].disc).toEqual(anchorDisc("Pool"));
    expect(BC_DISC).toEqual(anchorDisc("BondingCurve"));
    expect(POOL_LAYOUT[WHIRLPOOL].disc).toEqual(anchorDisc("Whirlpool"));
    expect(POOL_LAYOUT[CLMM].disc).toEqual(anchorDisc("PoolState"));
  });
  it("excludes several DEX pools, each matched against the vaults its pool account records, and groups them by protocol", () => {
    const [wv, dv, cv] = [anyAddress(), anyAddress(), anyAddress()];
    const b = scenario([
      { amount: pct(10), owner: RAYDIUM_V4_AUTHORITY, ownerAccount: sys() },
      { amount: pct(6), owner: CPMM_AUTHORITY, ownerAccount: null },
      { amount: pct(4), owner: anyAddress(), account: wv, ownerAccount: poolAccount("whirlpool", wv, anyAddress()) },
      { amount: pct(3), owner: DAMM_V2_AUTHORITY, ownerAccount: null },
      { amount: pct(2), owner: anyAddress(), account: dv, ownerAccount: poolAccount("dlmm", anyAddress(), dv) },
      { amount: pct(1), owner: anyAddress(), account: cv, ownerAccount: poolAccount("clmm", cv, anyAddress()) },
      { amount: pct(5), owner: wallet(), ownerAccount: sys() },
    ]);
    expect(b.excluded.map((g) => g.label)).toEqual(["Raydium AMM v4 pool", "Raydium CPMM pool", "Orca Whirlpool", "Meteora DAMM v2 pool", "Meteora DLMM pool", "Raydium CLMM pool"]);
    expect(b.excludedPct).toBe(26);
    expect(b.walletTop10Pct).toBe(5);
    expect(b.unclassifiedPct).toBe(0);
  });
  for (const kind of ["whirlpool", "clmm", "dlmm"] as const) {
    it(`keeps a ${kind} program account unclassified unless it is a pool and the token account is one of its vaults`, () => {
      const vault = anyAddress();
      const mk = (owner: OwnerAccountInfo | null) => classifyAccount(MINT, { account: vault, amount: 1 }, { owner: anyAddress(), mint: MINT, amount: 1 }, owner);
      expect(mk(poolAccount(kind, vault, anyAddress())).kind).toBe("dex_pool");
      expect(mk(poolAccount(kind, anyAddress(), vault)).kind).toBe("dex_pool");
      // A pool, but this token account isn't one of its two vaults (a reward vault, say).
      expect(mk(poolAccount(kind, anyAddress(), anyAddress()))).toMatchObject({ kind: "unclassified", label: expect.stringMatching(/not one of its vaults/) });
      // Owned by the program but not a pool account (wrong discriminator), even with the vault in place.
      expect(mk(poolAccount(kind, vault, anyAddress(), [1, 2, 3, 4, 5, 6, 7, 8]))).toMatchObject({ kind: "unclassified", label: expect.stringMatching(/isn't a pool/) });
      // A pool account cut short before its vault fields.
      const short = poolAccount(kind, vault, anyAddress());
      expect(mk({ program: short.program, data: short.data.slice(0, 100) }).kind).toBe("unclassified");
      // Another program's pool layout doesn't count.
      const other = kind === "whirlpool" ? "clmm" : "whirlpool";
      expect(mk({ program: LAYOUTS[kind].program, data: poolAccount(other, vault, anyAddress()).data }).kind).toBe("unclassified");
    });
  }
  it("no longer takes a pool program's id alone as proof of a pool", () => {
    const b = scenario([
      { amount: pct(4), owner: anyAddress(), ownerAccount: { program: WHIRLPOOL, data: new Uint8Array(8) } },
      { amount: pct(2), owner: anyAddress(), ownerAccount: { program: DLMM, data: new Uint8Array(8) } },
      { amount: pct(1), owner: anyAddress(), ownerAccount: { program: CLMM, data: new Uint8Array(8) } },
    ]);
    expect(b.excluded).toEqual([]);
    expect(b.unclassifiedPct).toBe(7);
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
  it("treats Solana's 20 largest accounts as an estimate, never a pass", () => {
    const holders: Holder[] = Array.from({ length: 20 }, () => ({ amount: pct(1), owner: wallet(), ownerAccount: sys() }));
    const sample = scenario(holders, { complete: false });
    expect(sample).toMatchObject({ complete: false, walletTop10Pct: 10, top10UpperBoundPct: null });
    expect(sample.note).toMatch(/^Estimate/);
    const { l, check } = holdersCheck(sample);
    expect(check.status).toBe("unknown");
    expect(check.detail).toMatch(/full holder list wasn't available/);
    expect(checkVerdict("**Verdict:** Strong early signals.", l).length).toBeGreaterThan(0);
    expect(checkVerdict("**Verdict:** Worth watching.", l)).toEqual([]);
    // The same accounts read as the full list pass.
    const all = scenario(holders);
    expect(all).toMatchObject({ complete: true, walletTop10Pct: 10, top10UpperBoundPct: 10 });
    expect(holdersCheck(all).check.status).toBe("pass");
  });
  it("still flags high concentration from a sample, since what it sees is a lower bound", () => {
    const b = scenario([{ amount: pct(31), owner: wallet(), ownerAccount: sys() }], { complete: false });
    expect(holdersCheck(b).check).toMatchObject({ status: "warn", detail: expect.stringMatching(/at least 31%/) });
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
  it("marks the result an estimate when the RPC won't list every token account", async () => {
    const b = await rpc().holderBreakdown(MINT);
    expect(b).toMatchObject({ complete: false, top10UpperBoundPct: null, accountsScanned: null });
  });
});

describe("SolanaRpc.holderBreakdown over every token account", () => {
  const curve = bondingCurveAddress(MINT);
  const whale = wallet();
  const others = Array.from({ length: 14 }, () => wallet());
  /** A token account as getProgramAccounts returns it with dataSlice {offset 32, length 40}: owner, then the raw u64 amount. */
  const acc = (owner: string, pctOfSupply: number) => {
    const b = Buffer.alloc(40);
    Buffer.from(b58decode(owner)).copy(b, 0);
    b.writeBigUInt64LE(BigInt(Math.round(pct(pctOfSupply) * 1e6)), 32);
    return { pubkey: anyAddress(), account: { data: [b.toString("base64"), "base64"], owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" } };
  };
  // The whale holds 30% through 30 accounts of 1% each, none of them among the 20 largest on their own.
  const list = [acc(curve, 40), ...Array.from({ length: 30 }, () => acc(whale, 1)), ...others.map((o) => acc(o, 2)), acc(wallet(), 2)];
  function rpc(o: { list?: unknown; listError?: boolean } = {}) {
    const seen: { method: string; params: any }[] = [];
    const f = (async (_url: string, init?: RequestInit) => {
      const { method, params } = JSON.parse(String(init?.body));
      seen.push({ method, params });
      const ok = (result: unknown) => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { status: 200 });
      if (method === "getAccountInfo") return ok({ value: { owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", data: { parsed: { type: "mint", info: { decimals: 6, supply: String(SUPPLY * 1e6), mintAuthority: null, freezeAuthority: null } } } } });
      if (method === "getProgramAccounts") return o.listError ? new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32010, message: "excluded from account secondary indexes" } }), { status: 200 }) : ok(o.list ?? list);
      if (method === "getTokenLargestAccounts") return ok({ value: [] });
      if (method === "getMultipleAccounts")
        return ok({ value: params[0].map((a: string) => (a === curve ? { owner: PUMP_PROGRAM, data: [Buffer.from(BC_DISC).toString("base64"), "base64"] } : { owner: SYSTEM_PROGRAM, data: ["", "base64"] })) });
      return new Response("{}", { status: 404 });
    }) as typeof fetch;
    return { r: new SolanaRpc("http://rpc", f), seen };
  }
  it("adds up each owner's token accounts across the full list and measures the real top 10", async () => {
    const { r, seen } = rpc();
    const b = await r.holderBreakdown(MINT);
    expect(b).toMatchObject({ complete: true, accountsScanned: 46, ownersScanned: 17 });
    // The whale's 30 small accounts add up to 30%; nine more wallets of 2% make the top 10 48%.
    expect(b.walletTop10Pct).toBe(48);
    expect(b.top10UpperBoundPct).toBe(48);
    expect(b.excluded).toEqual([expect.objectContaining({ label: "Pump.fun bonding curve", pctOfSupply: 40 })]);
    const gpa = seen.find((x) => x.method === "getProgramAccounts")!;
    expect(gpa.params[0]).toBe("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
    expect(gpa.params[1].filters).toEqual([{ dataSize: 165 }, { memcmp: { offset: 0, bytes: MINT } }]);
    expect(holdersCheck(b).check.status).toBe("warn");
  });
  it("falls back to the 20 largest accounts, as an estimate, when the RPC refuses the full list", async () => {
    const b = await rpc({ listError: true }).r.holderBreakdown(MINT);
    expect(b.complete).toBe(false);
  });
  it("doesn't take a list that doesn't add up to the supply as complete", async () => {
    const b = await rpc({ list: list.slice(0, 10) }).r.holderBreakdown(MINT);
    expect(b.complete).toBe(false);
  });
});
