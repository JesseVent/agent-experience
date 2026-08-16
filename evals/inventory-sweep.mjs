#!/usr/bin/env node
// Full-inventory context sweep — the context ledger scaled to every skill you
// have installed, plus a management report. Activates each unique discoverable
// skill against the real catalogue (read-only, AGENT_EXPERIENCE=0 so no events
// are recorded) and produces:
//
//   - what browsing the whole catalogue costs (names tier)
//   - what activating EVERY skill loads, per skill, in tokens
//   - what's loadable on demand: every skill:// reference, with sizes
//   - a dedupe shortlist: names duplicated across roots, which copy wins
//     resolution, whether copies diverged, what to remove
//   - a dormant shortlist: heaviest skills with no recorded invocation
//
//   node inventory-sweep.mjs [--with-references] [--roots a,b]
//
// Dormancy sources, in order: audit.json (transcript-based, run the audit to
// generate), then experience events (activations recorded by the server),
// else reported unknown.
//
// Output: evals/report/inventory-sweep.{md,json} + console summary.
import { mkdirSync, existsSync, statSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { withServer } from "./lib/client.mjs";
import { ContextLedger } from "./lib/ledger.mjs";
import { estimateTokens, jsonChars } from "./lib/check.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..");
const serverPath = join(repoRoot, "plugins", "agent-experience", "scripts", "mcp-server.cjs");
const reportDir = join(here, "report");

const args = process.argv.slice(2);
const withReferences = args.includes("--with-references");
const rootsFlag = args.includes("--roots") ? args[args.indexOf("--roots") + 1]?.split(",").map((s) => s.trim()).filter(Boolean) : undefined;

if (!existsSync(serverPath)) {
  console.error(`server bundle not found: ${serverPath}`);
  process.exit(2);
}

/** Mirrors defaultRoots() in the server so root labels can map back to dirs for stat-ing bundle files. */
function rootLabelDirs() {
  const home = homedir();
  const map = new Map([
    [".agents", join(home, ".agents", "skills")],
    [".claude", join(home, ".claude", "skills")],
    ["project", join(process.cwd(), ".agents", "skills")],
  ]);
  const pluginsDir = join(home, ".zcode", "cli", "plugins");
  if (existsSync(pluginsDir)) {
    for (const ver of readdirSync(pluginsDir)) {
      try {
        for (const name of readdirSync(join(pluginsDir, ver))) {
          const skillsDir = join(pluginsDir, ver, name, "skills");
          if (existsSync(skillsDir)) map.set(`plugin:${name}`, skillsDir);
        }
      } catch {
        /* unreadable plugin dir */
      }
    }
  }
  return map;
}

/** Invocation knowledge, best source first. Returns null when nothing is on disk. */
function loadDormancy() {
  const auditPath = join(homedir(), ".agents", "experience", "audit.json");
  if (existsSync(auditPath)) {
    try {
      const a = JSON.parse(readFileSync(auditPath, "utf8"));
      const used = a.used ?? a.invoked ?? []; // audit.json calls it "used"; accept either
      const invoked = new Set(
        used.map((x) => (typeof x === "string" ? x : x?.name)).filter((n) => typeof n === "string"),
      );
      if (invoked.size || Array.isArray(a.dormant)) {
        const discretionary = used.filter((x) => x && typeof x === "object" && x.mandated !== true).length;
        return {
          source: `audit.json${a.generatedAt ? ` (${a.generatedAt})` : ""}`,
          invoked,
          dormant: Array.isArray(a.dormant) ? a.dormant : null,
          discretionary,
        };
      }
    } catch {
      /* unreadable audit falls through */
    }
  }
  const eventsDir = join(homedir(), ".agents", "experience", "events");
  if (existsSync(eventsDir)) {
    const invoked = new Set();
    for (const f of readdirSync(eventsDir).filter((f) => f.endsWith(".jsonl"))) {
      for (const line of readFileSync(join(eventsDir, f), "utf8").split("\n")) {
        if (!line.trim()) continue;
        try {
          const e = JSON.parse(line);
          const n = e?.skill?.name ?? e?.skill;
          if (e?.type === "activated" && typeof n === "string") invoked.add(n);
        } catch {
          /* skip malformed line */
        }
      }
    }
    if (invoked.size) return { source: "experience events (activations through this server)", invoked, dormant: null };
  }
  return null;
}

const percentile = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
const bucket = (tok) =>
  tok <= 500 ? "≤500" : tok <= 1500 ? "501-1500" : tok <= 3000 ? "1501-3000" : tok <= 5000 ? "3001-5000" : ">5000";

const t0 = Date.now();
const ledger = new ContextLedger();
const labelDirs = rootsFlag ? null : rootLabelDirs(); // explicit roots get custom-N labels the server assigns positionally

const rows = [];
const dedupe = [];
const failures = [];

await withServer(
  { serverPath, roots: rootsFlag, env: { AGENT_EXPERIENCE: "0" }, ledger, tag: "sweep" },
  async ({ call, read }) => {
    const namesRes = await call("skills_list", {});
    const namesSc = namesRes.structuredContent;
    const browseTokens = estimateTokens(jsonChars(namesSc));
    const catalogueEntries = Object.values(namesSc.skills).flat().length;
    const uniqueNames = new Set(Object.values(namesSc.skills).flat());

    console.log(
      `Sweeping ${uniqueNames.size} unique skills (${catalogueEntries} catalogue entries)${withReferences ? ", reading every reference" : ""}…`,
    );

    let done = 0;
    for (const name of uniqueNames) {
      try {
        const act = await call("activate_skill", { name });
        const textChars = act.content?.[0]?.text?.length ?? 0;
        const meta = act.structuredContent ?? {};
        const files = meta.bundleFiles ?? [];
        const root = meta.root ?? meta.ambiguousRoots?.[0] ?? "?";

        let referenceChars = 0;
        let measuredFiles = 0;
        for (const f of files) {
          if (withReferences) {
            try {
              const r = await read(`skill://${name}/${f}`);
              const c = r.contents?.[0];
              referenceChars += c?.text?.length ?? c?.blob?.length ?? 0; // blob length = base64 chars, i.e. what actually enters context
              measuredFiles++;
            } catch {
              /* unreadable reference; counted via stat below when possible */
            }
          } else if (labelDirs) {
            const dir = labelDirs.get(root);
            if (dir) {
              try {
                referenceChars += statSync(join(dir, name, f)).size; // bytes ≈ chars for text; binary would inflate ~33% as base64
                measuredFiles++;
              } catch {
                /* vanished */
              }
            }
          }
        }

        rows.push({
          name,
          root,
          activationTokens: Math.round(textChars / 4),
          bundleFileCount: files.length,
          measuredFiles,
          referenceTokens: Math.round(referenceChars / 4),
          fullLoadTokens: Math.round(textChars / 4 + referenceChars / 4),
        });

        // Management signal: this name exists in several roots. Probe each copy
        // (activate with root disambiguation) to recommend keep/remove.
        const dupRoots = meta.ambiguousRoots ?? [];
        if (dupRoots.length > 1) {
          const copies = [];
          for (const r of dupRoots) {
            const c = await call("activate_skill", { name, root: r });
            const sc = c.structuredContent ?? {};
            const body = (c.content?.[0]?.text ?? "").split("\n---\n").slice(1).join("\n---\n"); // strip the preamble (it names the root)
            copies.push({
              root: r,
              sizeBytes: sc.sizeBytes ?? 0,
              bundleFileCount: (sc.bundleFiles ?? []).length,
              description: sc.description ?? "",
              bodyChars: body.length,
              body,
            });
          }
          const identical = copies.every((c) => c.body === copies[0].body && c.description === copies[0].description);
          dedupe.push({
            name,
            keep: copies[0].root, // first-match-wins: the copy resolution actually loads
            copies: copies.map(({ body, ...c }) => c), // keep bodies out of the report; sizes suffice
            identical,
            reclaimableBytes: identical ? copies.slice(1).reduce((a, c) => a + (c.sizeBytes ?? 0), 0) : 0,
          });
        }
      } catch (e) {
        failures.push({ name, error: `${e?.constructor?.name ?? "Error"}: ${e?.message ?? e}` });
      }
      if (++done % 50 === 0) console.log(`  ${done}/${uniqueNames.size}`);
    }

    // Aggregate + render
    const dormancy = loadDormancy();
    const actTokens = rows.map((r) => r.activationTokens).sort((a, b) => a - b);
    const sum = (xs) => xs.reduce((a, b) => a + b, 0);
    const totalAct = sum(actTokens);
    const refTokens = sum(rows.map((r) => r.referenceTokens));
    const fullTokens = sum(rows.map((r) => r.fullLoadTokens));
    const withBundles = rows.filter((r) => r.bundleFileCount > 0);
    const buckets = {};
    for (const t of actTokens) buckets[bucket(t)] = (buckets[bucket(t)] ?? 0) + 1;

    const disabledRes = await call("skills_list", { includeDisabled: true });
    const disabledCount = disabledRes.structuredContent.total - namesSc.total;

    rows.sort((a, b) => b.fullLoadTokens - a.fullLoadTokens);
    const top = rows.slice(0, 15);

    const neverInvoked = dormancy
      ? rows.filter((r) => !dormancy.invoked.has(r.name)).map((r) => ({ name: r.name, root: r.root, fullLoadTokens: r.fullLoadTokens, activationTokens: r.activationTokens }))
      : [];
    const dormantTop = neverInvoked.slice(0, 10);
    const reclaimableBytes = sum(dedupe.filter((d) => d.identical).map((d) => d.reclaimableBytes));

    const meta = {
      date: new Date().toISOString(),
      durationMs: Date.now() - t0,
      skills: rows.length,
      catalogueEntries,
      duplicatedNames: dedupe.length,
      failures: failures.length,
      disabledSkipped: disabledCount,
      roots: Object.keys(namesSc.skills),
      referenceMode: withReferences ? "read (actual loaded chars)" : "stat (bytes, not loaded)",
      browseTokens,
      activation: {
        total: totalAct,
        mean: Math.round(totalAct / (rows.length || 1)),
        median: percentile(actTokens, 50),
        p90: percentile(actTokens, 90),
        max: actTokens[actTokens.length - 1] ?? 0,
      },
      references: {
        skillsWithBundles: withBundles.length,
        totalFiles: sum(rows.map((r) => r.bundleFileCount)),
        tokensIfAllRead: refTokens,
      },
      fullLoadTotal: fullTokens,
      activationBuckets: buckets,
      dedupe: {
        duplicatedNames: dedupe.length,
        identical: dedupe.filter((d) => d.identical).length,
        diverged: dedupe.filter((d) => !d.identical).length,
        reclaimableBytes,
      },
      dormancy: dormancy
        ? { source: dormancy.source, invoked: dormancy.invoked.size, neverInvoked: neverInvoked.length, auditDormant: dormancy.dormant?.length ?? null }
        : { source: "none available" },
    };

    const md = [
      `# Inventory context sweep`,
      ``,
      `- **Date**: ${meta.date}`,
      `- **Duration**: ${(meta.durationMs / 1000).toFixed(1)}s for ${meta.skills} unique skills (${catalogueEntries} catalogue entries, ${dedupe.length} duplicated names; +${meta.disabledSkipped} disabled, skipped)`,
      `- **Roots**: ${meta.roots.join(", ")}`,
      `- **Failures**: ${meta.failures}`,
      `- **References**: ${meta.referenceMode}`,
      ``,
      `## What gets loaded`,
      ``,
      `| Path | Tokens |`,
      `|---|---:|`,
      `| Browse the whole catalogue (names tier, every request it's needed) | ${browseTokens} |`,
      `| Activate every unique skill once (all ${meta.skills}) | ${totalAct} |`,
      `| …mean / median / p90 / max per activation | ${meta.activation.mean} / ${meta.activation.median} / ${meta.activation.p90} / ${meta.activation.max} |`,
      `| Read every reference of every skill (${meta.references.totalFiles} files across ${meta.references.skillsWithBundles} skills) | ${refTokens} |`,
      `| **Everything, end to end** | **${fullTokens + browseTokens}** |`,
      ``,
      `Activation-size distribution: ${Object.entries(buckets).map(([b, n]) => `${b}: ${n}`).join(" · ")}`,
      ``,
      `## Dedupe shortlist (${dedupe.length} duplicated names, ${(reclaimableBytes / 1024).toFixed(0)}KB reclaimable)`,
      ``,
      `Resolution is first-match-wins, so only the **Keep** copy ever loads. Identical copies are safe to delete; diverged ones need a manual decision — the copy you have been editing may be the one that never loads.`,
      ``,
      `| Name | Keep | Copies | Content | Action |`,
      `|---|---|---|---|---|`,
      ...dedupe.map((d) =>
        `| ${d.name} | ${d.keep} | ${d.copies.map((c) => `${c.root} (${(c.sizeBytes / 1024).toFixed(0)}KB)`).join(", ")} | ${d.identical ? "identical" : "**diverged**"} | ${d.identical ? `delete the non-${d.keep} copies` : "review manually, then remove the loser"} |`,
      ),
      dedupe.length === 0 ? "_No duplicated names — nothing to dedupe._" : "",
      ``,
      `## Dormant — heaviest skills with no recorded invocation`,
      ``,
      dormancy
        ? [
            `Source: ${dormancy.source} · ${dormancy.invoked.size} skills ever invoked (${dormancy.discretionary ?? dormancy.invoked.size} discretionary) · ${neverInvoked.length} never invoked${dormancy.dormant ? ` · audit flags ${dormancy.dormant.length} as fully dormant (no invocation AND no prompt overlap)` : ""}.`,
            ``,
            `| Skill | Root | Activation tok | Full-load tok |`,
            `|---|---|---:|---:|`,
            ...dormantTop.map((d) => `| ${d.name} | ${d.root} | ${d.activationTokens} | ${d.fullLoadTokens} |`),
            dormantTop.length === 0 ? "_Every skill has been invoked at least once._" : "",
          ].join("\n")
        : `_No invocation data on disk. Transcript-based dormancy: \`node "${serverPath.replace("mcp-server", "audit")}" --out ~/.agents/experience\`, then re-run the sweep._`,
      ``,
      `## Heaviest skills by full-load cost (activation + all references)`,
      ``,
      `| Skill | Root | Activation tok | Files | References tok | Full load tok |`,
      `|---|---|---:|---:|---:|---:|`,
      ...top.map((r) => `| ${r.name} | ${r.root} | ${r.activationTokens} | ${r.bundleFileCount} | ${r.referenceTokens} | ${r.fullLoadTokens} |`),
      ``,
      failures.length ? `## Failures\n\n${failures.map((f) => `- ${f.name}: ${f.error}`).join("\n")}\n` : "",
    ].join("\n");

    mkdirSync(reportDir, { recursive: true });
    writeFileSync(join(reportDir, "inventory-sweep.md"), md, "utf8");
    writeFileSync(join(reportDir, "inventory-sweep.json"), JSON.stringify({ meta, rows, dedupe, neverInvoked, failures, ledgerEntries: ledger.entries }, null, 2), "utf8");

    console.log(md);
    console.log(`\nFull per-skill data: ${join(reportDir, "inventory-sweep.json")}`);
    console.log(`Report: ${join(reportDir, "inventory-sweep.md")}`);
  },
);
