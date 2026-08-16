// Query matching and relevance ranking: exact > name substring > description-only.
import { ok } from "../lib/check.mjs";

export const suite = {
  name: "query-relevance",
  title: "Query filtering and ranking",
  fixtureOnly: true,
  async run(ctx, check) {
    await ctx.withServer({ roots: ctx.ALL_ROOTS }, async ({ call }) => {
      await check("Q1", "an exact name match ranks first", async () => {
        const r = await call("skills_list", { query: "supabase" });
        const names = r.structuredContent.skills.map((e) => e.name);
        return ok(names[0] === "supabase", "first result is supabase", `first=${names[0]}, order=${JSON.stringify(names)}`);
      });

      await check("Q2", "a name-substring match outranks a description-only match", async () => {
        const r = await call("skills_list", { query: "supabase" });
        const names = r.structuredContent.skills.map((e) => e.name);
        const authIdx = names.indexOf("supabase-auth");
        const pgIdx = names.indexOf("postgres-helper");
        return ok(
          authIdx !== -1 && pgIdx !== -1 && authIdx < pgIdx,
          "supabase-auth before postgres-helper",
          `auth=${authIdx}, postgres=${pgIdx}, order=${JSON.stringify(names)}`,
        );
      });

      await check("Q3", "matching is case-insensitive", async () => {
        const r = await call("skills_list", { query: "SUPABASE" });
        const names = r.structuredContent.skills.map((e) => e.name).sort();
        return ok(
          JSON.stringify(names) === JSON.stringify(["postgres-helper", "supabase", "supabase-auth"]),
          "same 3 matches as the lowercase query",
          JSON.stringify(names),
        );
      });

      await check("Q4", "every returned entry actually matches the query (filter soundness)", async () => {
        const q = "synthetic";
        const r = await call("skills_list", { query: q, limit: 30 });
        const bad = r.structuredContent.skills
          .filter((e) => !e.name.toLowerCase().includes(q) && !e.description.toLowerCase().includes(q))
          .map((e) => e.name);
        return ok(
          bad.length === 0 && r.structuredContent.returned === 30,
          "all 30 returned entries match the query",
          `non-matching: ${bad.join(", ") || "none"}, returned=${r.structuredContent.returned}`,
        );
      });

      await check("Q5", "a root filter isolates one root label", async () => {
        const r = await call("skills_list", { root: "custom-2" });
        const s = r.structuredContent;
        const keys = Object.keys(s.skills ?? {});
        return ok(
          keys.length === 1 && keys[0] === "custom-2" && s.total === 2,
          "only custom-2 in the response, total=2",
          `keys=${JSON.stringify(keys)}, total=${s.total}`,
        );
      });
    });
  },
};
