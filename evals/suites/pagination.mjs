// Pagination and truncation semantics across both tiers.
import { ok } from "../lib/check.mjs";
import { queryEntries, entriesIn } from "../lib/fixture-gen.mjs";

export const suite = {
  name: "pagination",
  title: "Limits, truncation flags, and hints",
  fixtureOnly: true,
  async run(ctx, check) {
    const { manifest } = ctx;
    const scaleTotal = queryEntries(manifest, manifest.constants.sharedToken).length;

    await ctx.withServer({ roots: ctx.ALL_ROOTS }, async ({ call }) => {
      await check("P1", "the summary tier applies an explicit limit and reports truncation with a hint", async () => {
        const r = await call("skills_list", { query: manifest.constants.sharedToken, limit: 2 });
        const s = r.structuredContent;
        return ok(
          s.returned === 2 &&
            s.total === scaleTotal &&
            s.truncated === true &&
            new RegExp(`^Showing 1-2 of ${scaleTotal}\\.`).test(s.hint ?? ""),
          `returned=2, total=${scaleTotal}, truncated=true, hint "Showing 1-2 of ${scaleTotal}."`,
          `returned=${s.returned}, total=${s.total}, truncated=${s.truncated}, hint=${JSON.stringify(s.hint)}`,
        );
      });

      await check("P2", "the names tier honors an explicit limit too", async () => {
        const r = await call("skills_list", { detail: "names", limit: 2 });
        const s = r.structuredContent;
        const listed = Object.values(s.skills ?? {}).flat().length;
        return ok(
          s.returned === 2 && listed === 2 && s.truncated === true,
          "returned=2, exactly 2 names across groups, truncated=true",
          `returned=${s.returned}, listed=${listed}, truncated=${s.truncated}`,
        );
      });

      await check("P3", "a limit above the schema max (2001) is rejected", async () => {
        let rejected = false;
        let how = "accepted";
        try {
          const r = await call("skills_list", { limit: 2001 });
          rejected = !!r.isError;
          if (r.isError) how = "isError result";
        } catch (e) {
          rejected = true;
          how = e?.constructor?.name ?? "thrown";
        }
        return ok(rejected, "call rejected (protocol error or isError result)", how);
      });

      await check("P4", "the summary tier defaults to a 50-item page when a query matches more", async () => {
        const r = await call("skills_list", { query: manifest.constants.sharedToken });
        const s = r.structuredContent;
        return ok(
          s.detail === "summary" && s.returned === 50 && s.truncated === true,
          "returned=50, truncated=true, detail=summary",
          `detail=${s.detail}, returned=${s.returned}, truncated=${s.truncated}`,
        );
      });

      await check("P5", "no truncation hint when everything fits", async () => {
        const r = await call("skills_list", { query: "supabase" });
        const s = r.structuredContent;
        return ok(
          s.truncated === false && s.hint === undefined,
          "truncated=false, no hint",
          `truncated=${s.truncated}, hint=${JSON.stringify(s.hint)}`,
        );
      });

      await check("P6", "a root filter counts only that root", async () => {
        const r = await call("skills_list", { root: "custom-2" });
        const expected = entriesIn(manifest, "second").length;
        return ok(
          r.structuredContent.total === expected,
          `total=${expected} for custom-2`,
          `total=${r.structuredContent.total}`,
        );
      });
    });
  },
};
