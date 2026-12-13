import { createHash } from "node:crypto";

/**
 * Holder classification: which of a token's largest accounts are wallets, and which belong to a bonding curve or a
 * DEX pool. Pool and bonding-curve balances are left out of wallet concentration and reported on their own, as the
 * token balance the account holds (not as locked or withdrawable liquidity). Anything that can't be identified stays
 * unclassified: it is never counted as a wallet or as a pool.
 *
 * Program ids and account rules, each checked against the protocol's own published source:
 * - Pump.fun bonding curve: program 6EF8…F6P and the BondingCurve account discriminator, from the pump IDL in
 *   github.com/pump-fun/pump-public-docs (idl/pump.json). The coin's own curve is the PDA ["bonding-curve", mint].
 * - PumpSwap pool: program pAMM…XEA and the Pool discriminator (idl/pump_amm.json). The pool's token accounts are the
 *   pool_base_token_account and pool_quote_token_account stored in the Pool account (docs/PUMP_SWAP_README.md).
 * - Raydium AMM v4: program 675k…1Mp8; vault authority PDA ["amm authority"] (raydium-io/raydium-amm, processor.rs).
 * - Raydium CPMM: program CPMM…qKP1C; vault authority PDA ["vault_and_lp_mint_auth_seed"] (raydium-io/raydium-cp-swap).
 * - Raydium CLMM: program CAMM…rWqK; PoolState account (Anchor discriminator, packed layout) with token_vault_0/1 at
 *   bytes 137 and 169 (raydium-io/raydium-clmm, states/pool.rs).
 * - Orca Whirlpools: program whirL…tyCc; Whirlpool account with token_vault_a/b at bytes 133 and 213
 *   (orca-so/whirlpools, state/whirlpool.rs).
 * - Meteora DAMM v2: program cpamd…sGG; vault authority PDA ["pool_authority"] (MeteoraAg/damm-v2, constants.rs).
 * - Meteora DLMM: program LBUZ…xo; LbPair account (discriminator from the IDL) with reserve_x/y at bytes 152 and 184
 *   (MeteoraAg/dlmm-sdk, idls/dlmm.json).
 * For CLMM, Whirlpools, DLMM and PumpSwap the token account only counts as a pool when the owner is that program's pool
 * account (checked by its discriminator) and the token account is one of the vaults recorded in it. Anything else
 * owned by these programs (reward vaults, other program accounts) stays unclassified.
 */

export const PUMP_PROGRAM = "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P";
export const PUMP_AMM_PROGRAM = "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA";
export const SYSTEM_PROGRAM = "11111111111111111111111111111111";
const BONDING_CURVE_DISC = [23, 183, 248, 55, 96, 216, 172, 96];

/**
 * Pools whose vaults are owned by the pool account itself: the program, the pool account's discriminator
 * (sha256("account:<Name>")[0..8], the Anchor rule, which matches the discriminators in the Pump, PumpSwap and DLMM
 * IDLs) and the byte offsets of the two vault addresses in the pool account.
 */
const POOL_LAYOUTS: Record<string, { kind: HolderKind; label: string; name: string; disc: number[]; vaults: [number, number] }> = {
  [PUMP_AMM_PROGRAM]: { kind: "pumpswap_pool", label: "PumpSwap pool", name: "PumpSwap", disc: [241, 154, 109, 4, 17, 177, 109, 188], vaults: [139, 171] },
  CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK: { kind: "dex_pool", label: "Raydium CLMM pool", name: "Raydium CLMM", disc: [247, 237, 227, 245, 215, 195, 222, 70], vaults: [137, 169] },
  whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc: { kind: "dex_pool", label: "Orca Whirlpool", name: "Orca Whirlpools", disc: [63, 149, 209, 12, 225, 128, 99, 9], vaults: [133, 213] },
  LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo: { kind: "dex_pool", label: "Meteora DLMM pool", name: "Meteora DLMM", disc: [33, 11, 49, 98, 181, 101, 177, 13], vaults: [152, 184] },
};
/** How many bytes of each owner account to read: enough for every vault offset above. */
export const OWNER_DATA_LEN = 256;
/** Pool account layouts, exported for tests. */
export const POOL_LAYOUT = POOL_LAYOUTS;

/** DEX programs whose vaults are owned by one fixed program address (a PDA with no data). */
const AUTHORITY_SEEDS: { program: string; seed: string; label: string }[] = [
  { program: "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8", seed: "amm authority", label: "Raydium AMM v4 pool" },
  { program: "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C", seed: "vault_and_lp_mint_auth_seed", label: "Raydium CPMM pool" },
  { program: "cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG", seed: "pool_authority", label: "Meteora DAMM v2 pool" },
];

export type HolderKind = "wallet" | "bonding_curve" | "pumpswap_pool" | "dex_pool" | "unclassified";

// ---------- base58 ----------
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export function b58decode(s: string): Uint8Array {
  let n = 0n;
  for (const ch of s) {
    const i = B58.indexOf(ch);
    if (i < 0) throw new Error(`not base58: ${s}`);
    n = n * 58n + BigInt(i);
  }
  const out: number[] = [];
  while (n > 0n) { out.unshift(Number(n & 0xffn)); n >>= 8n; }
  for (const ch of s) { if (ch !== "1") break; out.unshift(0); }
  return Uint8Array.from(out);
}

export function b58encode(b: Uint8Array): string {
  let n = 0n;
  for (const x of b) n = (n << 8n) | BigInt(x);
  let s = "";
  while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const x of b) { if (x !== 0) break; s = "1" + s; }
  return s;
}

/** A 32-byte public key, or null if the string isn't one. */
export function pubkeyBytes(s: string): Uint8Array | null {
  try {
    const b = b58decode(s);
    return b.length === 32 ? b : null;
  } catch {
    return null;
  }
}

// ---------- ed25519: on-curve test and program-derived addresses ----------
const P = 2n ** 255n - 19n;
const mod = (a: bigint) => ((a % P) + P) % P;
function pow(b: bigint, e: bigint): bigint {
  let r = 1n;
  b = mod(b);
  while (e > 0n) { if (e & 1n) r = (r * b) % P; b = (b * b) % P; e >>= 1n; }
  return r;
}
const D = mod(-121665n * pow(121666n, P - 2n));

/**
 * Whether 32 bytes decode to a point on the ed25519 curve, as Solana decides it (curve25519-dalek's decompress).
 * Keypair wallets are on the curve; program-derived addresses are off it and have no private key.
 */
export function isOnCurve(bytes: Uint8Array): boolean {
  if (bytes.length !== 32) return false;
  let y = 0n;
  for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(bytes[i]);
  y = mod(y & ((1n << 255n) - 1n));
  const y2 = (y * y) % P;
  const u = mod(y2 - 1n);
  const v = mod(D * y2 + 1n);
  if (v === 0n) return u === 0n;
  const w = (u * pow(v, P - 2n)) % P;
  if (w === 0n) return true;
  return pow(w, (P - 1n) / 2n) === 1n;
}

/** Solana's find_program_address: the first bump from 255 down that gives an off-curve address. */
export function findProgramAddress(seeds: Uint8Array[], programId: string): string {
  const program = pubkeyBytes(programId);
  if (!program) throw new Error(`bad program id ${programId}`);
  for (let bump = 255; bump >= 0; bump--) {
    const h = createHash("sha256");
    for (const s of seeds) h.update(s);
    h.update(Uint8Array.of(bump));
    h.update(program);
    h.update("ProgramDerivedAddress");
    const out = new Uint8Array(h.digest());
    if (!isOnCurve(out)) return b58encode(out);
  }
  throw new Error("no program address found");
}

const utf8 = (s: string) => new TextEncoder().encode(s);
let authorities: Map<string, string> | null = null;
/** The fixed vault-authority addresses, derived once. */
function authorityLabels(): Map<string, string> {
  if (!authorities) authorities = new Map(AUTHORITY_SEEDS.map((a) => [findProgramAddress([utf8(a.seed)], a.program), a.label]));
  return authorities;
}

const curves = new Map<string, string>();
export function bondingCurveAddress(mint: string): string {
  const hit = curves.get(mint);
  if (hit) return hit;
  const m = pubkeyBytes(mint);
  if (!m) throw new Error(`bad mint ${mint}`);
  const a = findProgramAddress([utf8("bonding-curve"), m], PUMP_PROGRAM);
  curves.set(mint, a);
  return a;
}

// ---------- classification ----------

/** A large token account as getTokenLargestAccounts lists it. */
export interface LargeAccount { account: string; amount: number }
/** The token account itself, read with jsonParsed (null if missing or unreadable). */
export interface TokenAccountInfo { owner: string; mint: string; amount: number }
/** The owner's account: which program owns it and the first bytes of its data (null if it doesn't exist). */
export interface OwnerAccountInfo { program: string; data: Uint8Array }

export interface ClassifiedAccount {
  account: string;
  owner: string | null;
  amount: number;
  pctOfSupply: number;
  kind: HolderKind;
  /** What it is (for pools and curves) or why it couldn't be classified. */
  label: string;
}

export interface HolderBreakdown {
  supply: number;
  /**
   * True when every token account of the mint was read and their balances add up to the supply. Only then is the
   * top 10 measured across all holders. Otherwise the figures come from Solana's 20 largest token accounts and are
   * an estimate: a wallet holding through several smaller accounts can be missed.
   */
  complete: boolean;
  /** Token accounts the figures are built from (all the mint's accounts when complete, up to 20 otherwise). */
  accountsListed: number;
  /** When complete: how many token accounts and distinct owners the mint has. */
  accountsScanned: number | null;
  ownersScanned: number | null;
  /** Top 10 wallet owners' share of total supply, with each owner's token accounts added together. A lower bound when not complete. */
  walletTop10Pct: number;
  /** When complete: the most the top 10 holders could hold if every unclassified owner were a wallet. Null for an estimate. */
  top10UpperBoundPct: number | null;
  walletsCounted: number;
  /** Supply held by bonding curves and pools, left out of wallet concentration. Token balances only, not liquidity. */
  excluded: { label: string; kind: HolderKind; amount: number; pctOfSupply: number; accounts: string[] }[];
  excludedPct: number;
  unclassifiedPct: number;
  accounts: ClassifiedAccount[];
  note: string;
}

const startsWith = (data: Uint8Array, disc: number[]) => disc.every((b, i) => data[i] === b);
const r4 = (n: number) => Math.round(n * 10_000) / 10_000;

/** Classify one token account from what the chain says about it and its owner. Pure, so it can be tested offline. */
export function classifyAccount(
  mint: string,
  row: LargeAccount,
  token: TokenAccountInfo | null,
  owner: OwnerAccountInfo | null | undefined,
): { kind: HolderKind; owner: string | null; label: string } {
  if (!token) return { kind: "unclassified", owner: null, label: "token account couldn't be read, so its owner is unknown" };
  if (token.mint !== mint) return { kind: "unclassified", owner: token.owner, label: "token account is not for this mint" };
  const o = token.owner;
  if (o === bondingCurveAddress(mint)) return { kind: "bonding_curve", owner: o, label: "Pump.fun bonding curve" };
  const authority = authorityLabels().get(o);
  if (authority) return { kind: "dex_pool", owner: o, label: authority };
  if (owner === undefined) return { kind: "unclassified", owner: o, label: "owner account couldn't be read" };
  if (owner) {
    if (owner.program === PUMP_PROGRAM && startsWith(owner.data, BONDING_CURVE_DISC))
      return { kind: "bonding_curve", owner: o, label: "Pump.fun bonding curve (another coin's curve holding this token)" };
    const pool = POOL_LAYOUTS[owner.program];
    if (pool) {
      if (!startsWith(owner.data, pool.disc)) return { kind: "unclassified", owner: o, label: `owned by a ${pool.name} account that isn't a pool` };
      const vaults = pool.vaults.map((at) => (owner.data.length >= at + 32 ? b58encode(owner.data.slice(at, at + 32)) : null));
      if (vaults.includes(row.account)) return { kind: pool.kind, owner: o, label: pool.label };
      return { kind: "unclassified", owner: o, label: `owned by a ${pool.label} but not one of its vaults` };
    }
    if (owner.program !== SYSTEM_PROGRAM) return { kind: "unclassified", owner: o, label: `owned by an account of program ${owner.program}` };
  }
  const ob = pubkeyBytes(o);
  if (!ob) return { kind: "unclassified", owner: o, label: "owner address unreadable" };
  if (!isOnCurve(ob)) return { kind: "unclassified", owner: o, label: "owned by a program address that isn't a recognised pool" };
  return { kind: "wallet", owner: o, label: "wallet" };
}

/** Put the classified accounts together into wallet concentration, excluded supply and unclassified supply. */
export function breakdown(
  mint: string, supply: number, rows: LargeAccount[], tokens: (TokenAccountInfo | null)[], owners: Map<string, OwnerAccountInfo | null>,
  scan: { complete: boolean; accountsScanned?: number; ownersScanned?: number } = { complete: false },
): HolderBreakdown {
  const pct = (a: number) => (supply > 0 ? (a / supply) * 100 : 0);
  const accounts: ClassifiedAccount[] = rows.map((row, i) => {
    const t = tokens[i] ?? null;
    const c = classifyAccount(mint, row, t, t ? owners.get(t.owner) : null);
    const amount = t?.amount ?? row.amount;
    return { account: row.account, owner: c.owner, amount, pctOfSupply: r4(pct(amount)), kind: c.kind, label: c.label };
  });

  const byOwner = (kind: HolderKind) => {
    const m = new Map<string, number>();
    for (const a of accounts.filter((x) => x.kind === kind)) m.set(a.owner ?? a.account, (m.get(a.owner ?? a.account) ?? 0) + a.amount);
    return [...m.values()];
  };
  const wallets = byOwner("wallet").sort((a, b) => b - a);
  const unclassified = byOwner("unclassified");
  const walletTop10 = wallets.slice(0, 10).reduce((s, a) => s + a, 0);
  // Only a full scan bounds the top 10: from a sample, unlisted accounts (even of an owner already seen) could add any amount.
  const upper = scan.complete ? [...wallets, ...unclassified].sort((a, b) => b - a).slice(0, 10).reduce((s, a) => s + a, 0) : null;

  const groups = new Map<string, HolderBreakdown["excluded"][number]>();
  for (const a of accounts.filter((x) => x.kind !== "wallet" && x.kind !== "unclassified")) {
    const g = groups.get(a.label) ?? { label: a.label, kind: a.kind, amount: 0, pctOfSupply: 0, accounts: [] };
    g.amount += a.amount;
    g.accounts.push(a.account);
    groups.set(a.label, g);
  }
  const excluded = [...groups.values()].map((g) => ({ ...g, pctOfSupply: r4(pct(g.amount)) })).sort((a, b) => b.amount - a.amount);
  return {
    supply,
    complete: scan.complete,
    accountsListed: rows.length,
    accountsScanned: scan.accountsScanned ?? null,
    ownersScanned: scan.ownersScanned ?? null,
    walletTop10Pct: r4(pct(walletTop10)),
    top10UpperBoundPct: upper === null ? null : r4(pct(upper)),
    walletsCounted: wallets.length,
    excluded,
    excludedPct: r4(excluded.reduce((s, g) => s + g.pctOfSupply, 0)),
    unclassifiedPct: r4(pct(unclassified.reduce((s, a) => s + a, 0))),
    accounts,
    note:
      (scan.complete ? "Every token account of the mint read and added up per owner. " : "Estimate from Solana's 20 largest token accounts: a full holder list wasn't available. ") +
      "Token accounts resolved to their owners. Bonding-curve and pool balances are token balances held by those programs, " +
      "left out of wallet concentration; they are not a statement that the liquidity is locked or withdrawable. " +
      "Unclassified accounts are not counted as wallets. Exchange wallets can't be told apart from other wallets.",
  };
}
