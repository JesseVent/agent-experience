// Shared inventory helpers for the management scripts (resurface, prune).
// Root-label mapping mirrors defaultRoots() in the server; the audit loader
// tolerates the shape drifting between versions.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { spawn } from "node:child_process";

/** Map the server's root labels back to their directories (for stat-ing/deleting skill dirs). */
export function rootLabelDirs() {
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

/** The real audit, if one has been generated. `used` = ever-invoked skills, `candidates` = unactivated near-misses. */
export function loadAudit(dir = join(homedir(), ".agents", "experience")) {
  const path = join(dir, "audit.json");
  if (!existsSync(path)) return null;
  try {
    const a = JSON.parse(readFileSync(path, "utf8"));
    const used = a.used ?? a.invoked ?? [];
    const invoked = new Set(used.map((x) => (typeof x === "string" ? x : x?.name)).filter((n) => typeof n === "string"));
    return {
      generatedAt: a.generatedAt ?? null,
      invoked,
      discretionary: used.filter((x) => x && typeof x === "object" && x.mandated !== true).length,
      dormant: Array.isArray(a.dormant) ? a.dormant : [],
      candidates: Array.isArray(a.candidates) ? a.candidates : [],
    };
  } catch {
    return null;
  }
}

/**
 * Run the real UserPromptSubmit hook against a controlled AGENT_EXPERIENCE_DIR.
 * The hook reads {prompt} from stdin and prints suggestions to stdout; it must
 * always exit 0 and print nothing on any problem.
 */
export function runSuggestHook({ hookPath, prompt, env = {} }) {
  return new Promise((resolve) => {
    const childEnv = { ...process.env };
    delete childEnv.AGENT_EXPERIENCE_SUGGEST;
    delete childEnv.AGENT_EXPERIENCE_DIR;
    Object.assign(childEnv, env);
    const child = spawn("node", [hookPath], { env: childEnv });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", () => {});
    child.on("error", () => resolve({ stdout: "", code: -1 }));
    child.on("close", (code) => resolve({ stdout: out, code }));
    child.stdin.write(JSON.stringify({ prompt }));
    child.stdin.end();
  });
}

/** Parse "- name (matched: a, b)" suggestion lines from hook output. */
export function parseSuggestions(stdout) {
  const names = [];
  for (const m of stdout.matchAll(/^  - (\S+) \(matched: /gm)) names.push(m[1]);
  return names;
}

/**
 * Reference paths a skill's instructions point at: skill:// URIs for this
 * skill, plus in-skill relative paths like references/x.md or scripts/x.py.
 * The activation preamble's bundle listing is metadata; the body is what the
 * model actually follows, so callers pass the body (after the `---` separator).
 */
export function referencedPaths(body, name) {
  const paths = new Set();
  for (const m of body.matchAll(/skill:\/\/([a-z0-9-]+)\/([^\s`)\]}"',<>]+)/g)) {
    if (m[1] === name) paths.add(m[2]);
  }
  for (const m of body.matchAll(/(?<![\w/])((?:references|scripts|assets|examples)\/[A-Za-z0-9._/-]+)/g)) {
    paths.add(m[1]);
  }
  paths.delete("SKILL.md");
  return [...paths];
}

/**
 * A skill is fully used only when its body was activated AND every bundled
 * reference has been followed at least once. Activation alone is partial
 * use — the references (most of the weight) may never have loaded — so it
 * must not retire a skill from the resurfacing pool. Reference-only activity
 * never counts as use either: the audit's transcript scan only counts
 * Skill/activate_skill calls, never skill:// reads.
 */
export function isFullyUsed(entry) {
  if (!entry?.lastBodyActivated) return false;
  const bundle = entry.bundleFiles ?? [];
  if (bundle.length === 0) return true;
  const followed = new Set(entry.followedPaths ?? []);
  return bundle.every((f) => followed.has(f));
}

/** Partially-used skills (activated, references remaining) stay eligible for resurfacing. */
export function eligibleForResurfacing(entry) {
  return entry?.lastBodyActivated === true && !isFullyUsed(entry);
}

/** Hard cap on chained reference loads — a runaway chain must not eat the harness. */
const MAX_FOLLOWED_REFS = 50;

/**
 * Read the references a skill's instructions point at — transitively. A
 * reference can point at another (guide → advanced topic → script), and each
 * hop enters context, so each hop is read and counted. Only text content is
 * parsed for further pointers (binaries can't reference); cycles are cut by
 * the visited set and runaway chains by the cap.
 */
export async function followReferences({ name, body, read }) {
  const refs = [];
  const visited = new Set();
  let queue = referencedPaths(body, name);
  let chars = 0;
  while (queue.length > 0 && refs.length < MAX_FOLLOWED_REFS) {
    const next = [];
    for (const path of queue) {
      if (visited.has(path) || refs.length >= MAX_FOLLOWED_REFS) continue;
      visited.add(path);
      try {
        const r = await read(`skill://${name}/${path}`);
        const c = r.contents?.[0];
        const text = typeof c?.text === "string" ? c.text : null;
        const n = c?.text?.length ?? c?.blob?.length ?? 0;
        if (n > 0) {
          refs.push({ path, chars: n });
          chars += n;
          if (text !== null) next.push(...referencedPaths(text, name));
        }
      } catch {
        /* mentioned but not a real file */
      }
    }
    queue = next;
  }
  return { refs, chars, tokens: Math.round(chars / 4), truncated: refs.length >= MAX_FOLLOWED_REFS };
}
