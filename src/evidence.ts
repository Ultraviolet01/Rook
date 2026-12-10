/**
 * Evidence ledger. Every tool call that returns data is recorded here with an id
 * (E1, E2, ...) and the exact source it came from. The agent must cite these ids,
 * and the grounding check rejects any memo whose figures are not cited.
 */
export interface Evidence {
  id: string;
  tool: string;
  source: string; // URL or RPC method the data came from
  fetchedAt: string;
  data: unknown;
}

export class EvidenceLedger {
  private items: Evidence[] = [];

  /** Rebuild a ledger from a saved evidence.json (for rendering a stored memo). */
  static from(items: Evidence[]): EvidenceLedger {
    const l = new EvidenceLedger();
    l.items = Array.isArray(items) ? [...items] : [];
    return l;
  }

  add(tool: string, source: string, data: unknown): Evidence {
    const ev: Evidence = {
      id: `E${this.items.length + 1}`,
      tool,
      source,
      fetchedAt: new Date().toISOString(),
      data,
    };
    this.items.push(ev);
    return ev;
  }

  get(id: string): Evidence | undefined {
    return this.items.find((e) => e.id === id);
  }

  all(): readonly Evidence[] {
    return this.items;
  }
}
