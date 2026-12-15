import { describe, expect, it } from "vitest";
import { GeminiError, investigateGemini } from "../src/gemini.js";
import { EvidenceLedger } from "../src/evidence.js";

describe("Gemini backup", () => {
  it("falls back to the next model on 503 and returns a memo", async () => {
    const seen: string[] = [];
    const call = async (model: string) => {
      seen.push(model);
      if (model === "gemini-flash-latest") throw new GeminiError(503, "overloaded");
      return { candidates: [{ content: { parts: [{ text: "thinking", thought: true }, { text: "# Test (T): due-diligence memo\n**Verdict:** Interesting but wait. Too early.\nNot financial advice." }] } }] };
    };
    const ledger = new EvidenceLedger();
    const r = await investigateGemini("X", "sys", {} as any, { call, deps: { ledger } as any, maxTurns: 3 });
    expect(seen.slice(0, 2)).toEqual(["gemini-flash-latest", "gemma-4-26b-a4b-it"]);
    expect(r.model).toBe("gemma-4-26b-a4b-it");
    expect(r.memo.startsWith("# Test")).toBe(true);
  });
  it("does not retry another model on a non-retryable error", async () => {
    const call = async () => { throw new GeminiError(400, "bad"); };
    await expect(investigateGemini("X", "s", {} as any, { call, deps: { ledger: new EvidenceLedger() } as any })).rejects.toThrow("bad");
  });
});
