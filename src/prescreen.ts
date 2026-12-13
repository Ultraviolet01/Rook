import { EvidenceLedger } from "./evidence.js";
import { runTool, type ToolDeps } from "./tools.js";
import { alertBlockers, HOLDERS_UNAVAILABLE, runChecks, type Check } from "./verdict.js";

/**
 * Pre-screen: the conditions Rook's verdict gate uses to refuse a positive verdict (alertBlockers, the same
 * function the gate calls), checked with plain CoinGecko + Solana RPC calls, no AI. A token is only sent as an
 * alert with a positive verdict, so when one of these blocks it, a Claude research run could not produce an alert.
 */
export interface Prescreen {
  ok: boolean;
  checks: Check[];
  /** The evidence the checks read, so an alert can be built from it when AI research is paused. */
  ledger?: EvidenceLedger;
  /** Why it can't become an alert (empty when ok). */
  reasons: string[];
  /**
   * How soon to check again. A confirmed problem (live authority, thin liquidity, risky extension) is re-checked
   * after hours; a check that couldn't run (a data source didn't answer) soon after.
   */
  retryMinutes: number;
}

export const RETRY_CONFIRMED_MIN = 6 * 60;
export const RETRY_UNVERIFIED_MIN = 30;

export async function prescreen(mint: string, deps: Omit<ToolDeps, "ledger">): Promise<Prescreen> {
  const ledger = new EvidenceLedger();
  const d: ToolDeps = { ...deps, ledger };
  const input = { address: mint };
  await Promise.all([
    runTool("solana_mint_account", input, d), runTool("onchain_token_pools", input, d),
    runTool("onchain_top_holders", input, d), runTool("solana_holder_breakdown", input, d),
  ]);
  // If neither holder source answered, try the plain largest-accounts list.
  const h = runChecks(ledger).find((c) => c.id === "holders");
  if (h?.status === "unknown" && h.detail === HOLDERS_UNAVAILABLE) await runTool("solana_largest_accounts", input, d);
  const blockers = alertBlockers(ledger);
  const confirmed = blockers.some((b) => b.kind === "authority" || b.kind === "extension" || b.kind === "failed");
  return {
    ok: blockers.length === 0,
    checks: runChecks(ledger),
    ledger,
    reasons: blockers.map((b) => (b.kind === "unknown" || b.kind === "unverified" ? `couldn't verify: ${b.detail}` : b.detail)),
    // Fail closed either way (no automatic AI run), but don't sit on an unverifiable token for six hours.
    retryMinutes: confirmed ? RETRY_CONFIRMED_MIN : RETRY_UNVERIFIED_MIN,
  };
}
