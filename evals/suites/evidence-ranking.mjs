// Evidence ranking: recorded outcomes order query results among lexical ties.
//
// The axiom family (alpha-short, beta-exact-200, gamma-long, delta-huge,
// epsilon-unicode) all match the query "axiom" through their descriptions
// only — five entries that tie exactly on lexical score. That tie set is what
// evidence is allowed to reorder, and nothing else; E5 pins the boundary.
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

import { ok } from "../lib/check.mjs";

const NEUTRALS = ["alpha-short", "beta-exact-200", "epsilon-unicode"];
const GOOD = "gamma-long";
const BAD = "delta-huge";

function outcomeEvent(name, outcome) {
  return JSON.stringify({
    eventId: randomUUID(),
    runId: "evidence-eval",
    ts: new Date().toISOString(),
    type: "outcome",
    skill: { name, root: "custom-1", contentHash: "e".repeat(40), source: null, tracked: false },
    context: {
      taskClass: "other",
      tags: [],
      transport: "stdio",
      toolsAvailable: [],
      env: { platform: "darwin", ci: false },
    },
    outcome,
    errorClass: "none",
    v: 1,
  });
}

/** Write a day's outcome events under <dir>/events/ — the shape the server reads. */
function seedEvents(dir, seeds) {
  mkdirSync(join(dir, "events"), { recursive: true });
  const lines = [];
  for (const { name, outcome, count } of seeds) {
    for (let i = 0; i < count; i += 1) lines.push(outcomeEvent(name, outcome));
  }
  writeFileSync(join(dir, "events", `${new Date().toISOString().slice(0, 10)}.jsonl`), `${lines.join("\n")}\n`, "utf8");
}

export const suite = {
  name: "evidence-ranking",
  title: "Outcome-ranked discovery",
  fixtureOnly: true,
  async run(ctx, check) {
    const emptyDir = mkdtempSync(join(tmpdir(), "evidence-empty-"));
    const seededDir = mkdtempSync(join(tmpdir(), "evidence-seeded-"));
    seedEvents(seededDir, [
      { name: GOOD, outcome: "success", count: 5 },
      { name: BAD, outcome: "failure", count: 5 },
      { name: "postgres-helper", outcome: "success", count: 10 },
      { name: "supabase", outcome: "failure", count: 10 },
    ]);

    try {
      // The legacy baseline: recording disabled, and recording enabled with
      // an empty log — both must produce byte-identical responses.
      let legacyText;
      let coldText;
      let coldOrder;
      await ctx.withServer({ roots: ctx.ALL_ROOTS }, async ({ call }) => {
        const r = await call("skills_list", { query: "axiom" });
        legacyText = r.content[0].text;
      });
      await ctx.withServer({ roots: ctx.ALL_ROOTS, env: { AGENT_EXPERIENCE_DIR: emptyDir } }, async ({ call }) => {
        const r = await call("skills_list", { query: "axiom" });
        coldText = r.content[0].text;
        coldOrder = r.structuredContent.skills.map((e) => e.name);
        await check("E3", "cold start (empty log) is byte-identical to disabled recording", async () =>
          ok(coldText === legacyText, "identical response text", coldText === legacyText ? "" : "responses differ"));
        await check("E4", "evidenceRanked is absent when no evidence contributed", async () =>
          ok(r.structuredContent.evidenceRanked === undefined, "no evidenceRanked field", JSON.stringify(r.structuredContent.evidenceRanked)));
      });

      await ctx.withServer({ roots: ctx.ALL_ROOTS, env: { AGENT_EXPERIENCE_DIR: seededDir } }, async ({ call }) => {
        await check("E1", "success evidence lifts a skill above its equal-lexical peers", async () => {
          const r = await call("skills_list", { query: "axiom" });
          const names = r.structuredContent.skills.map((e) => e.name);
          return ok(names[0] === GOOD, `${GOOD} ranks first among the ties`, `first=${names[0]}, order=${JSON.stringify(names)}`);
        });

        await check("E2", "failure evidence sinks a skill below every unproven peer", async () => {
          const r = await call("skills_list", { query: "axiom" });
          const names = r.structuredContent.skills.map((e) => e.name);
          const neutrals = names.filter((n) => NEUTRALS.includes(n));
          const neutralLegacy = coldOrder.filter((n) => NEUTRALS.includes(n));
          return ok(
            names[names.length - 1] === BAD && JSON.stringify(neutrals) === JSON.stringify(neutralLegacy),
            `${BAD} ranks last; unproven peers keep their legacy relative order`,
            `last=${names[names.length - 1]}, neutrals=${JSON.stringify(neutrals)}, legacy=${JSON.stringify(neutralLegacy)}`,
          );
        });

        await check("E4b", "evidenceRanked is true when evidence contributed to the ordering", async () => {
          const r = await call("skills_list", { query: "axiom" });
          return ok(r.structuredContent.evidenceRanked === true, "evidenceRanked: true", JSON.stringify(r.structuredContent.evidenceRanked));
        });

        await check("E5", "evidence cannot outrank lexical relevance", async () => {
          // postgres-helper carries 10 successes and supabase 10 failures, but
          // an exact name match is worth 100 and evidence can move a result by
          // less than one relevance band — supabase still ranks first.
          const r = await call("skills_list", { query: "supabase" });
          const names = r.structuredContent.skills.map((e) => e.name);
          return ok(names[0] === "supabase", "supabase still first", `first=${names[0]}, order=${JSON.stringify(names)}`);
        });

        await check("E6", "evidence adds no per-skill tokens to the response", async () => {
          const seeded = await call("skills_list", { query: "axiom" });
          const cold = JSON.parse(coldText);
          const seededKeys = Object.keys(seeded.structuredContent.skills[0]).sort();
          const coldKeys = Object.keys(cold.skills[0]).sort();
          return ok(
            JSON.stringify(seededKeys) === JSON.stringify(coldKeys),
            "per-entry shape unchanged (ordering only)",
            `seeded=${JSON.stringify(seededKeys)}, cold=${JSON.stringify(coldKeys)}`,
          );
        });
      });
    } finally {
      rmSync(emptyDir, { recursive: true, force: true });
      rmSync(seededDir, { recursive: true, force: true });
    }
  },
};
