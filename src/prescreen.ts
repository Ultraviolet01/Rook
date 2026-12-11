import { EvidenceLedger } from "./evidence.js";
import { runTool, type ToolDeps } from "./tools.js";
import { runChecks, type Check } from "./verdict.js";

/**
 * Pre-screen: the safety checks Rook's verdict gate enforces, run with plain API calls (CoinGecko + Solana RPC), no AI.
 * A token can only be sent as an alert with a positive verdict, and the gate refuses one while any of these checks
 * fails or can't be verified. So when this fails, a Claude research run could not produce an alert: skip it and
 * leave the token for the user to research on demand.
 */
export interface Prescreen {
  ok: boolean;
  checks: Check[];
  /** Why it can't become an alert (empty when ok). */
  reasons: string[];
}

export async function prescreen(mint: string, deps: Omit<ToolDeps, "ledger">): Promise<Prescreen> {
  const ledger = new EvidenceLedger();
  const d: ToolDeps = { ...deps, ledger };
  const input = { address: mint };
  await Promise.all([runTool("solana_mint_account", input, d), runTool("onchain_token_pools", input, d), runTool("onchain_top_holders", input, d)]);
  let checks = runChecks(ledger);
  // Same fallback the agent uses when CoinGecko has no holder list.
  if (checks.find((c) => c.id === "holders")?.status === "unknown") {
    await runTool("solana_largest_accounts", input, d);
    checks = runChecks(ledger);
  }
  const blocking = checks.filter((c) => c.status === "fail" || c.status === "unknown");
  return { ok: blocking.length === 0, checks, reasons: blocking.map((c) => c.detail) };
}
