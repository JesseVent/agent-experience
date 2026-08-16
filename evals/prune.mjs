#!/usr/bin/env node
// Prune — the terminal stage of the resurfacing loop. Skills get surfaced at
// action time (resurface.mjs / the suggest hook); the ones that never earn an
// activation fall out here, in three tiers of increasing certainty:
//
//   1. duplicate copies  — same name in several roots, byte-identical bodies.
//      Resolution is first-match-wins so every non-winning copy is unreachable
//      dead weight. Zero-risk deletions. (Diverged copies are listed for a
//      manual decision, never auto-deleted.)
//   2. hard dormant      — the audit's dormant list: never invoked AND no
//      prompt vocabulary overlap. Deletion shortlist, needs --include-dormant.
//   3. resurface-rejected — never invoked, was surfaced by a replay, the
//      chance is older than --grace-days (default 14), still never activated.
//      Needs --include-dormant like tier 2.
//
// Never pruned: anything in the audit's used list, resolution winners,
// disabled skills (invisible anyway — listed separately).
//
//   node prune.mjs                     # dry-run: print the plan
//   node prune.mjs --apply             # execute tier 1 only
//   node prune.mjs --apply --include-dormant   # also tiers 2+3
//
// A receipt lands in report/prune-receipt.json. Deleting skill directories is
// destructive and outside version control — the dry-run default is deliberate.
import { existsSync, readFileSync, mkdirSync, writeFileSync, rmSync, statSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { withServer } from "./lib/client.mjs";
import { loadAudit, rootLabelDirs, isFullyUsed } from "./lib/inventory.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..");
const serverPath = join(repoRoot, "plugins", "agent-experience", "scripts", "mcp-server.cjs");
const reportDir = join(here, "report");
const resurfaceLogPath = join(reportDir, "resurface-log.json");

const args = process.argv.slice(2);
const apply = args.includes("--apply");
const includeDormant = args.includes("--include-dormant");
const graceDays = args.includes("--grace-days") ? Number(args[args.indexOf("--grace-days") + 1] ?? 14) : 14;

const audit = loadAudit();
if (!audit) {
  console.error("No audit.json on disk — prune refuses to run blind. Generate one:");
  console.error(`  node "${serverPath.replace("mcp-server", "audit")}" --out ~/.agents/experience`);
  process.exit(2);
}
const auditAgeDays = audit.generatedAt ? (Date.now() - Date.parse(audit.generatedAt)) / 86_400_000 : Infinity;
if (auditAgeDays > 7) {
  console.error(`audit.json is ${Math.floor(auditAgeDays)}d old — regenerate it before pruning.`);
  process.exit(2);
}

const resurfaceLog = existsSync(resurfaceLogPath) ? JSON.parse(readFileSync(resurfaceLogPath, "utf8")) : {};
const graceCutoff = Date.now() - graceDays * 86_400_000;

function dirSize(p) {
  let total = 0;
  const walk = (d) => {
    try {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const full = join(d, e.name);
        if (e.isDirectory()) walk(full);
        else total += statSync(full).size;
      }
    } catch {
      /* unreadable */
    }
  };
  walk(p);
  return total;
}

await withServer({ serverPath, env: { AGENT_EXPERIENCE: "0" } }, async ({ call }) => {
  // Inventory: paged full-tier walk for duplicateRoots + the visible set.
  const namesRes = await call("skills_list", { includeDisabled: true });
  const allEntries = [];
  let offset = 0;
  for (let guard = 0; guard < 100; guard++) {
    const r = await call("skills_list", { detail: "full", limit: 2000, offset, includeDisabled: true });
    allEntries.push(...r.structuredContent.skills);
    if (!r.structuredContent.truncated) break;
    offset += r.structuredContent.returned;
  }
  const labelDirs = rootLabelDirs();
  const disabled = new Set(allEntries.filter((e) => e.disabled).map((e) => e.name));

  // Tier 1: duplicates — probe each copy, keep the winner, prune identical losers.
  const tier1 = [];
  const manual = [];
  for (const entry of allEntries) {
    const roots = entry.duplicateRoots;
    if (!roots || roots.length < 2) continue;
    if (tier1.some((t) => t.name === entry.name) || manual.some((m) => m.name === entry.name)) continue; // once per name
    if (audit.invoked.has(entry.name)) continue; // never prune a used skill
    const copies = [];
    for (const root of roots) {
      const c = await call("activate_skill", { name: entry.name, root });
      const text = c.content?.[0]?.text ?? "";
      const body = text.split("\n---\n").slice(1).join("\n---\n");
      copies.push({ root, body, description: c.structuredContent?.description ?? "", dir: join(labelDirs.get(root) ?? "", entry.name) });
    }
    const identical = copies.every((c) => c.body === copies[0].body && c.description === copies[0].description);
    if (identical) {
      tier1.push({
        name: entry.name,
        keep: copies[0].root,
        remove: copies.slice(1).map((c) => ({ root: c.root, dir: c.dir, bytes: existsSync(c.dir) ? dirSize(c.dir) : 0 })),
      });
    } else {
      manual.push({ name: entry.name, roots, reason: "copies diverged — decide which content to keep" });
    }
  }

  // Tier 2: hard dormant (never invoked, no vocabulary overlap), still installed and visible.
  const tier2 = audit.dormant
    .filter((n) => !audit.invoked.has(n) && !disabled.has(n) && allEntries.some((e) => e.name === n && !e.disabled))
    .map((n) => {
      const e = allEntries.find((x) => x.name === n);
      const dir = join(labelDirs.get(e.root) ?? "", n);
      return { name: n, root: e.root, dir, bytes: existsSync(dir) ? dirSize(dir) : 0 };
    });

  // Tier 3: resurface-rejected — given chances past the grace window and the
  // skill was never FULLY used (activation alone doesn't count while bundled
  // references remain unread; reference-only activity never counts at all).
  const tier3 = Object.entries(resurfaceLog)
    .filter(([name, l]) => {
      const lastTs = Date.parse(l.lastTs ?? l.firstTs ?? "");
      return (
        !audit.invoked.has(name) &&
        !disabled.has(name) &&
        !isFullyUsed(l) &&
        !Number.isNaN(lastTs) &&
        lastTs < graceCutoff &&
        allEntries.some((e) => e.name === name && !e.disabled)
      );
    })
    .map(([name, l]) => {
      const e = allEntries.find((x) => x.name === name);
      const dir = join(labelDirs.get(e.root) ?? "", name);
      return { name, root: e.root, dir, bytes: existsSync(dir) ? dirSize(dir) : 0, chances: l.count, lastChance: l.lastTs ?? l.firstTs };
    });

  const sumBytes = (xs) => xs.reduce((a, x) => a + (x.bytes ?? x.remove?.reduce((b, r) => b + r.bytes, 0) ?? 0), 0);

  console.log(`\nPrune plan (audit ${audit.generatedAt}, ${audit.invoked.size} skills ever invoked — those are never pruned)`);
  console.log(`\nTier 1 — duplicate copies, identical bodies (${tier1.length} names, ${(sumBytes(tier1) / 1024).toFixed(0)}KB):`);
  for (const t of tier1) console.log(`  ${t.name}: keep ${t.keep}, remove ${t.remove.map((r) => r.root).join(", ")}`);
  console.log(`\nTier 2 — hard dormant, no invocation and no prompt overlap (${tier2.length}, ${(sumBytes(tier2) / 1024).toFixed(0)}KB)${includeDormant ? "" : " — needs --include-dormant"}:`);
  for (const t of tier2) console.log(`  ${t.name} (${t.root}, ${(t.bytes / 1024).toFixed(0)}KB)`);
  console.log(`\nTier 3 — resurfaced but never activated, chance older than ${graceDays}d (${tier3.length})${includeDormant ? "" : " — needs --include-dormant"}:`);
  for (const t of tier3) console.log(`  ${t.name} (${t.chances} chance(s), last ${t.lastChance})`);
  if (manual.length) {
    console.log(`\nManual review — diverged duplicates (never auto-deleted):`);
    for (const m of manual) console.log(`  ${m.name}: ${m.reason} [${m.roots.join(", ")}]`);
  }
  console.log(`\nExcluded: ${audit.invoked.size} ever-invoked, ${disabled.size} disabled (invisible), all resolution winners.`);

  const targets = [
    ...(apply ? tier1.flatMap((t) => t.remove) : []),
    ...(apply && includeDormant ? tier2 : []),
    ...(apply && includeDormant ? tier3 : []),
  ].filter((t) => t.dir && existsSync(t.dir));

  const receipt = { date: new Date().toISOString(), applied: apply, includeDormant, graceDays, deleted: [], tiers: { duplicates: tier1, dormant: tier2, resurfaceRejected: tier3, manual } };
  if (apply && targets.length) {
    for (const t of targets) {
      rmSync(t.dir, { recursive: true, force: true });
      receipt.deleted.push({ dir: t.dir, bytes: t.bytes ?? 0 });
    }
    console.log(`\nDeleted ${receipt.deleted.length} skill directories (${(receipt.deleted.reduce((a, d) => a + d.bytes, 0) / 1024).toFixed(0)}KB).`);
  } else if (apply) {
    console.log(`\nNothing eligible to delete.`);
  } else {
    console.log(`\nDry run — nothing deleted. Re-run with --apply${tier2.length || tier3.length ? " (add --include-dormant for tiers 2+3)" : ""}.`);
  }
  mkdirSync(reportDir, { recursive: true });
  writeFileSync(join(reportDir, "prune-receipt.json"), JSON.stringify(receipt, null, 2), "utf8");
  console.log(`Receipt: ${join(reportDir, "prune-receipt.json")}`);
});
