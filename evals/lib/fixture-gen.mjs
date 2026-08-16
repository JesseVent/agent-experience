// Deterministic fixture catalogue for the eval suites. Seeded PRNG, stable
// names/descriptions, so scores are reproducible run-to-run and comparable
// across commits. Suites derive their expected values from the manifest
// rather than hardcoding counts.
//
// Fixture gotchas encoded deliberately (they mirror index rules in
// mcp-server.cjs buildIndex/parseSkillMd):
//   - directory name must equal the SKILL.md frontmatter `name`
//   - frontmatter without a `description` fails to parse and is skipped silently
//   - `disable-model-invocation: true` marks the skill disabled (hidden by default)
import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";

export const FIXTURE_VERSION = 2;
export const SCALE_COUNT = 600;
export const SEED = 20260816;

/** 1x1 transparent PNG — a real binary file for the blob/resource checks. */
const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Filler text of an exact character length. Tokens are `k###` so they can
 * never collide with fixture skill names or the reserved probe words
 * ("axiom", "synthetic", "supabase"), which lets suites use filler
 * substrings as leak probes. Never ends on whitespace: the server trims
 * descriptions (normaliseDescription), so a trailing space would make the
 * on-disk expectation and the indexed value differ by one char.
 */
function filler(rng, len, prefix = "") {
  const words = [];
  let total = 0;
  while (total < len + 24) {
    const w = `k${String(Math.floor(rng() * 1000)).padStart(3, "0")}`;
    words.push(w);
    total += w.length + 1;
  }
  const s = `${prefix} ${words.join(" ")}`.slice(0, len);
  return s.endsWith(" ") ? `${s.slice(0, -1)}z` : s;
}

function writeSkill(rootDir, name, { description, extra = [], files = {}, bodyTail = null, rng }) {
  const dir = join(rootDir, name);
  mkdirSync(dir, { recursive: true });
  const frontmatter = [
    "---",
    `name: ${name}`,
    `description: ${JSON.stringify(description)}`,
    ...extra,
    "---",
    "",
    `# ${name}`,
    "",
    `Body for ${name}. UNIQUE-BODY-MARKER-${name}`,
    "",
    bodyTail ?? filler(rng, 200),
    "",
  ].join("\n");
  writeFileSync(join(dir, "SKILL.md"), frontmatter, "utf8");
  for (const [rel, content] of Object.entries(files)) {
    const target = join(dir, rel);
    mkdirSync(join(target, ".."), { recursive: true });
    writeFileSync(target, content);
  }
}

function buildBasic(rootDir, rng) {
  const skills = [];

  // The "axiom" family: one shared description token so a single query hits
  // descriptions of every length class the truncation logic must handle.
  const axiom = [
    ["alpha-short", 40],
    ["beta-exact-200", 200],
    ["gamma-long", 600],
    ["delta-huge", 1200],
  ];
  for (const [name, len] of axiom) {
    writeSkill(rootDir, name, { description: filler(rng, len, "axiom"), rng });
    skills.push({ name, description: null, lengthClass: name });
  }

  // Unicode description (>200 chars) so truncation runs across wide text.
  const unicodeDesc = `处理数据 pipeline 🚀 ${filler(rng, 220, "axiom")}`;
  writeSkill(rootDir, "epsilon-unicode", { description: unicodeDesc, rng });
  skills.push({ name: "epsilon-unicode", description: unicodeDesc });

  writeSkill(rootDir, "zeta-disabled", {
    description: filler(rng, 120, "quiet"),
    extra: ["disable-model-invocation: true"],
    rng,
  });
  skills.push({ name: "zeta-disabled", description: null, disabled: true });

  writeSkill(rootDir, "eta-bundled", {
    description: filler(rng, 90, "bundled"),
    bodyTail: "Read `skill://eta-bundled/references/guide.md` for the full guide and run `scripts/run.py` when needed.",
    files: {
      // guide.md points at advanced.md, so following references must chain a second hop.
      "references/guide.md": "# Guide\n\nBundled reference for eta-bundled. See `references/advanced.md` for edge cases.\n",
      "references/advanced.md": "# Advanced\n\nEdge cases for eta-bundled. Nothing further.\n",
      "scripts/run.py": "print('eta-bundled helper')\n",
      "assets/logo.png": Buffer.from(TINY_PNG_BASE64, "base64"),
    },
    rng,
  });
  skills.push({
    name: "eta-bundled",
    description: null,
    bundleFiles: ["assets/logo.png", "references/advanced.md", "references/guide.md", "scripts/run.py"],
  });

  // Ranking trio for query "supabase": exact name > name substring > description-only.
  const ranking = [
    ["supabase", "Connect to Supabase projects and manage postgres databases."],
    ["supabase-auth", "Add Supabase authentication flows to a web app."],
    ["postgres-helper", "Compare schemas between a Supabase project and a local postgres instance."],
  ];
  for (const [name, description] of ranking) {
    writeSkill(rootDir, name, { description, rng });
    skills.push({ name, description });
  }

  // Invalid fixtures that must be excluded from every tier, silently.
  mkdirSync(join(rootDir, "broken-frontmatter"), { recursive: true });
  writeFileSync(
    join(rootDir, "broken-frontmatter", "SKILL.md"),
    "---\nname: broken-frontmatter\n---\n\nNo description: parse must fail.\n",
    "utf8",
  );
  mkdirSync(join(rootDir, "mismatch-dir"), { recursive: true });
  writeFileSync(
    join(rootDir, "mismatch-dir", "SKILL.md"),
    `---\nname: totally-different-name\ndescription: ${JSON.stringify("Valid frontmatter, but the name does not match the directory.")}\n---\n\nBody.\n`,
    "utf8",
  );

  return skills;
}

function buildSecond(rootDir, rng) {
  const skills = [];
  // Same name as basic/alpha-short with different content: ambiguity probe.
  const dupDesc = "SECOND-ROOT duplicate entry used to prove ambiguity handling.";
  writeSkill(rootDir, "alpha-short", { description: dupDesc, bodyTail: "SECOND-ROOT-BODY-MARKER alpha-short lives in custom-2.", rng });
  skills.push({ name: "alpha-short", description: dupDesc, duplicateOf: "basic/alpha-short" });

  writeSkill(rootDir, "second-only", { description: filler(rng, 80, "uniquely"), rng });
  skills.push({ name: "second-only", description: null });
  return skills;
}

function buildScale(rootDir, rng) {
  const skills = [];
  for (let i = 1; i <= SCALE_COUNT; i++) {
    const name = `scale-${String(i).padStart(4, "0")}`;
    const description = filler(rng, 150 + Math.floor(rng() * 251), "synthetic");
    writeSkill(rootDir, name, { description, rng });
    skills.push({ name, description });
  }
  return skills;
}

/**
 * Reads back every fixture SKILL.md and records the description the server
 * should serve — expectations come from disk truth, normalized exactly like
 * the server does it (trim + spec-limit truncation), not from intent.
 */
function readBack(rootDir, skills) {
  return skills.map((s) => {
    const text = readFileSync(join(rootDir, s.name, "SKILL.md"), "utf8");
    const m = text.match(/^---\n([\s\S]*?)\n---\n/);
    const fm = m[1];
    const raw = fm.match(/^description: "(.*)"$/m)[1];
    return {
      name: s.name,
      description: normaliseDescription(raw),
      rawDescriptionChars: raw.length,
      disabled: /^disable-model-invocation: true$/m.test(fm),
      bundleFiles: s.bundleFiles ?? [],
    };
  });
}

/** Mirrors the server's normaliseDescription + the 1024-char spec-limit truncation in parse.ts. */
export function normaliseDescription(raw) {
  const trimmed = raw.trim();
  return trimmed.length > 1024 ? `${trimmed.slice(0, 1023).trimEnd()}\u2026` : trimmed;
}

export function generateFixtures(baseDir, { force = false } = {}) {
  const manifestPath = join(baseDir, "manifest.json");
  if (!force && existsSync(manifestPath)) {
    const existing = JSON.parse(readFileSync(manifestPath, "utf8"));
    if (existing.version === FIXTURE_VERSION) return existing;
  }
  rmSync(baseDir, { recursive: true, force: true });

  const rng = mulberry32(SEED);
  const rootDefs = { basic: buildBasic, second: buildSecond, scale: buildScale };
  const manifest = {
    version: FIXTURE_VERSION,
    seed: SEED,
    generatedAt: new Date().toISOString(),
    roots: {},
    skills: {},
    excludedNames: ["broken-frontmatter", "mismatch-dir"],
    constants: {
      sharedToken: "synthetic", // appears in every scale description
      probeSkill: "scale-0042", // journey target
      axiomToken: "axiom", // shared token across the description-length family
      unicodeSkill: "epsilon-unicode",
      leakProbeSkill: "gamma-long",
    },
  };
  for (const [key, build] of Object.entries(rootDefs)) {
    const dir = join(baseDir, key);
    mkdirSync(dir, { recursive: true });
    manifest.roots[key] = { dir };
    manifest.skills[key] = readBack(dir, build(dir, rng));
  }
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), "utf8");
  return manifest;
}

// ---- Manifest-derived expectations (mirror server filter semantics) ----

export const allEntries = (m) => [...m.skills.basic, ...m.skills.second, ...m.skills.scale];
export const visibleEntries = (m) => allEntries(m).filter((s) => !s.disabled);
export const entriesIn = (m, rootKey) => m.skills[rootKey].filter((s) => !s.disabled);

/** What skills_list({query}) should return: name-or-description substring, case-insensitive, non-disabled. */
export function queryEntries(m, q) {
  const needle = q.toLowerCase();
  return visibleEntries(m).filter(
    (s) => s.name.toLowerCase().includes(needle) || s.description.toLowerCase().includes(needle),
  );
}

/** Recompute the server's summarise() truncation so checks assert the exact contract. */
export function expectedSummary(description, chars = 200) {
  return description.length > chars ? `${description.slice(0, chars).trimEnd()}\u2026` : description;
}
