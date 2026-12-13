import { getJson, type FetchLike } from "./http.js";
import { breakdown, type HolderBreakdown, type OwnerAccountInfo, type TokenAccountInfo } from "./holders.js";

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
   * The largest token accounts resolved to their owners and classified (wallet, bonding curve, pool, unclassified).
   * If the owners can't be read, the accounts stay unclassified rather than being counted as wallets.
   */
  async holderBreakdown(mint: string): Promise<HolderBreakdown> {
    const m = await this.mint(mint);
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
      try {
        const raw = await this.multipleAccounts(ownerKeys, { encoding: "base64", dataSlice: { offset: 0, length: 203 } });
        raw.forEach((a, i) => {
          const b64 = Array.isArray(a?.data) ? String(a.data[0]) : "";
          owners.set(ownerKeys[i], a ? { program: a.owner, data: new Uint8Array(Buffer.from(b64, "base64")) } : null);
        });
      } catch { /* owner accounts unread: those accounts stay unclassified */ }
    }
    return breakdown(mint, m.supply, rows, tokens, owners);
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
