import Anthropic from "@anthropic-ai/sdk";
import type { Config } from "./config.js";
import { CoinGecko } from "./coingecko.js";
import { EvidenceLedger } from "./evidence.js";
import { checkGrounding, type GroundingIssue } from "./grounding.js";
import { checkVerdict, gate, type GateResult } from "./verdict.js";
import { SolanaRpc } from "./solana.js";
import { runTool, toolDefinitions, type ToolDeps } from "./tools.js";
import { classify } from "./ai-guard.js";
import { investigateGemini } from "./gemini.js";

export const SYSTEM = `You are Rook, a due-diligence analyst for Solana tokens. You write short memos that a trader or treasury manager can act on before buying.

How you work:
- Gather data with your tools before writing. For a mint address, start with onchain_token, onchain_token_info, onchain_token_pools and solana_mint_account. For a name or ticker, find it with coingecko_search, then use coingecko_coin to get its Solana mint.
- Verify security fields on-chain: compare CoinGecko's mint/freeze authority with solana_mint_account and say whether they agree.
- Check concentration with solana_holder_breakdown (wallets only, pools and Pump.fun bonding curves left out; onchain_top_holders or solana_largest_accounts if it fails) and recent sell pressure (onchain_pool_trades on the top pool).
- Run technical_signals on the top pool for trend, volatility, drawdown and volume trend.
- Place the token in its narrative: find_categories, then category_comparables, and compare its valuation, volume and momentum with its peers.
- If a tool fails, note the gap and continue with what you have. Never estimate a number you did not fetch.
- Do not call a tool again with the same input after it failed; record the gap once.
- Liquidity means the pools' reserve_usd from onchain_token_pools (both sides of each pool, as DEX screens show it). onchain_token's total_reserve_in_usd counts only this token's side, roughly half, so it is not a conflicting liquidity figure: don't report it as one.
- Use calculate for every derived figure (ratios, percentages, differences). Name each input by its evidence field (e.g. E5.pools[0].reserve_usd); never type a number into the formula.
- Compute changes as (new - old) / old so a fall is negative; if you report a fall as a positive size, say so in the label (e.g. "drop from ATH %"). Label each calculation with what it measures (e.g. "liquidity / market cap %").
- When you state a price, liquidity, volume, market cap or FDV, cite the record that has that exact field (liquidity is reserve_usd, not volume).

Every tool result carries an evidence_id. In the memo, every line that states a figure must end with the ids it came from, like [E3] or [E3, E7]. Copy figures as they appear in the evidence or round them; do not invent or recompute them by hand.

Write the memo in Markdown with these sections:
# <Token name> (<SYMBOL>): due-diligence memo
**Verdict:** <one label>. <one sentence on why>
## Market
## Liquidity
## Holders and concentration
## Contract and authorities
## Technical signals
## Narrative and comparables
## Red flags
## Data gaps
Keep it under 450 words.

The verdict label must be exactly one of:
- Strong early signals: authorities renounced and verified on-chain, liquidity of at least $50,000, broad buying, and the data supports it.
- Worth watching: sound on the checks, but unproven or ordinary against peers.
- Interesting but wait: mixed signals, too early, or important data missing.
- High risk: serious red flags (live authorities, thin liquidity, heavy concentration, heavy selling).
A live mint, freeze or transfer-fee authority (Token-2022 transferFeeConfig in solana_mint_account extensions) never gets "Strong early signals" or "Worth watching". Neither do risky Token-2022 extensions (riskyExtensions in solana_mint_account: permanent delegate, transfer hook, non-transferable, frozen-by-default, pausable).
Holder concentration is a risk heuristic, not proof: if holder data is unavailable, say so; "Worth watching" is still allowed, but "Strong early signals" needs holder data with the top 10 at or below the threshold.
Deeper checks to run when relevant: deployer_profile (who launched it, their wallet age and activity, their share, launchpad graduation, listed socials); locked_liquidity_pct in onchain_token_pools (unlocked LP can be pulled); clustering in onchain_pool_trades (one or a few wallets doing most of the buying, or 3+ buyers in one block, suggests bundled or coordinated buys). For a listed coin, coingecko_coin includes links and community counts. Rook has no X/social API: say so under Data gaps rather than guessing at traction. Plain language, no hype. End with: "Not financial advice."`;

export interface MemoResult {
  memo: string;
  ledger: EvidenceLedger;
  issues: GroundingIssue[];
  gate: GateResult;
  model: string;
  toolCalls: number;
}

export interface RunOptions {
  onEvent?: (e: { type: "tool"; name: string; input: unknown; ok: boolean } | { type: "repair"; issues: number }) => void;
  client?: Anthropic;
  deps?: ToolDeps;
  maxTurns?: number;
}

/** Claude writes the memo; if Claude can't serve requests (credit, key, rate limit, overload) and a Gemini key is set,
 * Gemini writes it instead. If both fail, Claude's error is rethrown so Rook carries on as it does without AI. */
export async function investigate(target: string, cfg: Config, opts: RunOptions = {}): Promise<MemoResult> {
  try {
    return await investigateClaude(target, cfg, opts);
  } catch (e) {
    if (!classify(e) || !process.env.GEMINI_API_KEY || opts.client) throw e;
    try {
      return await investigateGemini(target, SYSTEM, cfg, { ...opts, deps: undefined });
    } catch (g) {
      console.error(`[${new Date().toISOString()}] Gemini backup failed too: ${(g as Error).message?.slice(0, 200)}`);
      throw e;
    }
  }
}

async function investigateClaude(target: string, cfg: Config, opts: RunOptions = {}): Promise<MemoResult> {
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
      // High: medium was faster but wrote unsourced facts (a launch date from memory) that the checks then held back.
      output_config: { effort: (process.env.ROOK_EFFORT as "low" | "medium" | "high" | undefined) ?? "high" },
      // Each turn resends the whole conversation: cache it so later turns read the prefix instead of reprocessing it.
      cache_control: { type: "ephemeral" },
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
      .trim()
      // Drop any note before the memo's title (e.g. "I corrected the citations…" after a repair pass).
      .replace(/^[\s\S]*?(?=^# )/m, "");
    const issues = checkGrounding(memo, ledger);
    const ruleIssues = checkVerdict(memo, ledger);

    // One repair pass: show the model exactly which figures and rules failed.
    if ((issues.length || ruleIssues.length) && repairs < 1) {
      repairs++;
      opts.onEvent?.({ type: "repair", issues: issues.length + ruleIssues.length });
      const list = [...issues, ...ruleIssues].map((i) => `- ${i.line ? `line ${i.line}` : "verdict"}${i.figure ? ` (${i.figure})` : ""}: ${i.reason}`).join("\n");
      messages.push({
        role: "user",
        content: `The review failed on these points:\n${list}\n\nFetch anything missing, then rewrite the full memo. Fix each figure so it matches the evidence it cites, use calculate for derived numbers or remove the figure, and choose a verdict the rules allow.`,
      });
      continue;
    }
    return { memo, ledger, issues, gate: gate(memo, ledger, issues), model, toolCalls };
  }
  throw new Error(`Stopped after ${maxTurns} turns without a memo.`);
}
