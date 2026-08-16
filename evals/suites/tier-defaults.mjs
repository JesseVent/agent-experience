// Tier selection defaults, response shapes, and the truncation contract.
import { ok, sameSet } from "../lib/check.mjs";
import { visibleEntries, queryEntries, expectedSummary } from "../lib/fixture-gen.mjs";

export const suite = {
  name: "tier-defaults",
  title: "Tier selection, shapes, and truncation",
  fixtureOnly: true,
  async run(ctx, check) {
    const { manifest } = ctx;
    const visible = visibleEntries(manifest);
    const basic = manifest.skills.basic;

    await ctx.withServer({ roots: ctx.ALL_ROOTS }, async ({ call, listTools, ledger }) => {
      const namesRes = await call("skills_list", {});
      const sc = namesRes.structuredContent;

      await check("T1", "no-argument skills_list defaults to the names tier, grouped by root", () => {
        const groups = sc.skills ?? {};
        const shaped =
          Object.keys(groups).length > 0 &&
          Object.values(groups).every((v) => Array.isArray(v) && v.every((x) => typeof x === "string"));
        return ok(
          sc.detail === "names" && shaped,
          'detail="names", skills={rootLabel: string[]}',
          `detail=${sc.detail}, keys=${JSON.stringify(Object.keys(groups))}`,
        );
      });

      await check("T2", "the names tier leaks no description text", () => {
        const probe = basic.find((s) => s.name === "gamma-long").description.slice(0, 24);
        const raw = JSON.stringify(sc);
        return ok(
          !raw.includes(probe),
          `no filler substring "${probe}…" anywhere in the response`,
          raw.includes(probe) ? "description filler found in the names response" : "clean",
        );
      });

      await check("T3", "the names tier is uncapped: every visible fixture skill, truncated=false", () => {
        const listed = Object.values(sc.skills ?? {}).flat();
        const expectedUnique = new Set(visible.map((s) => s.name));
        return ok(
          sc.total === visible.length &&
            sc.returned === sc.total &&
            sc.truncated === false &&
            listed.length === visible.length &&
            sameSet(new Set(listed), expectedUnique),
          `total=${visible.length}, returned=total, truncated=false, ${expectedUnique.size} unique names`,
          `total=${sc.total}, returned=${sc.returned}, truncated=${sc.truncated}, listed=${listed.length}, unique=${new Set(listed).size}`,
        );
      });

      await check("T4", "a query without detail defaults to the summary tier with record-shaped entries", async () => {
        const r = await call("skills_list", { query: "supabase" });
        const s = r.structuredContent;
        const entries = s.skills ?? [];
        const shaped =
          Array.isArray(entries) &&
          entries.length > 0 &&
          entries.every(
            (e) =>
              typeof e.name === "string" &&
              typeof e.description === "string" &&
              typeof e.root === "string" &&
              typeof e.hasBundle === "boolean" &&
              typeof e.bundleFileCount === "number" &&
              typeof e.sizeBytes === "number" &&
              typeof e.disabled === "boolean",
          );
        return ok(
          s.detail === "summary" && shaped,
          'detail="summary", entries with name/description/root/bundle fields',
          `detail=${s.detail}, shaped=${shaped}, count=${entries.length}`,
        );
      });

      await check("T5", "summary descriptions follow the exact 200-char truncation contract", async () => {
        const r = await call("skills_list", { query: manifest.constants.axiomToken, limit: 50 });
        const got = new Map(r.structuredContent.skills.map((e) => [e.name, e.description]));
        const expected = new Map(queryEntries(manifest, "axiom").map((s) => [s.name, expectedSummary(s.description)]));
        let mismatch = null;
        for (const [name, desc] of expected) {
          if (got.get(name) !== desc) {
            mismatch = { name, want: desc.slice(0, 60), got: (got.get(name) ?? "").slice(0, 60) };
            break;
          }
        }
        const beta = basic.find((s) => s.name === "beta-exact-200");
        const betaUntouched = got.get("beta-exact-200") === beta.description && !got.get("beta-exact-200").endsWith("…");
        return ok(
          !mismatch && got.size === expected.size && betaUntouched,
          `${expected.size} entries each equal to slice(0,200).trimEnd()+"…"; the exactly-200 description stays untouched`,
          mismatch
            ? `${mismatch.name}: want ${JSON.stringify(mismatch.want)}… got ${JSON.stringify(mismatch.got)}…`
            : `entries=${got.size}/${expected.size}, betaUntouched=${betaUntouched}`,
        );
      });

      await check("T6", "the full tier returns descriptions byte-identical to the frontmatter", async () => {
        const r = await call("skills_list", { query: manifest.constants.axiomToken, detail: "full", limit: 50 });
        const got = new Map(r.structuredContent.skills.map((e) => [e.name, e.description]));
        const expected = new Map(queryEntries(manifest, "axiom").map((s) => [s.name, s.description]));
        const diff = [...expected].filter(([n, d]) => got.get(n) !== d).map(([n]) => n);
        return ok(
          diff.length === 0 && got.size === expected.size,
          `${expected.size} identical descriptions`,
          `${got.size} entries, differing: ${diff.join(", ") || "none"}`,
        );
      });

      await check("T7", "the tool list stays fixed — no tool-per-skill bloat", async () => {
        const tools = (await listTools())
          .map((t) => t.name)
          .sort();
        const expected = [
          "activate_skill",
          "experience_record",
          "skill_experience",
          "skill_provenance",
          "skill_update",
          "skill_updates_available",
          "skills_list",
        ];
        return ok(JSON.stringify(tools) === JSON.stringify(expected), JSON.stringify(expected), JSON.stringify(tools));
      });

      await check("T8", "browsing tiers load zero skill bodies (context ledger)", () => {
        const bodyLoads = ledger.entries.filter((e) => e.kind === "activation" || e.kind === "reference");
        return ok(
          bodyLoads.length === 0,
          "no activation or reference entries after discovery-only calls",
          `${bodyLoads.length} body-loading entries: ${bodyLoads.map((e) => e.label).join(", ") || "none"}`,
        );
      });

      await check("T9", "descriptions over 1024 chars are truncated to the spec limit, not rejected", async () => {
        const names = await call("skills_list", { includeDisabled: true });
        const listed = new Set(Object.values(names.structuredContent.skills).flat());
        const full = await call("skills_list", { query: manifest.constants.axiomToken, detail: "full", limit: 50 });
        const entry = full.structuredContent.skills.find((e) => e.name === "delta-huge");
        const expected = basic.find((s) => s.name === "delta-huge").description;
        return ok(
          listed.has("delta-huge") &&
            entry !== undefined &&
            entry.description === expected &&
            entry.description.length <= 1024 &&
            entry.description.endsWith("…"),
          "delta-huge indexed with a ≤1024-char truncated description ending in …",
          `indexed=${listed.has("delta-huge")}, len=${entry?.description?.length}, matchesExpectation=${entry?.description === expected}`,
        );
      });
    });
  },
};
