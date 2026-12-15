import type { Config } from "./config.js";
import { CoinGecko } from "./coingecko.js";
import { EvidenceLedger } from "./evidence.js";
import { checkGrounding } from "./grounding.js";
import { checkVerdict, gate } from "./verdict.js";
import { SolanaRpc } from "./solana.js";
import { runTool, TOOLS, type ToolDeps } from "./tools.js";
import type { MemoResult, RunOptions } from "./agent.js";

/** Backup writer used when Claude can't serve requests. First model, then the next on 5xx/429. */
export const GEMINI_MODELS = (process.env.GEMINI_MODELS ?? "gemini-flash-latest,gemma-4-26b-a4b-it").split(",").map((s) => s.trim()).filter(Boolean);

export const RETRY_WAITS_MS = process.env.VITEST ? [] : [3_000, 10_000];

export class GeminiError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

type Part = Record<string, any>;
type Content = { role: "user" | "model"; parts: Part[] };
export type GeminiFetch = (model: string, body: unknown) => Promise<any>;

const defaultFetch = (key: string): GeminiFetch => async (model, body) => {
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(180_000),
  });
  const text = await res.text();
  if (!res.ok) throw new GeminiError(res.status, `Gemini ${model} ${res.status}: ${text.slice(0, 200)}`);
  return JSON.parse(text);
};

const retryable = (e: unknown) => e instanceof GeminiError ? e.status === 429 || e.status >= 500 : (e as Error)?.name === "TimeoutError";

export async function investigateGemini(target: string, system: string, cfg: Config, opts: RunOptions & { call?: GeminiFetch } = {}): Promise<MemoResult> {
  const key = process.env.GEMINI_API_KEY;
  if (!opts.call && !key) throw new Error("No Gemini key configured.");
  const call = opts.call ?? defaultFetch(key!);
  const ledger = opts.deps?.ledger ?? new EvidenceLedger();
  const deps: ToolDeps = opts.deps ?? { cg: new CoinGecko(cfg), rpc: new SolanaRpc(cfg.solanaRpc), ledger };
  const maxTurns = opts.maxTurns ?? 30;
  const tools = [{ functionDeclarations: TOOLS.map((t) => ({ name: t.name, description: t.description, parametersJsonSchema: t.jsonSchema })) }];
  // Instructions go in the first message so models without system-instruction support (Gemma) get them too.
  const contents: Content[] = [{ role: "user", parts: [{ text: `${system}\n\nInvestigate this Solana token and write the memo: ${target}` }] }];
  let toolCalls = 0, repairs = 0, model = GEMINI_MODELS[0];

  const generate = async () => {
    let last: unknown;
    // Demand spikes are usually brief: go through the models, then try again after a pause.
    for (const wait of [0, ...RETRY_WAITS_MS]) {
      if (wait) await new Promise((r) => setTimeout(r, wait));
      for (const m of GEMINI_MODELS) {
        try { const r = await call(m, { contents, tools }); model = m; return r; }
        catch (e) { last = e; if (!retryable(e)) throw e; }
      }
    }
    throw last;
  };

  for (let turn = 0; turn < maxTurns; turn++) {
    const r = await generate();
    const cand = r?.candidates?.[0];
    const parts: Part[] = cand?.content?.parts ?? [];
    if (!parts.length) throw new Error(`Gemini returned no content (${cand?.finishReason ?? r?.promptFeedback?.blockReason ?? "unknown"}).`);
    contents.push({ role: "model", parts });
    const calls = parts.filter((p) => p.functionCall);
    if (calls.length) {
      const results = await Promise.all(calls.map(async (p) => {
        const { name, args, id } = p.functionCall;
        const out = await runTool(name, args ?? {}, deps);
        toolCalls++;
        opts.onEvent?.({ type: "tool", name, input: args, ok: !out.isError });
        return { functionResponse: { name, ...(id ? { id } : {}), response: { content: out.content, is_error: out.isError } } };
      }));
      contents.push({ role: "user", parts: results });
      continue;
    }
    const memo = parts.filter((p) => typeof p.text === "string" && !p.thought).map((p) => p.text).join("").trim().replace(/^[\s\S]*?(?=^# )/m, "");
    const issues = checkGrounding(memo, ledger);
    const ruleIssues = checkVerdict(memo, ledger);
    if ((issues.length || ruleIssues.length) && repairs < 1) {
      repairs++;
      opts.onEvent?.({ type: "repair", issues: issues.length + ruleIssues.length });
      const list = [...issues, ...ruleIssues].map((i) => `- ${i.line ? `line ${i.line}` : "verdict"}${i.figure ? ` (${i.figure})` : ""}: ${i.reason}`).join("\n");
      contents.push({ role: "user", parts: [{ text: `The review failed on these points:\n${list}\n\nFetch anything missing, then rewrite the full memo. Fix each figure so it matches the evidence it cites, use calculate for derived numbers or remove the figure, and choose a verdict the rules allow.` }] });
      continue;
    }
    return { memo, ledger, issues, gate: gate(memo, ledger, issues), model, toolCalls };
  }
  throw new Error(`Stopped after ${maxTurns} turns without a memo.`);
}
