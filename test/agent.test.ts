import { describe, expect, it } from "vitest";
import type Anthropic from "@anthropic-ai/sdk";
import { investigate } from "../src/agent.js";
import { loadConfig } from "../src/config.js";
import { EvidenceLedger } from "../src/evidence.js";
import { renderReport } from "../src/report.js";

const MINT = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";

/** A scripted stand-in for the Messages API: returns the queued responses in order. */
function scripted(responses: any[]) {
  const requests: any[] = [];
  const client = { beta: { messages: { create: async (req: any) => { requests.push(structuredClone(req)); return responses.shift(); } } } };
  return { client: client as unknown as Anthropic, requests };
}

const msg = (content: any[], stop_reason = "end_turn") => ({ model: "claude-opus-5-5", stop_reason, content });

function deps() {
  const ledger = new EvidenceLedger();
  const cg: any = { onchainToken: async () => ({ url: "https://cg/token", data: { data: { attributes: { price_usd: "0.8123", volume_usd: { h24: "48210000" } } } } }) };
  const rpc: any = { url: "http://rpc", mint: async () => ({ mintAuthority: null, freezeAuthority: null, decimals: 6, supply: 1e9 }) };
  return { cg, rpc, ledger };
}

describe("investigate", () => {
  it("runs tools, feeds results back and returns a grounded memo", async () => {
    const { client, requests } = scripted([
      msg([
        { type: "tool_use", id: "t1", name: "onchain_token", input: { address: MINT } },
        { type: "tool_use", id: "t2", name: "solana_mint_account", input: { address: MINT } },
      ], "tool_use"),
      msg([{ type: "text", text: "# JUP memo\n**Verdict:** Interesting but wait. Clean authorities.\n## Market\nPrice $0.81, 24h volume $48.2M [E1].\nNot financial advice." }]),
    ]);
    const r = await investigate(MINT, loadConfig({}), { client, deps: deps() });
    expect(r.issues).toEqual([]);
    expect(r.toolCalls).toBe(2);
    expect(r.gate).toEqual({ approved: true, verdict: "Interesting but wait", reasons: [] });
    expect(requests[0]).toMatchObject({ model: "claude-haiku-5-5", thinking: { type: "adaptive" } });
    expect(requests[0].fallbacks).toBeUndefined();
    const toolResult = requests[1].messages[2].content[0];
    expect(toolResult).toMatchObject({ type: "tool_result", tool_use_id: "t1", is_error: false });
    expect(renderReport(MINT, r)).toMatch(/Gate: approved[\s\S]*Grounding check: passed[\s\S]*CoinGecko/);
  });

  it("sends ungrounded figures back for one repair pass", async () => {
    const { client, requests } = scripted([
      msg([
        { type: "tool_use", id: "t1", name: "onchain_token", input: { address: MINT } },
        { type: "tool_use", id: "t2", name: "solana_mint_account", input: { address: MINT } },
      ], "tool_use"),
      msg([{ type: "text", text: "**Verdict:** Interesting but wait. Fine.\nVolume was $90M [E1]." }]),
      msg([{ type: "text", text: "**Verdict:** Interesting but wait. Fine.\nVolume was $48.2M [E1]." }]),
    ]);
    const r = await investigate(MINT, loadConfig({}), { client, deps: deps() });
    expect(requests[2].messages.at(-1).content).toMatch(/\$90M/);
    expect(r.issues).toEqual([]);
    expect(r.memo).toContain("$48.2M");
    expect(r.gate.approved).toBe(true);
  });

  it("adds the refusal fallback for non-Haiku models", async () => {
    const { client, requests } = scripted([msg([{ type: "text", text: "No figures." }]), msg([{ type: "text", text: "Still none." }])]);
    await investigate(MINT, loadConfig({ ROOK_MODEL: "claude-opus-5-5" }), { client, deps: deps() });
    expect(requests[0]).toMatchObject({ model: "claude-opus-5-5", fallbacks: "default" });
  });

  it("reports a gate rejection when the rules still fail after the repair pass", async () => {
    const { client } = scripted([
      msg([{ type: "text", text: "**Verdict:** Low risk. Looks fine." }]),
      msg([{ type: "text", text: "**Verdict:** Low risk. Still fine." }]),
    ]);
    const r = await investigate(MINT, loadConfig({}), { client, deps: deps() });
    expect(r.gate.approved).toBe(false);
    expect(r.gate.reasons.join(" ")).toMatch(/verdict must start with one of/);
  });

  it("stops on a refusal", async () => {
    const { client } = scripted([msg([], "refusal")]);
    await expect(investigate(MINT, loadConfig({}), { client, deps: deps() })).rejects.toThrow(/declined/);
  });
});
