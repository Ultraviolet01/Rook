import { getJson, type FetchLike } from "./http.js";
import { b58encode, breakdown, classifyAccount, OWNER_DATA_LEN, type HolderBreakdown, type OwnerAccountInfo, type TokenAccountInfo } from "./holders.js";

export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
export const WSOL_MINT = "So11111111111111111111111111111111111111112";

/** Minimal Solana JSON-RPC reads, used to verify CoinGecko's security fields straight from chain. */
export const PUBLIC_RPC = "https://api.mainnet-beta.solana.com";

/** An RPC endpoint's address without its key: providers put API keys in the query or the path. */
export function rpcLabel(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "solana-rpc";
  }
}

/** A failure worth trying the next endpoint for: network errors, rate limits, server errors. */
class EndpointError extends Error {}

/** About 60,000 token accounts (roughly 150 bytes each in the response). Bigger lists are refused, not parsed. */
export const MAX_LIST_BYTES = 8 * 1024 * 1024;

/** A response body as text, aborting once it passes `max` bytes, so one huge answer can't exhaust memory. */
export async function readCapped(res: Response, max: number): Promise<string> {
  const len = Number(res.headers.get("content-length") ?? NaN);
  if (Number.isFinite(len) && len > max) { await res.body?.cancel(); throw new Error(`response too large (${len} bytes)`); }
  if (!res.body) return await res.text();
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) { await reader.cancel(); throw new Error(`response too large (over ${max} bytes)`); }
    parts.push(value);
  }
  return Buffer.concat(parts).toString("utf8");
}

export class SolanaRpc {
  readonly urls: string[];
  /** Endpoints that failed recently are skipped until this time (ms). */
  private resting = new Map<number, number>();
  private last = 0;

  /**
   * One or more endpoints, comma-separated, in order of preference. The public mainnet endpoint is always
   * kept as the last fallback. A failing or rate-limited endpoint is rested for a minute while the next one serves.
   */
  constructor(urls: string | string[], private f: FetchLike = fetch, private now: () => number = Date.now) {
    const list = (Array.isArray(urls) ? urls : urls.split(",")).map((u) => u.trim()).filter(Boolean);
    if (!list.includes(PUBLIC_RPC)) list.push(PUBLIC_RPC);
    this.urls = list;
  }

  /** The endpoint that answered last, without its key; this is what memos cite. */
  get url(): string {
    return rpcLabel(this.urls[this.last]);
  }

  /** JSON-RPC call. Tries each endpoint in order (skipping rested ones), then retries the round with backoff. */
  async call(method: string, params: unknown[], tries = 3, delayMs = 800): Promise<unknown> {
    let lastErr: Error | null = null;
    for (let round = 1; round <= tries; round++) {
      const t = this.now();
      const order = this.urls.map((_, i) => i).filter((i) => (this.resting.get(i) ?? 0) <= t);
      for (const i of order.length ? order : this.urls.map((_, i) => i)) {
        try {
          const r = await this.once(this.urls[i], method, params);
          this.last = i;
          return r;
        } catch (e) {
          if (!(e instanceof EndpointError)) throw e; // the request itself is wrong: another endpoint won't help
          lastErr = e;
          this.resting.set(i, this.now() + 60_000);
        }
      }
      if (round < tries) await new Promise((r) => setTimeout(r, delayMs * 2 ** (round - 1)));
    }
    throw new Error(lastErr?.message ?? `Solana RPC ${method} failed`);
  }

  private async once(url: string, method: string, params: unknown[]): Promise<unknown> {
    const where = rpcLabel(url);
    let res: Response;
    try {
      res = (await this.f(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      })) as Response;
    } catch (e) {
      throw new EndpointError(`Solana RPC ${method} failed at ${where}: ${(e as Error).message}`);
    }
    let body: { result?: unknown; error?: { code?: number; message: string } };
    try {
      body = (await res.json()) as typeof body;
    } catch {
      throw new EndpointError(`Solana RPC ${method} failed at ${where}: HTTP ${res.status}`);
    }
    const msg = body.error?.message ?? `HTTP ${res.status}`;
    if (res.status === 429 || res.status >= 500 || res.status === 401 || res.status === 403 || /too many requests|rate limit/i.test(msg))
      throw new EndpointError(`Solana RPC ${method} failed at ${where}: ${msg}`);
    if (!res.ok || body.error) throw new Error(`Solana RPC ${method} failed: ${msg}`);
    return body.result;
  }

  /** Mint account: authorities, supply, decimals, and which token program owns it. */
  async mint(address: string) {
    const r = (await this.call("getAccountInfo", [address, { encoding: "jsonParsed" }])) as {
      value: null | { owner: string; data: { parsed?: { type: string; info: Record<string, unknown> } } };
    };
    if (!r.value) throw new Error(`No account found at ${address}`);
    const parsed = r.value.data.parsed;
    if (!parsed || parsed.type !== "mint") throw new Error(`${address} is not an SPL token mint`);
    const info = parsed.info;
    const decimals = Number(info.decimals);
    const supplyRaw = String(info.supply);
    return {
      tokenProgram: r.value.owner,
      mintAuthority: (info.mintAuthority as string | null) ?? null,
      freezeAuthority: (info.freezeAuthority as string | null) ?? null,
      decimals,
      supply: Number(BigInt(supplyRaw)) / 10 ** decimals,
      extensions: info.extensions ?? null,
      riskyExtensions: riskyExtensions(info.extensions),
    };
  }

  /** Recent signatures for an address, newest first. */
  async signatures(address: string, limit = 1000): Promise<{ signature: string; blockTime: number | null }[]> {
    return (await this.call("getSignaturesForAddress", [address, { limit }])) as { signature: string; blockTime: number | null }[];
  }

  /** How much of a token a wallet holds, summed over its token accounts (both token programs). */
  async holding(owner: string, mint: string): Promise<number> {
    const r = (await this.call("getTokenAccountsByOwner", [owner, { mint }, { encoding: "jsonParsed" }])) as {
      value: { account: { data: { parsed?: { info?: { tokenAmount?: { uiAmount: number | null } } } } } }[];
    };
    return r.value.reduce((s, a) => s + (a.account.data.parsed?.info?.tokenAmount?.uiAmount ?? 0), 0);
  }

  /** The wallet's token accounts for one mint (both token programs). */
  async tokenAccounts(owner: string, mint: string): Promise<string[]> {
    const r = (await this.call("getTokenAccountsByOwner", [owner, { mint }, { encoding: "jsonParsed" }])) as { value: { pubkey: string }[] };
    return r.value.map((a) => a.pubkey);
  }

  /** A confirmed transaction, parsed (null if the node no longer has it). */
  async transaction(signature: string): Promise<ParsedTx | null> {
    return (await this.call("getTransaction", [signature, { encoding: "jsonParsed", maxSupportedTransactionVersion: 0, commitment: "confirmed" }])) as ParsedTx | null;
  }

  /** SOL balance of a wallet, in SOL. */
  async solBalance(owner: string): Promise<number> {
    const r = (await this.call("getBalance", [owner])) as { value: number };
    return r.value / 1e9;
  }

  /** Every token a wallet holds (both token programs), summed per mint. Zero balances are dropped. */
  async walletTokens(owner: string): Promise<{ mint: string; amount: number }[]> {
    const byMint = new Map<string, number>();
    for (const programId of [TOKEN_PROGRAM, TOKEN_2022_PROGRAM]) {
      const r = (await this.call("getTokenAccountsByOwner", [owner, { programId }, { encoding: "jsonParsed" }])) as {
        value: { account: { data: { parsed?: { info?: { mint?: string; tokenAmount?: { uiAmount: number | null } } } } } }[];
      };
      for (const a of r.value) {
        const info = a.account.data.parsed?.info;
        const amt = info?.tokenAmount?.uiAmount ?? 0;
        if (info?.mint && amt > 0) byMint.set(info.mint, (byMint.get(info.mint) ?? 0) + amt);
      }
    }
    return [...byMint].map(([mint, amount]) => ({ mint, amount }));
  }

  /** Top 20 token accounts and their share of supply. */
  async largestAccounts(address: string, supply: number) {
    const r = (await this.call("getTokenLargestAccounts", [address])) as {
      value: { address: string; uiAmount: number | null }[];
    };
    const rows = r.value.map((a) => ({
      account: a.address,
      amount: a.uiAmount ?? 0,
      pctOfSupply: supply > 0 ? round(((a.uiAmount ?? 0) / supply) * 100, 4) : null,
    }));
    const top10 = rows.slice(0, 10).reduce((s, a) => s + a.amount, 0);
    return {
      note: "Token accounts, not wallets: an account may belong to a pool, exchange or program.",
      top10PctOfSupply: supply > 0 ? round((top10 / supply) * 100, 4) : null,
      accounts: rows,
    };
  }

  /** getMultipleAccounts in chunks of 100, in the order asked. */
  async multipleAccounts(addresses: string[], config: Record<string, unknown>): Promise<(null | { owner: string; data: unknown })[]> {
    const out: (null | { owner: string; data: unknown })[] = [];
    for (let i = 0; i < addresses.length; i += 100) {
      const r = (await this.call("getMultipleAccounts", [addresses.slice(i, i + 100), config])) as { value: (null | { owner: string; data: unknown })[] };
      out.push(...r.value);
    }
    return out;
  }

  /**
   * Every token account of a mint (getProgramAccounts filtered by mint), as owner and balance. Throws unless the
   * balances add up to the supply, so a partial answer is never taken for a complete one.
   */
  async allTokenAccounts(mint: string, tokenProgram: string, decimals: number, supply: number): Promise<{ account: string; owner: string; amount: number }[]> {
    const filters: unknown[] = [{ memcmp: { offset: 0, bytes: mint } }];
    if (tokenProgram === TOKEN_PROGRAM) filters.unshift({ dataSize: 165 });
    const r = await this.listAccounts(tokenProgram, { encoding: "base64", filters, dataSlice: { offset: 32, length: 40 } });
    const scale = 10 ** decimals;
    const out = (r as { pubkey: string; account: { data: [string, string] } }[]).map((a) => {
      const b = Buffer.from(a.account.data[0], "base64");
      if (b.length < 40) throw new Error("getProgramAccounts returned a short account");
      return { account: a.pubkey, owner: b58encode(new Uint8Array(b.subarray(0, 32))), amount: Number(b.readBigUInt64LE(32)) / scale };
    });
    const total = out.reduce((s, a) => s + a.amount, 0);
    if (supply > 0 && Math.abs(total - supply) > supply * 0.001) throw new Error(`token accounts add up to ${total}, not the supply ${supply}: list incomplete`);
    return out;
  }

  /**
   * getProgramAccounts, tried once on each endpoint with a time limit. Many endpoints refuse it for the token
   * programs or answer slowly for big tokens, so a failure here doesn't rest the endpoint for other calls.
   */
  private async listAccounts(programId: string, config: Record<string, unknown>, timeoutMs = 20_000): Promise<unknown[]> {
    let lastErr = "no endpoint answered";
    for (const url of this.urls) {
      try {
        const res = (await this.f(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getProgramAccounts", params: [programId, config] }),
          signal: AbortSignal.timeout(timeoutMs),
        })) as Response;
        // Big tokens have hundreds of thousands of accounts: the full list would not fit in this server's memory.
        // Read at most MAX_LIST_BYTES and give up past it; the caller then uses the 20-largest estimate.
        const body = JSON.parse(await readCapped(res, MAX_LIST_BYTES)) as { result?: unknown; error?: { message: string } };
        if (res.ok && Array.isArray(body.result)) return body.result;
        lastErr = body.error?.message ?? `HTTP ${res.status}`;
      } catch (e) {
        lastErr = (e as Error).message;
      }
    }
    throw new Error(`getProgramAccounts unavailable: ${lastErr}`);
  }

  /** Owner accounts (program and first bytes of data), into the map. Missing accounts are null. */
  private async ownerInfos(keys: string[], into: Map<string, OwnerAccountInfo | null>): Promise<void> {
    const raw = await this.multipleAccounts(keys, { encoding: "base64", dataSlice: { offset: 0, length: OWNER_DATA_LEN } });
    raw.forEach((a, i) => {
      const b64 = Array.isArray(a?.data) ? String(a.data[0]) : "";
      into.set(keys[i], a ? { program: a.owner, data: new Uint8Array(Buffer.from(b64, "base64")) } : null);
    });
  }

  /**
   * Holders resolved to owners and classified (wallet, bonding curve, pool, unclassified). Reads every token account
   * of the mint when the RPC allows it; otherwise falls back to the 20 largest accounts and marks the result as an
   * estimate. Owners that can't be read stay unclassified rather than being counted as wallets.
   */
  async holderBreakdown(mint: string): Promise<HolderBreakdown> {
    const m = await this.mint(mint);
    let all: { account: string; owner: string; amount: number }[] | null = null;
    try {
      all = await this.allTokenAccounts(mint, m.tokenProgram, m.decimals, m.supply);
    } catch { /* fall back to the largest accounts, as an estimate */ }
    if (all) {
      const byOwner = new Map<string, { account: string; owner: string; amount: number }[]>();
      for (const a of all) { const l = byOwner.get(a.owner); if (l) l.push(a); else byOwner.set(a.owner, [a]); }
      const total = (o: string) => byOwner.get(o)!.reduce((s, a) => s + a.amount, 0);
      const ranked = [...byOwner.keys()].filter((o) => total(o) > 0).sort((a, b) => total(b) - total(a));
      // Classify owners from the largest down until 10 of them could be holders (wallets or unclassified):
      // anyone further down holds less, so can't change the top 10.
      const owners = new Map<string, OwnerAccountInfo | null>();
      const considered: string[] = [];
      let candidates = 0;
      for (let i = 0; i < ranked.length && candidates < 10; i += 100) {
        const batch = ranked.slice(i, i + 100);
        try { await this.ownerInfos(batch, owners); } catch { /* unread owners stay unclassified */ }
        for (const o of batch) {
          if (candidates >= 10) break;
          considered.push(o);
          const kinds = byOwner.get(o)!.map((a) => classifyAccount(mint, a, { owner: o, mint, amount: a.amount }, owners.get(o)).kind);
          if (kinds.some((k) => k === "wallet" || k === "unclassified")) candidates++;
        }
      }
      const accts = considered.flatMap((o) => byOwner.get(o)!);
      return breakdown(mint, m.supply, accts, accts.map((a) => ({ owner: a.owner, mint, amount: a.amount })), owners, { complete: true, accountsScanned: all.length, ownersScanned: byOwner.size });
    }
    const r = (await this.call("getTokenLargestAccounts", [mint])) as { value: { address: string; uiAmount: number | null }[] };
    const rows = r.value.map((a) => ({ account: a.address, amount: a.uiAmount ?? 0 }));
    let tokens: (TokenAccountInfo | null)[] = rows.map(() => null);
    try {
      const raw = await this.multipleAccounts(rows.map((x) => x.account), { encoding: "jsonParsed" });
      tokens = raw.map((a) => {
        const p = (a?.data as { parsed?: { type?: string; info?: { owner?: string; mint?: string; tokenAmount?: { uiAmount: number | null } } } } | undefined)?.parsed;
        if (!a || p?.type !== "account" || !p.info?.owner || !p.info.mint) return null;
        return { owner: p.info.owner, mint: p.info.mint, amount: p.info.tokenAmount?.uiAmount ?? 0 };
      });
    } catch { /* owners stay unknown */ }
    const owners = new Map<string, OwnerAccountInfo | null>();
    const ownerKeys = [...new Set(tokens.filter((t): t is TokenAccountInfo => t !== null).map((t) => t.owner))];
    if (ownerKeys.length) {
      try { await this.ownerInfos(ownerKeys, owners); } catch { /* owner accounts unread: those accounts stay unclassified */ }
    }
    return breakdown(mint, m.supply, rows, tokens, owners, { complete: false });
  }
}

export function round(n: number, dp: number) {
  const m = 10 ** dp;
  return Math.round(n * m) / m;
}

/** Token-2022 extensions that let someone take, freeze or block holders' tokens. */
export function riskyExtensions(extensions: unknown): string[] {
  if (!Array.isArray(extensions)) return [];
  const out: string[] = [];
  for (const e of extensions as { extension?: string; state?: Record<string, unknown> }[]) {
    const s = e.state ?? {};
    switch (e.extension) {
      case "permanentDelegate": if (s.delegate) out.push(`permanent delegate ${s.delegate} can move or burn anyone's tokens`); break;
      case "transferHook": if (s.programId) out.push(`transfer hook program ${s.programId} runs on every transfer and can block sells`); break;
      case "nonTransferable": out.push("tokens are non-transferable"); break;
      case "defaultAccountState": if (s.accountState === "frozen") out.push("new token accounts start frozen"); break;
      case "pausableConfig": if (s.authority) out.push(`pause authority ${s.authority} can halt all transfers`); break;
    }
  }
  return out;
}

export interface ParsedTx {
  blockTime: number | null;
  meta: null | {
    err: unknown;
    fee: number;
    preBalances: number[];
    postBalances: number[];
    preTokenBalances?: { owner?: string; mint: string; uiTokenAmount: { uiAmount: number | null } }[];
    postTokenBalances?: { owner?: string; mint: string; uiTokenAmount: { uiAmount: number | null } }[];
  };
  transaction: { message: { accountKeys: ({ pubkey: string } | string)[] } };
}
