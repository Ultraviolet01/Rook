import Anthropic from "@anthropic-ai/sdk";
import type { Config } from "./config.js";
import { CoinGecko } from "./coingecko.js";
import { EvidenceLedger } from "./evidence.js";
import { checkGrounding, type GroundingIssue } from "./grounding.js";
import { SolanaRpc } from "./solana.js";
import { runTool, toolDefinitions, type ToolDeps } from "./tools.js";

const SYSTEM = `You are Rook, a due-diligence analyst for Solana tokens. You write short memos that a trader or treasury manager can act on before buying.

How you work:
- Gather data with your tools before writing. For a mint address, start with onchain_token, onchain_token_info, onchain_token_pools and solana_mint_account. For a name or ticker, find it with coingecko_search, then use coingecko_coin to get its Solana mint.
- Verify security fields on-chain: compare CoinGecko's mint/freeze authority with solana_mint_account and say whether they agree.
- Check concentration (onchain_top_holders, or solana_largest_accounts if that fails) and recent sell pressure (onchain_pool_trades on the top pool).
- If a tool fails, note the gap and continue with what you have. Never estimate a number you did not fetch.
- Use calculate for every derived figure (ratios, percentages, differences).

Every tool result carries an evidence_id. In the memo, every line that states a figure must end with the ids it came from, like [E3] or [E3, E7]. Copy figures as they appear in the evidence or round them; do not invent or recompute them by hand.

Write the memo in Markdown with these sections:
# <Token name> (<SYMBOL>): due-diligence memo
**Verdict:** Low, Medium or High risk, and one sentence on why.
## Market
## Liquidity
## Holders and concentration
## Contract and authorities
## Red flags
## Data gaps
Keep it under 350 words. Plain language, no hype. End with: "Not financial advice."`;

export interface MemoResult {
  memo: string;
  ledger: EvidenceLedger;
  issues: GroundingIssue[];
  model: string;
  toolCalls: number;
}

export interface RunOptions {
  onEvent?: (e: { type: "tool"; name: string; input: unknown; ok: boolean } | { type: "repair"; issues: number }) => void;
  client?: Anthropic;
  deps?: ToolDeps;
  maxTurns?: number;
}

export async function investigate(target: string, cfg: Config, opts: RunOptions = {}): Promise<MemoResult> {
  const client = opts.client ?? new Anthropic();
  const ledger = opts.deps?.ledger ?? new EvidenceLedger();
  const deps: ToolDeps = opts.deps ?? { cg: new CoinGecko(cfg), rpc: new SolanaRpc(cfg.solanaRpc), ledger };
  const maxTurns = opts.maxTurns ?? 30;

  const messages: Anthropic.Beta.BetaMessageParam[] = [
    { role: "user", content: `Investigate this Solana token and write the memo: ${target}` },
  ];
  let toolCalls = 0;
  let repairs = 0;
  let model = cfg.model;

  for (let turn = 0; turn < maxTurns; turn++) {
    // Haiku has no server-side refusal fallback; larger models get one.
    const fallback = cfg.model.includes("haiku")
      ? {}
      : { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const };
    const response = await client.beta.messages.create({
      model: cfg.model,
      max_tokens: 16000,
      thinking: { type: "adaptive" },
      output_config: { effort: "high" },
      ...fallback,
      system: SYSTEM,
      tools: toolDefinitions,
      messages,
    });
    model = response.model;

    if (response.stop_reason === "refusal") throw new Error("The model declined this request.");
    if (response.stop_reason === "max_tokens") throw new Error("The response hit max_tokens before finishing.");

    messages.push({ role: "assistant", content: response.content });
    const toolUses = response.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");

    if (toolUses.length) {
      const results = await Promise.all(
        toolUses.map(async (tu) => {
          const r = await runTool(tu.name, tu.input, deps);
          toolCalls++;
          opts.onEvent?.({ type: "tool", name: tu.name, input: tu.input, ok: !r.isError });
          return { type: "tool_result" as const, tool_use_id: tu.id, content: r.content, is_error: r.isError };
        }),
      );
      messages.push({ role: "user", content: results });
      continue;
    }

    const memo = response.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
      .map((b) => b.text)
      .join("")
      .trim();
    const issues = checkGrounding(memo, ledger);

    // One repair pass: show the model exactly which figures failed the check.
    if (issues.length && repairs < 1) {
      repairs++;
      opts.onEvent?.({ type: "repair", issues: issues.length });
      const list = issues.map((i) => `- line ${i.line}${i.figure ? ` (${i.figure})` : ""}: ${i.reason}`).join("\n");
      messages.push({
        role: "user",
        content: `The grounding check failed on these lines:\n${list}\n\nRewrite the full memo. Fix each figure so it matches the evidence it cites, cite the right evidence, use calculate for derived numbers, or remove the figure.`,
      });
      continue;
    }
    return { memo, ledger, issues, model, toolCalls };
  }
  throw new Error(`Stopped after ${maxTurns} turns without a memo.`);
}
