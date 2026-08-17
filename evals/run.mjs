#!/usr/bin/env node
// Eval runner: generate fixtures → spawn the real MCP server over stdio →
// run binary-criterion suites → score, report, and exit.
//
//   node run.mjs                       full fixture suite
//   node run.mjs --suite scale         filter to named suites (comma-separated)
//   node run.mjs --regen               force fixture regeneration
//   node run.mjs --real                read-only checks against the real inventory
import { mkdirSync, existsSync, writeFileSync } from "node:fs";
import { execSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { generateFixtures } from "./lib/fixture-gen.mjs";
import { withServer } from "./lib/client.mjs";
import { ContextLedger } from "./lib/ledger.mjs";
import { runCheck } from "./lib/check.mjs";
import {
  renderConsole,
  renderMarkdown,
  renderJson,
  renderLedgerConsole,
  renderLedgerMarkdown,
} from "./lib/report.mjs";

import { suite as tierDefaults } from "./suites/tier-defaults.mjs";
import { suite as sizeOrdering } from "./suites/size-ordering.mjs";
import { suite as pagination } from "./suites/pagination.mjs";
import { suite as queryRelevance } from "./suites/query-relevance.mjs";
import { suite as evidenceRanking } from "./suites/evidence-ranking.mjs";
import { suite as activation } from "./suites/activation.mjs";
import { suite as resourcesSecurity } from "./suites/resources-security.mjs";
import { suite as isolation } from "./suites/isolation.mjs";
import { suite as scale } from "./suites/scale.mjs";
import { suite as managementListing } from "./suites/management-listing.mjs";
import { suite as maintenance } from "./suites/maintenance.mjs";
import { suite as resurfacing } from "./suites/resurfacing.mjs";
import { suite as realInventory } from "./suites/real-inventory.mjs";

const ALL_SUITES = [
  tierDefaults,
  sizeOrdering,
  pagination,
  queryRelevance,
  evidenceRanking,
  activation,
  resourcesSecurity,
  isolation,
  scale,
  managementListing,
  maintenance,
  resurfacing,
  realInventory,
];

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..");
const serverPath = join(repoRoot, "plugins", "agent-experience", "scripts", "mcp-server.cjs");
const fixtureDir = join(here, ".fixtures");
const reportDir = join(here, "report");

const args = process.argv.slice(2);
const flags = { suite: null, regen: false, real: false, help: args.includes("--help") || args.includes("-h") };
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--suite") flags.suite = (args[i + 1] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  else if (args[i] === "--regen") flags.regen = true;
  else if (args[i] === "--real") flags.real = true;
}

if (flags.help) {
  console.log(`usage: node run.mjs [--suite a,b] [--regen] [--real]

Suites: ${ALL_SUITES.map((s) => s.name).join(", ")}
Reports land in evals/report/eval-report.{md,json}. Exit code is 1 on any
unexpected failure; documented known issues (see README) do not fail the run.`);
  process.exit(0);
}

if (!existsSync(serverPath)) {
  console.error(`server bundle not found: ${serverPath}`);
  process.exit(2);
}

const started = Date.now();
const ledger = new ContextLedger();
const measurements = [];
const results = [];

let manifest = null;
let rootPaths = null;
let ALL_ROOTS = null;
if (!flags.real) {
  manifest = generateFixtures(fixtureDir, { force: flags.regen });
  rootPaths = {
    basic: manifest.roots.basic.dir,
    second: manifest.roots.second.dir,
    scale: manifest.roots.scale.dir,
  };
  ALL_ROOTS = [rootPaths.basic, rootPaths.second, rootPaths.scale];
}

const selected = ALL_SUITES.filter((s) => (flags.real ? s.realOnly : !s.realOnly)).filter(
  (s) => !flags.suite || flags.suite.includes(s.name),
);
if (!selected.length) {
  console.error(`no suites selected (available: ${ALL_SUITES.filter((s) => (flags.real ? s.realOnly : !s.realOnly)).map((s) => s.name).join(", ")})`);
  process.exit(2);
}

for (const suite of selected) {
  const ctx = {
    repoRoot,
    serverPath,
    manifest,
    fixtureDir,
    rootPaths,
    ALL_ROOTS,
    withServer: (opts, fn) =>
      withServer({ serverPath, ledger, tag: suite.name, env: { AGENT_EXPERIENCE: "0" }, ...opts }, fn),
    measure: (row) => measurements.push(row),
  };
  try {
    await suite.run(ctx, (id, criterion, fn) =>
      runCheck(suite.name, id, criterion, fn).then((r) => {
        results.push(r);
        const mark = r.pass ? "✅" : r.known ? "⚠️ " : "❌";
        console.log(`  ${mark} ${suite.name}/${r.id} ${r.criterion}`);
      }),
    );
  } catch (e) {
    results.push({
      suite: suite.name,
      id: "SUITE",
      criterion: "suite completed without crashing",
      pass: false,
      expected: "suite runs to completion",
      actual: `${e?.constructor?.name ?? "Error"}: ${e?.message ?? String(e)}`,
      notes: "",
      known: null,
    });
    console.error(`  ❌ ${suite.name}/SUITE crashed: ${e?.message}`);
  }
}

const meta = {
  date: new Date().toISOString(),
  mode: flags.real ? "real-inventory" : "fixture",
  durationMs: Date.now() - started,
  commit: (() => {
    try {
      return execSync("git rev-parse --short HEAD", { cwd: repoRoot, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
    } catch {
      return "unknown";
    }
  })(),
};

mkdirSync(reportDir, { recursive: true });
writeFileSync(join(reportDir, "eval-report.md"), renderMarkdown(results, measurements, meta) + "\n" + renderLedgerMarkdown(ledger), "utf8");
writeFileSync(join(reportDir, "eval-report.json"), renderJson(results, measurements, meta, ledger), "utf8");

console.log(renderConsole(results, measurements, meta));
console.log(renderLedgerConsole(ledger));
console.log(`\nReport: ${join(reportDir, "eval-report.md")}`);

const unexpected = results.filter((r) => !r.pass && !r.known).length;
process.exit(unexpected ? 1 : 0);
