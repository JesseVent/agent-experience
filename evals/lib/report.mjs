// Console + markdown + JSON renderers. The markdown report is the durable
// artifact: score per suite, per-criterion results, failures with expected
// vs actual, and the tier-size measurements that make progressive-disclosure
// budgets trackable across commits.

const ICON = { pass: "✅", fail: "❌", known: "⚠️ " };

export function summarize(results) {
  const bySuite = new Map();
  for (const r of results) {
    if (!bySuite.has(r.suite)) bySuite.set(r.suite, { pass: 0, total: 0, knownFails: 0 });
    const s = bySuite.get(r.suite);
    s.total += 1;
    if (r.pass) s.pass += 1;
    else if (r.known) s.knownFails += 1;
  }
  const pass = results.filter((r) => r.pass).length;
  const knownFails = results.filter((r) => !r.pass && r.known).length;
  return { bySuite, pass, total: results.length, knownFails };
}

export function renderConsole(results, measurements, meta) {
  const { bySuite, pass, total, knownFails } = summarize(results);
  const lines = [];
  lines.push(`agent-experience evals — ${meta.date} (${meta.mode} mode, ${(meta.durationMs / 1000).toFixed(1)}s)`);
  lines.push("");
  for (const [suite, s] of bySuite) {
    const mark = s.pass === s.total ? "" : s.knownFails && s.pass + s.knownFails === s.total ? " (known issues)" : "";
    lines.push(`${suite.padEnd(22)} ${s.pass}/${s.total}${mark}`);
    for (const r of results.filter((r) => r.suite === suite)) {
      lines.push(`  ${ICON[r.pass ? "pass" : r.known ? "known" : "fail"]} ${r.id}  ${r.criterion}`);
    }
  }
  const failures = results.filter((r) => !r.pass);
  if (failures.length) {
    lines.push("");
    lines.push("Failures:");
    for (const f of failures) {
      lines.push("");
      lines.push(`${ICON[f.known ? "known" : "fail"]} ${f.suite}/${f.id} — ${f.criterion}`);
      lines.push(`    expected: ${f.expected}`);
      lines.push(`    actual:   ${f.actual}`);
      if (f.known) lines.push(`    known issue: ${f.known}`);
    }
  }
  if (measurements.length) {
    lines.push("");
    lines.push("Measurements (tokens estimated at chars/4, same as audit.cjs):");
    for (const m of measurements) {
      const per = m.perSkillTokens != null ? `  (${m.perSkillTokens.toFixed(1)} tok/skill)` : "";
      const ms = m.ms != null ? `  [${m.ms}ms]` : "";
      lines.push(`  ${m.label.padEnd(46)} ${String(m.chars).padStart(9)} chars ${String(m.tokens).padStart(8)} tok${per}${ms}`);
    }
  }
  lines.push("");
  const knownNote = knownFails ? `, ${knownFails} known issue${knownFails === 1 ? "" : "s"}` : "";
  lines.push(`Overall: ${pass}/${total}${knownNote}`);
  return lines.join("\n");
}

export function renderMarkdown(results, measurements, meta) {
  const { bySuite, pass, total, knownFails } = summarize(results);
  const lines = [];
  lines.push(`# agent-experience eval report`);
  lines.push("");
  lines.push(`- **Date**: ${meta.date}`);
  lines.push(`- **Mode**: ${meta.mode}`);
  lines.push(`- **Commit**: ${meta.commit}`);
  lines.push(`- **Duration**: ${(meta.durationMs / 1000).toFixed(1)}s`);
  lines.push(`- **Score**: **${pass}/${total}**${knownFails ? ` (${knownFails} known issue${knownFails === 1 ? "" : "s"} excluded from the exit code)` : ""}`);
  lines.push("");
  for (const [suite, s] of bySuite) {
    lines.push(`## ${suite} — ${s.pass}/${s.total}`);
    lines.push("");
    lines.push("| | ID | Criterion | Expected | Actual |");
    lines.push("|---|---|---|---|---|");
    for (const r of results.filter((r) => r.suite === suite)) {
      const mark = r.pass ? "✅" : r.known ? "⚠️" : "❌";
      const expected = String(r.expected).replaceAll("|", "\\|");
      const actual = String(r.actual).replaceAll("|", "\\|");
      lines.push(`| ${mark} | ${r.id} | ${r.criterion} | ${expected} | ${actual} |`);
    }
    lines.push("");
  }
  if (measurements.length) {
    lines.push(`## Measurements`);
    lines.push("");
    lines.push("| Label | Chars | Tokens (chars/4) | Tokens/skill |");
    lines.push("|---|---:|---:|---:|");
    for (const m of measurements) {
      lines.push(`| ${m.label} | ${m.chars} | ${m.tokens} | ${m.perSkillTokens != null ? m.perSkillTokens.toFixed(1) : "—"} |`);
    }
    lines.push("");
  }
  const known = results.filter((r) => !r.pass && r.known);
  if (known.length) {
    lines.push(`## Known issues`);
    lines.push("");
    for (const k of known) lines.push(`- **${k.suite}/${k.id}**: ${k.known}`);
    lines.push("");
  }
  return lines.join("\n");
}

export function renderLedgerConsole(ledger) {
  if (!ledger?.entries.length) return "";
  const skills = ledger.triggeredSkills();
  const refs = ledger.loadedReferences();
  const byKind = ledger.tokensByKind();
  const lines = [""];
  lines.push("Context ledger — skills triggered and references loaded:");
  for (const s of skills) lines.push(`  triggered   ${s.name.padEnd(28)} ×${s.count}  ${s.tokens} tok`);
  if (!skills.length) lines.push("  triggered   (nothing)");
  for (const r of refs) lines.push(`  reference   ${r.uri.padEnd(28)} ×${r.count}  ${r.tokens} tok`);
  if (!refs.length) lines.push("  reference   (nothing)");
  lines.push(
    `  totals      browse ${byKind.browse} tok · activation ${byKind.activation} tok · references ${byKind.reference} tok · inspect ${byKind.inspect} tok`,
  );
  return lines.join("\n");
}

export function renderLedgerMarkdown(ledger) {
  if (!ledger?.entries.length) return "";
  const skills = ledger.triggeredSkills();
  const refs = ledger.loadedReferences();
  const byKind = ledger.tokensByKind();
  const lines = ["## Context ledger", "", "**Skills triggered (activate_skill)**", ""];
  if (skills.length) {
    lines.push("| Skill | Activations | Tokens |", "|---|---:|---:|");
    for (const s of skills) lines.push(`| ${s.name} | ${s.count} | ${s.tokens} |`);
  } else lines.push("_(nothing was activated)_");
  lines.push("", "**References loaded (skill:// reads)**", "");
  if (refs.length) {
    lines.push("| URI | Reads | Tokens |", "|---|---:|---:|");
    for (const r of refs) lines.push(`| ${r.uri} | ${r.count} | ${r.tokens} |`);
  } else lines.push("_(no references were read)_");
  lines.push(
    "",
    `**Tokens by kind**: browsing ${byKind.browse} · activation ${byKind.activation} · references ${byKind.reference} · inspection ${byKind.inspect}`,
    "",
  );
  return lines.join("\n");
}

export function renderJson(results, measurements, meta, ledger) {
  return JSON.stringify(
    {
      meta: { ...meta, pass: summarize(results).pass, total: results.length },
      measurements,
      contextLedger: {
        tokensByKind: ledger?.tokensByKind() ?? {},
        triggeredSkills: ledger?.triggeredSkills() ?? [],
        loadedReferences: ledger?.loadedReferences() ?? [],
        entries: ledger?.entries ?? [],
      },
      results,
    },
    null,
    2,
  );
}
