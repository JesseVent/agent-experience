#!/usr/bin/env node
/**
 * UserPromptSubmit hook — surface an installed-but-never-used skill when the
 * prompt strongly matches one.
 *
 * This is the acting half of the audit. The audit establishes that ~97% of the
 * inventory never fires; a report alone does not change that, because the
 * moment discovery fails is prompt time, not review time.
 *
 * Deliberately conservative, because a hook on the prompt path that cries wolf
 * is worse than no hook:
 *   - reads a precomputed audit.json; never scans the filesystem
 *   - fires only on multi-term matches above a threshold
 *   - suggests at most MAX_SUGGESTIONS, phrased as availability, not instruction
 *   - stays silent on short prompts, repeats, and anything it is unsure about
 *   - exits 0 and prints nothing on any error — never blocks a prompt
 *
 * Disable with AGENT_EXPERIENCE_SUGGEST=0.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const MAX_SUGGESTIONS = 2;
/** Distinct matched terms a candidate needs before it is worth interrupting for. */
const MIN_TERM_HITS = 3;
/** Prompts shorter than this carry too little signal to match on. */
const MIN_PROMPT_CHARS = 25;
/** Do not re-suggest the same skill within this window. */
const COOLDOWN_MS = 6 * 60 * 60 * 1000;

function dataDir() {
  return process.env.AGENT_EXPERIENCE_DIR ?? join(homedir(), ".agents", "experience");
}

function readJson(path) {
  try {
    return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : undefined;
  } catch {
    return undefined;
  }
}

/** Terms already suggested recently, so the hook does not nag. */
function recentlySuggested() {
  const log = readJson(join(dataDir(), "suggested.json"));
  if (log === undefined || typeof log !== "object") return new Map();
  const now = Date.now();
  return new Map(Object.entries(log).filter(([, at]) => typeof at === "number" && now - at < COOLDOWN_MS));
}

function recordSuggested(names, previous) {
  try {
    const out = Object.fromEntries(previous);
    const now = Date.now();
    for (const name of names) out[name] = now;
    mkdirSync(dataDir(), { recursive: true });
    // Rewritten rather than appended: this is a small fixed-size cooldown map,
    // and expired entries are dropped by recentlySuggested() on the way in.
    writeFileSync(join(dataDir(), "suggested.json"), JSON.stringify(out), "utf8");
  } catch {
    /* cooldown is best-effort */
  }
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

function main(input) {
  if (process.env.AGENT_EXPERIENCE_SUGGEST === "0") return;

  const audit = readJson(join(dataDir(), "audit.json"));
  if (audit === undefined || !Array.isArray(audit.candidates) || audit.candidates.length === 0) return;

  let payload;
  try {
    payload = JSON.parse(input);
  } catch {
    return;
  }
  const prompt = typeof payload.prompt === "string" ? payload.prompt : "";
  if (prompt.length < MIN_PROMPT_CHARS) return;

  const promptTerms = new Set(
    prompt
      .toLowerCase()
      .replace(/['’]/g, "")
      .split(/[^a-z0-9-]+/)
      .filter((t) => t.length >= 3),
  );

  const cooldown = recentlySuggested();
  const hits = [];
  for (const candidate of audit.candidates) {
    if (typeof candidate?.name !== "string" || !Array.isArray(candidate.matchedTerms)) continue;
    if (cooldown.has(candidate.name)) continue;
    const matched = candidate.matchedTerms.filter((t) => promptTerms.has(t));
    if (matched.length < MIN_TERM_HITS) continue;
    hits.push({ name: candidate.name, matched, score: matched.length });
  }
  if (hits.length === 0) return;

  hits.sort((a, b) => b.score - a.score);
  const chosen = hits.slice(0, MAX_SUGGESTIONS);

  const lines = chosen.map((h) => `  - ${h.name} (matched: ${h.matched.slice(0, 5).join(", ")})`);
  process.stdout.write(
    [
      "Installed but never-used skills matching this request:",
      ...lines,
      "Consider whether one fits before proceeding. If none do, ignore this — it is a keyword match, not a recommendation.",
    ].join("\n") + "\n",
  );
  recordSuggested(chosen.map((h) => h.name), cooldown);
}

readStdin()
  .then((input) => {
    try {
      main(input);
    } catch {
      /* never block a prompt */
    }
  })
  .catch(() => {
    /* never block a prompt */
  });
