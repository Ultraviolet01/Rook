import { getJson, type FetchLike } from "./http.js";

export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
export const WSOL_MINT = "So11111111111111111111111111111111111111112";

/** Minimal Solana JSON-RPC reads, used to verify CoinGecko's security fields straight from chain. */
export class SolanaRpc {
  constructor(public url: string, private f: FetchLike = fetch) {}

  /** JSON-RPC call; retries rate limits (HTTP 429 or "Too many requests") with backoff, up to 3 tries. */
  async call(method: string, params: unknown[], tries = 3, delayMs = 800): Promise<unknown> {
    for (let i = 1; ; i++) {
      try {
        return await this.once(method, params);
      } catch (e) {
        if (i >= tries || !/429|too many requests/i.test((e as Error).message)) throw e;
        await new Promise((r) => setTimeout(r, delayMs * 2 ** (i - 1)));
      }
    }
  }

  private async once(method: string, params: unknown[]): Promise<unknown> {
    const res = await this.f(this.url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    const body = (await res.json()) as { result?: unknown; error?: { message: string } };
    if (!res.ok || body.error) throw new Error(`Solana RPC ${method} failed: ${body.error?.message ?? res.status}`);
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
