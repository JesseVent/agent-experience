#!/usr/bin/env node
// Resurfacing replay — the product loop at full scale, deterministically:
//
//   action (prompt synthesized from real audit vocabulary)
//     → check (the real suggest.mjs hook, isolated cooldown state)
//     → activate (skills_list query → activate_skill on the real server)
//     → load into context (ledger records exactly what entered)
//
// The prompt vocabulary comes from the audit's unactivated near-miss
// candidates, whose matchedTerms are terms that survived precisely because
// they already appear in both real prompts and skill descriptions.
//
//   node resurface.mjs [--top 25] [--dry]   (--dry: hook only, no activation)
//
// Every suggestion is appended to report/resurface-log.json so prune.mjs can
// later distinguish "never given a chance" from "given chances, never taken".
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir, homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { withServer } from "./lib/client.mjs";
import { ContextLedger } from "./lib/ledger.mjs";
import { estimateTokens } from "./lib/check.mjs";
import { loadAudit, runSuggestHook, parseSuggestions, followReferences, eligibleForResurfacing, isFullyUsed } from "./lib/inventory.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..");
const serverPath = join(repoRoot, "plugins", "agent-experience", "scripts", "mcp-server.cjs");
const hookPath = join(repoRoot, "plugins", "agent-experience", "hooks", "suggest.mjs");
const reportDir = join(here, "report");
const resurfaceLogPath = join(reportDir, "resurface-log.json");

const args = process.argv.slice(2);
const topN = args.includes("--top") ? Number(args[args.indexOf("--top") + 1] ?? 25) : 25;
const dry = args.includes("--dry");

const audit = loadAudit();
if (!audit?.candidates?.length) {
  console.error("No audit candidates on disk. Generate one first:");
  console.error(`  node "${serverPath.replace("mcp-server", "audit")}" --out ~/.agents/experience`);
  process.exit(2);
}

// Partially-used skills from earlier chances stay in the pool: activation
// alone is not full use while bundled references remain unread.
const priorLog = existsSync(resurfaceLogPath) ? JSON.parse(readFileSync(resurfaceLogPath, "utf8")) : {};
const continuations = Object.entries(priorLog)
  .filter(
    ([name, l]) =>
      eligibleForResurfacing(l) &&
      !audit.invoked.has(name) &&
      Array.isArray(l.matchedTerms) &&
      l.matchedTerms.length >= 3,
  )
  .map(([name, l]) => ({ name, root: l.root ?? ".agents", matchedTerms: l.matchedTerms, score: l.score ?? 0, continuation: true }));

// One row per skill: a fresh candidate that is also partially used is
// flagged as a continuation rather than replayed twice (the second pass
// would only hit the cooldown). Pure continuations — skills that have left
// the audit's candidate list after a live activation — are appended.
const continuationNames = new Set(continuations.map((c) => c.name));
const freshTop = [...audit.candidates]
  .filter((c) => typeof c?.name === "string" && Array.isArray(c.matchedTerms) && c.matchedTerms.length >= 3)
  .sort((a, b) => (b.score ?? b.matchedTerms.length) - (a.score ?? a.matchedTerms.length))
  .slice(0, topN)
  .map((c) => (continuationNames.has(c.name) ? { ...c, continuation: true } : c));
const candidates = [...freshTop, ...continuations.filter((c) => !freshTop.some((f) => f.name === c.name))];

console.log(
  `Replaying the resurfacing loop: ${candidates.length} skills — ${candidates.filter((c) => !c.continuation).length} fresh, ${candidates.filter((c) => c.continuation).length} partially-used continuations (audit ${audit.generatedAt ?? "unknown"}, ${audit.invoked.size} skills ever invoked)${dry ? " — dry (no activation)" : ""}…`,
);

// Isolated hook state: the real audit.json (so matching runs on real data)
// with continuations injected so the hook can surface them, and a temp dir
// for cooldown writes (so the real suggested.json is untouched).
const stateDir = mkdtempSync(join(tmpdir(), "aex-resurface-"));
const auditCopy = JSON.parse(readFileSync(join(homedir(), ".agents", "experience", "audit.json"), "utf8"));
if (!Array.isArray(auditCopy.candidates)) auditCopy.candidates = [];
for (const c of continuations) {
  if (!auditCopy.candidates.some((x) => x?.name === c.name)) {
    auditCopy.candidates.push({ name: c.name, root: c.root, matchedTerms: c.matchedTerms, score: c.score });
  }
}
writeFileSync(join(stateDir, "audit.json"), JSON.stringify(auditCopy), "utf8");

const t0 = Date.now();
const ledger = new ContextLedger();
const rows = [];

await withServer(
  { serverPath, env: { AGENT_EXPERIENCE: "0" }, ledger, tag: "resurface" },
  async ({ call, read }) => {
    for (const candidate of candidates) {
      const row = { name: candidate.name, root: candidate.root ?? "?", terms: candidate.matchedTerms.length, termsList: candidate.matchedTerms, continuation: !!candidate.continuation };
      try {
        // 1. action: synthesize the prompt that should trigger the candidate
        const prompt = `please help with ${candidate.matchedTerms.slice(0, 8).join(" ")} for this task`;
        const tHook = performance.now();
        const { stdout, code } = await runSuggestHook({
          hookPath,
          prompt,
          env: { AGENT_EXPERIENCE_DIR: stateDir },
        });
        row.hookMs = Math.round(performance.now() - tHook);
        row.suggested = parseSuggestions(stdout).includes(candidate.name);
        row.hookCode = code;

        if (row.suggested && !dry) {
          // 2. check: the model's discovery path — query by the candidate's terms
          const query = [...candidate.matchedTerms].sort((a, b) => b.length - a.length)[0];
          const queryRes = await call("skills_list", { query });
          row.query = query;
          row.queryRank = queryRes.structuredContent.skills.findIndex((e) => e.name === candidate.name) + 1;
          row.queryTotal = queryRes.structuredContent.total;

          // 3+4. activate and load into context, then follow the reference
          // chain the skill's instructions point at — each hop counts.
          if (row.queryRank > 0) {
            const act = await call("activate_skill", { name: candidate.name });
            const text = act.content?.[0]?.text ?? "";
            row.activated = act.structuredContent?.name === candidate.name;
            row.loadedTokens = Math.round(text.length / 4);
            const body = text.split("\n---\n").slice(1).join("\n---\n"); // instructions, not the preamble
            const followed = await followReferences({ name: candidate.name, body, read });
            row.refsFollowed = followed.refs.length;
            row.referenceTokens = followed.tokens;
            row.chainTruncated = followed.truncated || undefined;
            row.totalUseTokens = row.loadedTokens + followed.tokens;
            // Depth accounting: which bundled references remain un-loaded across ALL chances.
            const bundle = act.structuredContent?.bundleFiles ?? [];
            row.bundleFiles = bundle;
            row.followedPaths = followed.refs.map((r) => r.path);
            const cumulative = new Set([...(priorLog[candidate.name]?.followedPaths ?? []), ...row.followedPaths]);
            row.remainingRefs = bundle.filter((f) => !cumulative.has(f)).length;
          }
        }
      } catch (e) {
        row.error = `${e?.constructor?.name ?? "Error"}: ${e?.message ?? e}`;
      }
      rows.push(row);
      process.stdout.write(`  ${rows.length}/${candidates.length} ${row.name}: ${row.suggested ? "suggested" : "silent"}${row.activated ? " → activated" : ""}${row.error ? " ⚠ " + row.error : ""}\n`);
    }
  },
);
rmSync(stateDir, { recursive: true, force: true });

// Persist the suggestion history for prune.mjs.
mkdirSync(reportDir, { recursive: true });
const log = existsSync(resurfaceLogPath) ? JSON.parse(readFileSync(resurfaceLogPath, "utf8")) : {};
for (const r of rows.filter((r) => r.suggested)) {
  const prior = priorLog[r.name] ?? {};
  const cur = log[r.name] ?? { count: 0, firstTs: null };
  cur.count += 1;
  cur.firstTs ??= new Date().toISOString();
  cur.lastTs = new Date().toISOString();
  cur.root = r.root;
  cur.matchedTerms = r.termsList;
  cur.lastBodyActivated = !!r.activated;
  cur.bundleFiles = r.bundleFiles ?? prior.bundleFiles ?? [];
  cur.followedPaths = [...new Set([...(prior.followedPaths ?? []), ...(r.followedPaths ?? [])])];
  cur.lastUseTokens = r.totalUseTokens ?? null;
  cur.fullyUsed = isFullyUsed(cur);
  log[r.name] = cur;
}
writeFileSync(resurfaceLogPath, JSON.stringify(log, null, 2), "utf8");

const suggested = rows.filter((r) => r.suggested);
const activated = rows.filter((r) => r.activated);
const loadedTokens = activated.reduce((a, r) => a + (r.loadedTokens ?? 0), 0);
const refsFollowed = activated.reduce((a, r) => a + (r.refsFollowed ?? 0), 0);
const referenceTokens = activated.reduce((a, r) => a + (r.referenceTokens ?? 0), 0);
const stillEligible = activated.filter((r) => (r.remainingRefs ?? 0) > 0);
const silentWhy = rows.filter((r) => !r.suggested && !r.error).length;

const md = [
  `# Resurfacing replay`,
  ``,
  `- **Date**: ${new Date().toISOString()}`,
  `- **Audit**: ${audit.generatedAt ?? "unknown"} · ${audit.invoked.size} skills ever invoked · ${audit.candidates.length} unactivated candidates`,
  `- **Replayed**: top ${rows.length} candidates${dry ? " (dry — hook only)" : ""} in ${((Date.now() - t0) / 1000).toFixed(1)}s`,
  ``,
  `| Loop stage | Count |`,
  `|---|---:|`,
  `| Candidates replayed | ${rows.length} |`,
  `| Surfaced by the hook (check) | ${suggested.length} |`,
  `| Found by skills_list query | ${rows.filter((r) => r.queryRank > 0).length} |`,
  `| Activated + loaded into context | ${activated.length} |`,
  `| Tokens loaded by activations | ${loadedTokens} |`,
  `| References followed into context (chained) | ${refsFollowed} |`,
  `| Tokens loaded by reference chains | ${referenceTokens} |`,
  `| **Total loop cost (bodies + references)** | **${loadedTokens + referenceTokens}** |`,
  `| Fully used this chance (body + all references) | ${activated.length - stillEligible.length} |`,
  `| Still eligible for resurfacing (references remaining) | ${stillEligible.length} |`,
  `| Silent (below threshold / cooldown) | ${silentWhy} |`,
  `| Errors | ${rows.filter((r) => r.error).length} |`,
  ``,
  `## Per-candidate chain`,
  ``,
  `| Candidate | Terms | Hook | Hook ms | Query | Rank | Body tok | Refs | Ref tok | Total | Rem |`,
  `|---|---:|---|---:|---|---:|---:|---:|---:|---:|---:|`,
  ...rows.map(
    (r) =>
      `| ${r.continuation ? "↻ " : ""}${r.name} | ${r.terms} | ${r.suggested ? "✅" : "—"} | ${r.hookMs ?? ""} | ${r.query ?? ""} | ${r.queryRank ? `#${r.queryRank}/${r.queryTotal}` : ""} | ${r.loadedTokens ?? ""} | ${r.refsFollowed ?? ""}${r.chainTruncated ? "+" : ""} | ${r.referenceTokens ?? ""} | ${r.totalUseTokens ?? ""} | ${r.remainingRefs ?? ""} |`,
  ),
  ``,
  rows.some((r) => r.error) ? `## Errors\n\n${rows.filter((r) => r.error).map((r) => `- ${r.name}: ${r.error}`).join("\n")}\n` : "",
  `Suggestion history persisted to \`report/resurface-log.json\` (input to \`prune.mjs\`).`,
].join("\n");

writeFileSync(join(reportDir, "resurface-report.md"), md, "utf8");
writeFileSync(join(reportDir, "resurface-report.json"), JSON.stringify({ meta: { date: new Date().toISOString(), topN, dry }, rows, ledgerEntries: ledger.entries }, null, 2), "utf8");
console.log(`\n${md}`);
console.log(`\nReport: ${join(reportDir, "resurface-report.md")}`);
