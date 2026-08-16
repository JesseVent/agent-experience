// Isolation: fixture roots fully replace the real inventory, invalid fixtures
// are excluded silently, disabled skills hide by default, and activation side
// effects are redirected via AGENT_EXPERIENCE_DIR.
import { mkdtempSync, rmSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ok } from "../lib/check.mjs";
import { allEntries } from "../lib/fixture-gen.mjs";

export const suite = {
  name: "isolation",
  title: "Catalogue isolation and side-effect containment",
  fixtureOnly: true,
  async run(ctx, check) {
    const { manifest } = ctx;

    await ctx.withServer({ roots: ctx.ALL_ROOTS }, async ({ call }) => {
      await check("I1", "fixture roots fully isolate the catalogue from the real inventory", async () => {
        const r = await call("skills_list", { includeDisabled: true });
        const listed = new Set(Object.values(r.structuredContent.skills).flat());
        const expected = new Set(allEntries(manifest).map((s) => s.name));
        const extra = [...listed].filter((n) => !expected.has(n));
        return ok(
          extra.length === 0 && listed.size === expected.size,
          `${expected.size} fixture names and nothing else`,
          `listed=${listed.size}, expected=${expected.size}, unexpected: ${extra.slice(0, 5).join(", ") || "none"}`,
        );
      });

      await check("I2", "invalid fixtures (no description, dir/name mismatch) are excluded silently", async () => {
        const r = await call("skills_list", { includeDisabled: true });
        const listed = new Set(Object.values(r.structuredContent.skills).flat());
        const leaked = manifest.excludedNames.filter((n) => listed.has(n));
        return ok(
          leaked.length === 0 && r.structuredContent.total > 0,
          `${manifest.excludedNames.join(", ")} absent while the server stays healthy`,
          `leaked: ${leaked.join(", ") || "none"}, total=${r.structuredContent.total}`,
        );
      });

      await check("I3", "disabled skills are hidden until includeDisabled", async () => {
        const off = await call("skills_list", {});
        const on = await call("skills_list", { includeDisabled: true });
        const offNames = new Set(Object.values(off.structuredContent.skills).flat());
        const onNames = new Set(Object.values(on.structuredContent.skills).flat());
        return ok(
          !offNames.has("zeta-disabled") &&
            onNames.has("zeta-disabled") &&
            on.structuredContent.total === off.structuredContent.total + 1,
          "zeta-disabled hidden by default, exactly +1 with includeDisabled",
          `off=${off.structuredContent.total}, on=${on.structuredContent.total}, zetaOff=${offNames.has("zeta-disabled")}, zetaOn=${onNames.has("zeta-disabled")}`,
        );
      });
    });

    const eventsDir = mkdtempSync(join(tmpdir(), "aex-eval-events-"));
    try {
      await ctx.withServer(
        { roots: [ctx.rootPaths.basic], env: { AGENT_EXPERIENCE: "1", AGENT_EXPERIENCE_DIR: eventsDir } },
        async ({ call }) => {
          await check("I4", "activation events are redirected by AGENT_EXPERIENCE_DIR", async () => {
            await call("activate_skill", { name: "eta-bundled" });
            const day = new Date().toISOString().slice(0, 10);
            const eventFile = join(eventsDir, "events", `${day}.jsonl`);
            const found = existsSync(eventFile);
            const body = found ? readFileSync(eventFile, "utf8") : "";
            return ok(
              found && body.includes('"type":"activated"') && body.includes("eta-bundled"),
              "an activated event for eta-bundled exists only in the temp events dir",
              found ? body.slice(0, 120) : `no event file at ${eventFile}`,
            );
          });
        },
      );
    } finally {
      rmSync(eventsDir, { recursive: true, force: true });
    }
  },
};
