// Context ledger: tracks everything the evals pull INTO context through the
// MCP server — which skills got triggered (activate_skill), which references
// got loaded (skill:// reads), and how many tokens each tier of browsing cost.
// One global ledger per run; each server session records into it with a tag.
import { estimateTokens } from "./check.mjs";

export class ContextLedger {
  constructor() {
    this.entries = [];
  }

  /** A scoped view whose entries are tagged and mirrored into this ledger. */
  session(tag) {
    const view = new ContextLedger();
    const parentRecord = this.record.bind(this);
    view.record = (e) => {
      parentRecord({ ...e, tag });
      view.entries.push(this.entries[this.entries.length - 1]);
    };
    return view;
  }

  /** @param {{kind: "browse"|"activation"|"reference"|"inspect", label: string, chars: number}} e */
  record(e) {
    this.entries.push({
      seq: this.entries.length + 1,
      ts: new Date().toISOString(),
      tokens: estimateTokens(e.chars ?? 0),
      ...e,
    });
  }

  /** Skills pulled into context via activate_skill: name → {count, tokens}. */
  triggeredSkills() {
    const by = new Map();
    for (const e of this.entries.filter((e) => e.kind === "activation")) {
      const cur = by.get(e.label) ?? { name: e.label, count: 0, tokens: 0 };
      cur.count += 1;
      cur.tokens += e.tokens;
      by.set(e.label, cur);
    }
    return [...by.values()].sort((a, b) => b.tokens - a.tokens);
  }

  /** References pulled into context via skill:// reads. */
  loadedReferences() {
    const by = new Map();
    for (const e of this.entries.filter((e) => e.kind === "reference")) {
      const cur = by.get(e.label) ?? { uri: e.label, count: 0, tokens: 0 };
      cur.count += 1;
      cur.tokens += e.tokens;
      by.set(e.label, cur);
    }
    return [...by.values()].sort((a, b) => b.tokens - a.tokens);
  }

  tokensByKind() {
    const by = { browse: 0, activation: 0, reference: 0, inspect: 0 };
    for (const e of this.entries) if (by[e.kind] !== undefined) by[e.kind] += e.tokens;
    return by;
  }
}
