import { describe, expect, it } from "vitest";
import { AiGuard, AiUnavailable, classify, friendly } from "../src/ai-guard.js";

const credit = Object.assign(new Error("400 Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits."), { status: 400 });

describe("AiGuard", () => {
  it("classifies account-level Claude errors, not ordinary ones", () => {
    expect(classify(credit)).toBe("credit");
    expect(classify(Object.assign(new Error("invalid x-api-key"), { status: 401 }))).toBe("auth");
    expect(classify(Object.assign(new Error("rate"), { status: 429 }))).toBe("rate_limit");
    expect(classify(Object.assign(new Error("Overloaded"), { status: 529 }))).toBe("overloaded");
    expect(classify(new Error("CoinGecko HTTP 500"))).toBeNull();
  });

  it("pauses after a credit failure, skips Claude while paused, then resumes", async () => {
    let t = 0, calls = 0;
    const g = new AiGuard(() => t);
    await expect(g.run(async () => { calls++; throw credit; })).rejects.toBeInstanceOf(AiUnavailable);
    expect(g.paused?.kind).toBe("credit");
    // While paused, Claude isn't called at all.
    await expect(g.run(async () => { calls++; return 1; })).rejects.toBeInstanceOf(AiUnavailable);
    expect(calls).toBe(1);
    t += 31 * 60_000;
    expect(g.paused).toBeNull();
    expect(await g.run(async () => { calls++; return 7; })).toBe(7);
  });

  it("passes ordinary errors through without pausing", async () => {
    const g = new AiGuard(() => 0);
    await expect(g.run(async () => { throw new Error("boom"); })).rejects.toThrow("boom");
    expect(g.paused).toBeNull();
  });

  it("gives people a message they can act on", () => {
    const m = friendly(new AiUnavailable(Date.now() + 5 * 60_000, "credit"), "JUP");
    expect(m).toMatch(/temporarily unavailable/);
    expect(m).not.toMatch(/credit|Claude|API|key/i);
    expect(m).toMatch(/still work/);
    expect(friendly(new Error("x"))).toBe("");
  });
});
