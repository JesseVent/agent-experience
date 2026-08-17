#!/usr/bin/env node
// Behavioral eval: does a real model, given only the two discovery tools,
// actually find and activate the right skill for a task?
//
// The deterministic suite (74 checks) proves the disclosure CONTRACT; this
// proves the BEHAVIOR. 50 task prompts over 25 fixture skills (2 per skill:
// one with the skill's trigger vocabulary, one paraphrased near-miss), run
// through the real MCP server via a standard Anthropic-protocol tool loop.
//
//   node behavioral/run.mjs                  # all 50
//   node behavioral/run.mjs --limit 5        # first 5 cases (smoke)
//   node behavioral/run.mjs --only 11a,11b   # specific cases
//   node behavioral/run.mjs --concurrency 4
//
// Env: ANTHROPIC_API_KEY (required), ANTHROPIC_BASE_URL (default
// https://openrouter.ai/api/v1), BEHAVIORAL_MODEL or
// ANTHROPIC_DEFAULT_HAIKU_MODEL (required). Designed for a cheap/free model —
// the question is whether discovery works at all, not whether the model is
// smart. Not part of CI: costs money and depends on an external provider.
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { withServer } from "../lib/client.mjs";
import { CASES, SKILLS, buildBehavioralFixtures } from "./cases.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..", "..");
const serverPath = join(repoRoot, "plugins", "agent-experience", "scripts", "mcp-server.cjs");
const fixtureDir = join(repoRoot, "evals", ".fixtures", "behavioral");
const reportDir = join(repoRoot, "evals", "report");

const args = process.argv.slice(2);
const flags = { limit: 0, only: null, concurrency: 3 };
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--limit") flags.limit = Number(args[i + 1] ?? 0);
  else if (args[i] === "--only") flags.only = new Set((args[i + 1] ?? "").split(",").map((s) => s.trim()).filter(Boolean));
  else if (args[i] === "--concurrency") flags.concurrency = Number(args[i + 1] ?? 3);
}

const MODEL = process.env.BEHAVIORAL_MODEL ?? process.env.ANTHROPIC_DEFAULT_HAIKU_MODEL ?? "";
const BASE = (process.env.ANTHROPIC_BASE_URL ?? "https://openrouter.ai/api/v1").replace(/\/+$/, "");
const API_KEY = process.env.ANTHROPIC_API_KEY ?? "";
if (!MODEL || !API_KEY) {
  console.error("Need ANTHROPIC_API_KEY and BEHAVIORAL_MODEL (or ANTHROPIC_DEFAULT_HAIKU_MODEL).");
  process.exit(2);
}
const endpoint = BASE.endsWith("/v1") ? `${BASE}/messages` : `${BASE}/v1/messages`;

const MAX_TURNS = 6;
const MAX_TOKENS = 700;

const SYSTEM = `You are a coding agent with a library of installed Agent Skills, available through two tools:

- skills_list: see what skills are installed. With no arguments it returns every skill name grouped by root (cheap, complete). With a query it returns matching skills with short descriptions.
- activate_skill: load one skill's full instructions into context.

If an installed skill would help with the user's task, find it with skills_list and activate the right one, then answer. If none applies, just answer. Activate at most one skill. End every task with a single line: "SKILL: <name>" or "SKILL: none".`;

const TOOLS = [
  {
    name: "skills_list",
    description:
      "Find an Agent Skill for the current task, then call activate_skill to load its instructions. Called with no arguments it returns every skill name grouped by root — the complete catalogue, cheaply. Pass a query to get matching skills with descriptions.",
    input_schema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Case-insensitive substring filter on skill name and description." },
        root: { type: "string", description: "Filter to a specific root." },
        limit: { type: "number", description: "Maximum number of skills to return." },
        offset: { type: "number", description: "Index to start the page at." },
        detail: { type: "string", enum: ["names", "summary", "full"], description: "How much to return per skill." },
      },
    },
  },
  {
    name: "activate_skill",
    description: "Load the full SKILL.md instructions for one skill into context.",
    input_schema: {
      type: "object",
      properties: {
        name: { type: "string", description: "The skill name (matches the SKILL.md 'name' field)." },
        root: { type: "string", description: "Specific root to resolve from if the name exists in multiple roots." },
      },
      required: ["name"],
    },
  },
];

let requestCount = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** One Anthropic-protocol request, with 429/5xx backoff. */
async function apiCall(body) {
  for (let attempt = 0; attempt < 6; attempt++) {
    requestCount += 1;
    let res;
    try {
      res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "anthropic-version": "2023-06-01",
          "x-api-key": API_KEY,
          authorization: `Bearer ${API_KEY}`,
        },
        body: JSON.stringify({ model: MODEL, max_tokens: MAX_TOKENS, ...body }),
      });
    } catch (err) {
      if (attempt === 5) throw err;
      await sleep(2000 * (attempt + 1));
      continue;
    }
    if (res.ok) return res.json();
    const text = await res.text();
    if ((res.status === 429 || res.status >= 500) && attempt < 5) {
      await sleep(3000 * (attempt + 1) + Math.random() * 1000);
      continue;
    }
    throw new Error(`API ${res.status}: ${text.slice(0, 200)}`);
  }
  throw new Error("unreachable");
}

/** Run one case's tool loop against the live MCP server. */
async function runCase({ call }, testCase) {
  const trace = { listCalls: 0, queries: [], activations: [], notFound: [], tokensIn: 0, tokensOut: 0, turns: 0, finalLine: "" };
  const messages = [{ role: "user", content: testCase.prompt }];

  for (let turn = 0; turn < MAX_TURNS; turn++) {
    const response = await apiCall({ system: SYSTEM, tools: TOOLS, messages });
    trace.turns += 1;
    trace.tokensIn += response.usage?.input_tokens ?? 0;
    trace.tokensOut += response.usage?.output_tokens ?? 0;
    const blocks = response.content ?? [];
    messages.push({ role: "assistant", content: blocks });

    const toolUses = blocks.filter((b) => b.type === "tool_use");
    if (toolUses.length === 0) {
      trace.finalLine = (blocks.find((b) => b.type === "text")?.text ?? "").trim().split("\n").pop() ?? "";
      break;
    }
    const results = [];
    for (const use of toolUses) {
      let text = "";
      try {
        if (use.name === "skills_list") {
          trace.listCalls += 1;
          if (use.input?.query) trace.queries.push(use.input.query);
          const r = await call("skills_list", use.input ?? {});
          text = r.content?.[0]?.text ?? "{}";
        } else if (use.name === "activate_skill") {
          const name = String(use.input?.name ?? "");
          const r = await call("activate_skill", use.input ?? {});
          text = r.content?.[0]?.text ?? "{}";
          if (/SKILL_NOT_FOUND/.test(text)) trace.notFound.push(name);
          else if (name) trace.activations.push(name);
        } else {
          text = `Error: unknown tool ${use.name}`;
        }
      } catch (err) {
        text = `Error: ${err instanceof Error ? err.message : String(err)}`;
      }
      results.push({ type: "tool_result", tool_use_id: use.id, content: String(text).slice(0, 12000) });
    }
    messages.push({ role: "user", content: results });
    if (response.stop_reason === "end_turn") break;
  }

  const activatedExpected = trace.activations.includes(testCase.skill);
  const outcome = activatedExpected
    ? trace.activations.length === 1 && trace.notFound.length === 0
      ? "clean"
      : "pass-messy"
    : trace.activations.length > 0 || trace.notFound.length > 0
      ? "wrong"
      : "missed";
  return { ...testCase, outcome, trace };
}

function summarise(results) {
  const by = (fn) => {
    const subset = results.filter(fn);
    const n = subset.length || 1;
    return {
      n: subset.length,
      pass: subset.filter((r) => r.outcome === "clean" || r.outcome === "pass-messy").length,
      tokens: Math.round(subset.reduce((a, r) => a + r.trace.tokensIn + r.trace.tokensOut, 0) / n),
      listCalls: +(subset.reduce((a, r) => a + r.trace.listCalls, 0) / n).toFixed(1),
    };
  };
  const flatListingTokens = Math.round(
    SKILLS.reduce((a, s) => a + s.name.length + s.description.length + 6, 0) / 4,
  );
  return {
    model: MODEL,
    total: results.length,
    overall: by(() => true),
    exact: by((r) => r.style === "exact"),
    paraphrase: by((r) => r.style === "paraphrase"),
    hallucinatedActivations: results.reduce((a, r) => a + r.trace.notFound.length, 0),
    neverListed: results.filter((r) => r.trace.listCalls === 0 && (r.outcome === "wrong" || r.outcome === "missed")).length,
    flatListingTokens,
    requests: requestCount,
  };
}

function renderReport(results, summary, durationMs) {
  const pct = (x, n) => `${Math.round((100 * x) / (n || 1))}%`;
  const lines = [
    `# Behavioral eval — does discovery activate the right skill?`,
    "",
    `Model \`${summary.model}\` · ${summary.total} cases (25 skills × 2 prompt styles) · ${summary.requests} API requests · ${(durationMs / 1000).toFixed(0)}s`,
    "",
    `## Headline`,
    "",
    `| Segment | n | Activated expected skill | Mean journey tokens (in+out) | Mean skills_list calls |`,
    `|---|---|---|---|---|`,
    `| overall | ${summary.overall.n} | **${summary.overall.pass} (${pct(summary.overall.pass, summary.overall.n)})** | ${summary.overall.tokens} | ${summary.overall.listCalls} |`,
    `| exact vocabulary | ${summary.exact.n} | ${summary.exact.pass} (${pct(summary.exact.pass, summary.exact.n)}) | ${summary.exact.tokens} | ${summary.exact.listCalls} |`,
    `| paraphrased near-miss | ${summary.paraphrase.n} | ${summary.paraphrase.pass} (${pct(summary.paraphrase.pass, summary.paraphrase.n)}) | ${summary.paraphrase.tokens} | ${summary.paraphrase.listCalls} |`,
    "",
    `Reference: injecting every name+description flat costs ~${summary.flatListingTokens} tokens on EVERY request; a successful journey here cost a mean of ${summary.overall.tokens} once.`,
    summary.hallucinatedActivations > 0
      ? `⚠️ ${summary.hallucinatedActivations} activation attempt(s) named a skill that does not exist (SKILL_NOT_FOUND) — the model guessed instead of listing.`
      : `No hallucinated activations (no SKILL_NOT_FOUND).`,
    summary.neverListed > 0 ? `⚠️ ${summary.neverListed} failed case(s) never called skills_list at all.` : `Every failed case at least attempted discovery.`,
    "",
    `## Per-case`,
    "",
    `| Case | Skill | Style | Outcome | Lists | Queries | Activated | Not found | Tokens |`,
    `|---|---|---|---|---|---|---|---|---|`,
  ];
  for (const r of results) {
    lines.push(
      `| ${r.id} | ${r.skill} | ${r.style} | ${r.outcome} | ${r.trace.listCalls} | ${r.trace.queries.map((q) => `"${q}"`).join(", ") || "—"} | ${r.trace.activations.join(", ") || "—"} | ${r.trace.notFound.join(", ") || "—"} | ${r.trace.tokensIn + r.trace.tokensOut} |`,
    );
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
const started = Date.now();
const selected = CASES.filter((c) => (flags.only ? flags.only.has(c.id) : true)).slice(
  0,
  flags.limit > 0 ? flags.limit : undefined,
);
console.log(`behavioral eval — model=${MODEL} cases=${selected.length} endpoint=${new URL(endpoint).host}${new URL(endpoint).pathname}`);

const behavioralRoot = buildBehavioralFixtures(fixtureDir);
const results = [];
let done = 0;

await withServer(
  { serverPath, roots: [behavioralRoot], env: { AGENT_EXPERIENCE: "0" }, tag: "behavioral" },
  async (api) => {
    const queue = [...selected];
    const workers = Array.from({ length: Math.max(1, Math.min(flags.concurrency, queue.length)) }, async () => {
      for (;;) {
        const testCase = queue.shift();
        if (testCase === undefined) return;
        try {
          const result = await runCase(api, testCase);
          results.push(result);
          done += 1;
          const mark = result.outcome === "clean" ? "✅" : result.outcome === "pass-messy" ? "🟡" : result.outcome === "wrong" ? "❌" : "⚠️ ";
          console.log(`  ${mark} ${result.id} ${result.skill} [${result.style}] ${result.outcome} (${result.trace.tokensIn + result.trace.tokensOut} tok)`);
        } catch (err) {
          results.push({ ...testCase, outcome: "error", trace: { listCalls: 0, queries: [], activations: [], notFound: [], tokensIn: 0, tokensOut: 0, turns: 0, finalLine: String(err).slice(0, 120) } });
          done += 1;
          console.log(`  💥 ${testCase.id} ${testCase.skill} ERROR ${String(err.message ?? err).slice(0, 120)}`);
        }
        await sleep(400); // free-tier politeness
      }
    });
    await Promise.all(workers);
  },
);

results.sort((a, b) => a.id.localeCompare(b.id));
const summary = summarise(results);
mkdirSync(reportDir, { recursive: true });
writeFileSync(join(reportDir, "behavioral-report.md"), renderReport(results, summary, Date.now() - started) + "\n", "utf8");
writeFileSync(join(reportDir, "behavioral-report.json"), JSON.stringify({ summary, results, generatedAt: new Date().toISOString() }, null, 2), "utf8");

console.log(`\n${renderReport(results, summary, Date.now() - started).split("## Per-case")[0]}`);
console.log(`Report: ${join(reportDir, "behavioral-report.md")}`);
