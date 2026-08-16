// The resurfacing loop: at action time, surface an installed-but-never-used
// skill, then let the model check (skills_list), activate (activate_skill),
// and load it into context. H1–H7 pin the hook's contract against the real
// suggest.mjs with a controlled audit + cooldown state; H8 proves the closed
// loop end-to-end against the fixture server.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ok } from "../lib/check.mjs";
import { runSuggestHook, parseSuggestions, followReferences, isFullyUsed, eligibleForResurfacing } from "../lib/inventory.mjs";

const CANDIDATES = [
  { name: "alpha-short", matchedTerms: ["alpha", "orion", "vector", "tundra"] },
  { name: "beta-exact-200", matchedTerms: ["orion", "vector", "tundra"] },
  { name: "gamma-long", matchedTerms: ["orion", "vector", "tundra"] },
];

function hookDir() {
  const dir = mkdtempSync(join(tmpdir(), "aex-eval-hook-"));
  writeFileSync(
    join(dir, "audit.json"),
    JSON.stringify({ generatedAt: new Date().toISOString(), candidates: CANDIDATES }),
    "utf8",
  );
  return dir;
}

const run = (ctx, prompt, env = {}) =>
  runSuggestHook({ hookPath: ctx.hookPath, prompt, env: { AGENT_EXPERIENCE_DIR: ctx.hookState, ...env } });

export const suite = {
  name: "resurfacing",
  title: "Action-time resurfacing: check → activate → load",
  fixtureOnly: true,
  async run(ctx, check) {
    ctx.hookPath = join(ctx.repoRoot, "plugins", "agent-experience", "hooks", "suggest.mjs");

    await check("H1", "the hook surfaces a never-used skill on a 3+ term match", async () => {
      ctx.hookState = hookDir();
      try {
        const { stdout, code } = await run(ctx, "please help me alpha orion vector tundra configuration");
        const names = parseSuggestions(stdout);
        return ok(
          code === 0 && names.includes("alpha-short"),
          "exit 0, alpha-short suggested",
          `code=${code}, suggested=${JSON.stringify(names)}`,
        );
      } finally {
        rmSync(ctx.hookState, { recursive: true, force: true });
      }
    });

    await check("H2", "short prompts (<25 chars) stay silent even on full term matches", async () => {
      ctx.hookState = hookDir();
      try {
        const { stdout, code } = await run(ctx, "alpha orion vector");
        return ok(code === 0 && stdout === "", "exit 0, no output", `code=${code}, stdout=${JSON.stringify(stdout)}`);
      } finally {
        rmSync(ctx.hookState, { recursive: true, force: true });
      }
    });

    await check("H3", "fewer than 3 distinct term matches stay silent", async () => {
      ctx.hookState = hookDir();
      try {
        const { stdout, code } = await run(ctx, "please help me with alpha orion for this task today");
        return ok(code === 0 && stdout === "", "exit 0, no output", `code=${code}, stdout=${JSON.stringify(stdout)}`);
      } finally {
        rmSync(ctx.hookState, { recursive: true, force: true });
      }
    });

    await check("H4", "at most 2 skills are suggested, highest match count first", async () => {
      ctx.hookState = hookDir();
      try {
        const { stdout } = await run(ctx, "please help me alpha orion vector tundra configuration");
        const names = parseSuggestions(stdout);
        return ok(
          names.length === 2 && names[0] === "alpha-short",
          "exactly 2 suggestions, alpha-short (4 terms) ranked first",
          `suggested=${JSON.stringify(names)}`,
        );
      } finally {
        rmSync(ctx.hookState, { recursive: true, force: true });
      }
    });

    await check("H5", "cooldown is per-skill: repeats surface the NEXT candidate, then go silent once the pool is exhausted", async () => {
      ctx.hookState = hookDir();
      try {
        const prompt = "please help me alpha orion vector tundra configuration";
        const r1 = parseSuggestions((await run(ctx, prompt)).stdout);
        const r2 = parseSuggestions((await run(ctx, prompt)).stdout);
        const r3 = await run(ctx, prompt);
        return ok(
          r1.length === 2 &&
            r2.length === 1 &&
            !r2.some((n) => r1.includes(n)) &&
            r3.stdout === "",
          "run 1 suggests 2 → run 2 suggests the un-cooled 3rd candidate → run 3 silent",
          `run1=${JSON.stringify(r1)}, run2=${JSON.stringify(r2)}, run3 stdout=${JSON.stringify(r3.stdout)}`,
        );
      } finally {
        rmSync(ctx.hookState, { recursive: true, force: true });
      }
    });

    await check("H6", "AGENT_EXPERIENCE_SUGGEST=0 disables the hook entirely", async () => {
      ctx.hookState = hookDir();
      try {
        const { stdout, code } = await run(ctx, "please help me alpha orion vector tundra configuration", {
          AGENT_EXPERIENCE_SUGGEST: "0",
        });
        return ok(code === 0 && stdout === "", "exit 0, no output", `code=${code}, stdout=${JSON.stringify(stdout)}`);
      } finally {
        rmSync(ctx.hookState, { recursive: true, force: true });
      }
    });

    await check("H7", "missing audit data or malformed stdin never blocks the prompt", async () => {
      ctx.hookState = mkdtempSync(join(tmpdir(), "aex-eval-hook-empty-")); // no audit.json
      let noAudit;
      let malformed;
      try {
        noAudit = await run(ctx, "please help me alpha orion vector tundra configuration");
        const { spawn } = await import("node:child_process");
        malformed = await new Promise((resolve) => {
          const child = (0, spawn)("node", [ctx.hookPath], { env: { ...process.env, AGENT_EXPERIENCE_DIR: ctx.hookState } });
          let out = "";
          child.stdout.on("data", (d) => (out += d));
          child.on("close", (code) => resolve({ stdout: out, code }));
          child.stdin.write("this is not json");
          child.stdin.end();
        });
        return ok(
          noAudit.code === 0 && noAudit.stdout === "" && malformed.code === 0 && malformed.stdout === "",
          "exit 0 and silent for both",
          `noAudit: code=${noAudit.code} stdout=${JSON.stringify(noAudit.stdout)}; malformed: code=${malformed.code} stdout=${JSON.stringify(malformed.stdout)}`,
        );
      } finally {
        rmSync(ctx.hookState, { recursive: true, force: true });
      }
    });

    await check("H10", "usage depth: activation with unread references stays resurface-eligible; reference-only activity never counts as use", () => {
      const partial = { lastBodyActivated: true, bundleFiles: ["a.md", "b.md"], followedPaths: ["a.md"] };
      const complete = { lastBodyActivated: true, bundleFiles: ["a.md", "b.md"], followedPaths: ["a.md", "b.md"] };
      const bodyOnly = { lastBodyActivated: true, bundleFiles: [], followedPaths: [] };
      const refsOnly = { lastBodyActivated: false, bundleFiles: ["a.md"], followedPaths: ["a.md"] };
      return ok(
        !isFullyUsed(partial) &&
          eligibleForResurfacing(partial) &&
          isFullyUsed(complete) &&
          !eligibleForResurfacing(complete) &&
          isFullyUsed(bodyOnly) &&
          !eligibleForResurfacing(bodyOnly) &&
          !isFullyUsed(refsOnly),
        "partial → eligible; complete / body-only → retired; references without activation → never used",
        `partial=${isFullyUsed(partial)}, complete=${isFullyUsed(complete)}, bodyOnly=${isFullyUsed(bodyOnly)}, refsOnly=${isFullyUsed(refsOnly)}`,
      );
    });

    // The closed loop on the fixture catalogue: suggestion → skills_list check
    // → activate_skill → body in context, all recorded by the ledger.
    await ctx.withServer({ roots: ctx.ALL_ROOTS }, async ({ call, read, ledger }) => {
      await check("H8", "closed loop: suggest → query → activate → body loaded into context", async () => {
        ctx.hookState = hookDir();
        let suggested;
        try {
          const { stdout } = await run(ctx, "please help me alpha orion vector tundra configuration");
          suggested = parseSuggestions(stdout);
        } finally {
          rmSync(ctx.hookState, { recursive: true, force: true });
        }
        const target = suggested[0];
        const queryRes = await call("skills_list", { query: "alpha" });
        const rank = queryRes.structuredContent.skills.findIndex((e) => e.name === target);
        const act = await call("activate_skill", { name: target });
        const text = act.content?.[0]?.text ?? "";
        const loaded = ledger.entries.filter((e) => e.kind === "activation" && e.label === target);
        return ok(
          target === "alpha-short" &&
            rank !== -1 &&
            text.includes(`UNIQUE-BODY-MARKER-${target}`) &&
            loaded.length === 1,
          "suggested → found by query → activated → body marker in context, ledger records it",
          `target=${target}, queryRank=${rank}, bodyMarker=${text.includes(`UNIQUE-BODY-MARKER-${target}`)}, ledgerActivations=${loaded.length}`,
        );
      });

      await check("H9", "references chain: one reference pulls in the next, every hop counted as loaded context", async () => {
        const act = await call("activate_skill", { name: "eta-bundled" });
        const body = (act.content?.[0]?.text ?? "").split("\n---\n").slice(1).join("\n---\n");
        const before = ledger.entries.length;
        const followed = await followReferences({ name: "eta-bundled", body, read });
        const refEntries = ledger.entries.slice(before).filter((e) => e.kind === "reference");
        const paths = followed.refs.map((r) => r.path);
        return ok(
          paths.includes("references/guide.md") &&
            paths.includes("references/advanced.md") && // only reachable THROUGH guide.md — the chained hop
            paths.includes("scripts/run.py") &&
            followed.tokens > 0 &&
            refEntries.length === followed.refs.length,
          "body → guide.md → advanced.md (+ scripts/run.py): every hop read via skill:// and counted in the ledger",
          `chain=${JSON.stringify(paths)}, tokens=${followed.tokens}, ledgerRefEntries=${refEntries.length}`,
        );
      });
    });
  },
};
