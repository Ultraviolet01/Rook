import { getJson, type FetchLike } from "./http.js";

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
    };
  }

  /** How much of a token a wallet holds, summed over its token accounts (both token programs). */
  async holding(owner: string, mint: string): Promise<number> {
    const r = (await this.call("getTokenAccountsByOwner", [owner, { mint }, { encoding: "jsonParsed" }])) as {
      value: { account: { data: { parsed?: { info?: { tokenAmount?: { uiAmount: number | null } } } } } }[];
    };
    return r.value.reduce((s, a) => s + (a.account.data.parsed?.info?.tokenAmount?.uiAmount ?? 0), 0);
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
