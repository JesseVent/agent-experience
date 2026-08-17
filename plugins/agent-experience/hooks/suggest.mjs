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
 *   - orders equally-matched candidates by local outcome evidence when the
 *     experience log has any (same estimate as the server's ranking)
 *   - exits 0 and prints nothing on any error — never blocks a prompt
 *
 * Disable with AGENT_EXPERIENCE_SUGGEST=0.
 */
import { readFileSync, readdirSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const MAX_SUGGESTIONS = 2;
/** Distinct matched terms a candidate needs before it is worth interrupting for. */
const MIN_TERM_HITS = 3;
/** Prompts shorter than this carry too little signal to match on. */
const MIN_PROMPT_CHARS = 25;
/** Do not re-suggest the same skill within this window. */
const COOLDOWN_MS = 6 * 60 * 60 * 1000;
/** Daily event files read for evidence ordering — the recent window is plenty. */
const EVIDENCE_FILES = 14;
/** Hard ceiling on lines parsed, so a huge history cannot stall the prompt path. */
const EVIDENCE_MAX_LINES = 20_000;
/** Days over which an outcome's weight halves — mirrors the server's ranking. */
const EVIDENCE_HALF_LIFE_DAYS = 14;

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

/**
 * Skill name → evidence adjustment in [-1, 1], from the same daily event files
 * the server ranks with: Laplace-smoothed, recency-weighted pass estimate
 * scaled by evidence volume. 0 when nothing has been reported for a name.
 *
 * Best-effort by construction — any failure yields an empty map and the hook
 * falls back to pure match-count ordering.
 */
function evidenceMap() {
  const out = new Map();
  if (process.env.AGENT_EXPERIENCE === "0") return out;
  let files;
  try {
    files = readdirSync(join(dataDir(), "events"))
      .filter((n) => n.endsWith(".jsonl"))
      .sort()
      .slice(-EVIDENCE_FILES);
  } catch {
    return out;
  }
  const weighted = new Map();
  let scanned = 0;
  const now = Date.now();
  for (const file of files) {
    let lines;
    try {
      lines = readFileSync(join(dataDir(), "events", file), "utf8").split("\n");
    } catch {
      continue;
    }
    for (const line of lines) {
      if (line.length === 0) continue;
      if (++scanned > EVIDENCE_MAX_LINES) break;
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      if (event?.type !== "outcome" || typeof event?.skill?.name !== "string") continue;
      const ts = Date.parse(event.ts);
      if (Number.isNaN(ts)) continue;
      const ageDays = Math.max(0, (now - ts) / 86_400_000);
      const weight = Math.pow(0.5, ageDays / EVIDENCE_HALF_LIFE_DAYS);
      const success = event.outcome === "success" ? 1 : event.outcome === "partial" ? 0.5 : 0;
      const bucket = weighted.get(event.skill.name) ?? { successes: 0, outcomes: 0 };
      bucket.successes += weight * success;
      bucket.outcomes += weight;
      weighted.set(event.skill.name, bucket);
    }
  }
  for (const [name, { successes, outcomes }] of weighted) {
    if (outcomes <= 0) continue;
    const pass = (successes + 1) / (outcomes + 2);
    const confidence = outcomes / (outcomes + 5);
    out.set(name, (2 * pass - 1) * confidence);
  }
  return out;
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
  const evidence = evidenceMap();
  const hits = [];
  for (const candidate of audit.candidates) {
    if (typeof candidate?.name !== "string" || !Array.isArray(candidate.matchedTerms)) continue;
    if (cooldown.has(candidate.name)) continue;
    const matched = candidate.matchedTerms.filter((t) => promptTerms.has(t));
    if (matched.length < MIN_TERM_HITS) continue;
    hits.push({ name: candidate.name, matched, score: matched.length, evidence: evidence.get(candidate.name) ?? 0 });
  }
  if (hits.length === 0) return;

  // Match strength first; among equally-matched candidates, local outcome
  // evidence decides. A candidate with a failure-heavy record ranks below one
  // with no record at all.
  hits.sort((a, b) => b.score - a.score || b.evidence - a.evidence);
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
