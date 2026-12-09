import { describe, it, expect } from "vitest";
import { riskyExtensions } from "../src/solana.js";
import { tradeClusters } from "../src/tools.js";

describe("riskyExtensions", () => {
  it("flags permanent delegate, hook, frozen default and pause", () => {
    const r = riskyExtensions([
      { extension: "permanentDelegate", state: { delegate: "D1" } },
      { extension: "transferHook", state: { programId: "H1" } },
      { extension: "defaultAccountState", state: { accountState: "frozen" } },
      { extension: "pausableConfig", state: { authority: "P1" } },
      { extension: "metadataPointer", state: {} },
    ]);
    expect(r).toHaveLength(4);
  });
  it("ignores revoked or harmless extensions", () => {
    expect(riskyExtensions([{ extension: "permanentDelegate", state: { delegate: null } }, { extension: "transferHook", state: { programId: null } }])).toEqual([]);
    expect(riskyExtensions(null)).toEqual([]);
  });
});

describe("tradeClusters", () => {
  const t = (w: string, block: number, usd: number, kind = "buy") => ({ tx_from_address: w, block_number: block, volume_in_usd: String(usd), kind });
  it("measures buy concentration and same-block bundles", () => {
    const c = tradeClusters([t("a", 1, 900), t("b", 1, 50), t("c", 1, 50), t("d", 2, 10, "sell")]);
    expect(c.unique_wallets).toBe(4);
    expect(c.unique_buyers).toBe(3);
    expect(c.top1_buy_share_pct).toBe(90);
    expect(c.blocks_with_3plus_buyers).toBe(1);
    expect(c.max_buyers_in_one_block).toBe(3);
  });
});
