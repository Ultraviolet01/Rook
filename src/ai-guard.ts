/**
 * Circuit breaker for the Claude API. When the account can't serve requests (no credit, bad key, rate limit,
 * overload), AI research pauses for a while instead of failing on every token. Everything that doesn't need
 * Claude keeps running: the scout's triage and pre-screen, drain alerts, wallet analytics, the web app and the bot.
 */
export class AiUnavailable extends Error {
  constructor(public readonly until: number, public readonly kind: AiFailure) {
    super("AI research is temporarily unavailable; it resumes automatically.");
    this.name = "AiUnavailable";
  }
}

export type AiFailure = "credit" | "auth" | "rate_limit" | "overloaded";

const LABEL: Record<AiFailure, string> = {
  credit: "the Claude API account is out of credit",
  auth: "the Claude API key was rejected",
  rate_limit: "the Claude API rate limit was hit",
  overloaded: "the Claude API is overloaded",
};

/** How long to pause for each kind. Credit and key problems need a person, so they back off longest. */
const PAUSE_MS: Record<AiFailure, number> = { credit: 30 * 60_000, auth: 30 * 60_000, rate_limit: 2 * 60_000, overloaded: 2 * 60_000 };

/** Which Claude API errors mean "the account can't serve this now", as opposed to a problem with one request. */
export function classify(e: unknown): AiFailure | null {
  const err = e as { status?: number; message?: string; error?: { error?: { type?: string } } };
  const msg = String(err?.message ?? e ?? "");
  const type = err?.error?.error?.type ?? "";
  if (/credit balance is too low|billing|purchase credits/i.test(msg)) return "credit";
  if (err?.status === 401 || err?.status === 403 || type === "authentication_error" || type === "permission_error" || /invalid x-api-key|authentication_error/i.test(msg)) return "auth";
  if (err?.status === 429 || type === "rate_limit_error") return "rate_limit";
  if (err?.status === 529 || type === "overloaded_error" || /overloaded/i.test(msg)) return "overloaded";
  return null;
}

export class AiGuard {
  private until = 0;
  private kind: AiFailure | null = null;
  constructor(private readonly now: () => number = Date.now, private readonly log: (l: string) => void = () => {}) {}

  /** Paused right now? */
  get paused(): { until: number; kind: AiFailure; message: string } | null {
    if (!this.kind || this.now() >= this.until) return null;
    return { until: this.until, kind: this.kind, message: "temporarily unavailable" };
  }

  /** Throw AiUnavailable while paused, so callers skip the Claude call. */
  check() {
    const p = this.paused;
    if (p) throw new AiUnavailable(p.until, p.kind);
  }

  /** Run a Claude-backed call. An account-level failure pauses AI research and is rethrown as AiUnavailable. */
  async run<T>(fn: () => Promise<T>): Promise<T> {
    this.check();
    try {
      const r = await fn();
      if (this.kind) { this.log("Claude API is answering again; AI research resumed"); this.kind = null; }
      return r;
    } catch (e) {
      const kind = classify(e);
      if (!kind) throw e;
      this.kind = kind;
      this.until = this.now() + PAUSE_MS[kind];
      this.log(`AI research paused for ${PAUSE_MS[kind] / 60_000} min: ${LABEL[kind]} (${(e as Error).message?.slice(0, 160)})`);
      throw new AiUnavailable(this.until, kind);
    }
  }
}

/** A message a person can act on. */
export function friendly(e: unknown, what = "this token"): string {
  if (e instanceof AiUnavailable) {
    const mins = Math.max(1, Math.ceil((e.until - Date.now()) / 60_000));
    // The cause (credit, key, rate limit) goes to the server log only; users just learn it's temporarily unavailable.
    return `Rook's AI research is temporarily unavailable, so it can't write a memo for ${what} right now. Alerts, drain warnings and your portfolio still work. Try again in about ${mins} min.`;
  }
  return "";
}
