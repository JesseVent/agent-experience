// Full-listing access and management signals: the whole catalogue must be
// walkable in offset pages at any scale (not just the first `limit` items),
// and the listing itself must flag names duplicated across roots.
import { ok, jsonChars, sameSet } from "../lib/check.mjs";

export const suite = {
  name: "management-listing",
  title: "Full-listing access and management signals",
  fixtureOnly: true,
  async run(ctx, check) {
    const { manifest } = ctx;
    const rootKeys = ["basic", "second", "scale"];
    const expectedKeys = new Set(
      rootKeys.flatMap((key, i) =>
        manifest.skills[key].filter((s) => !s.disabled).map((s) => `custom-${i + 1}/${s.name}`),
      ),
    );
    const expectedTotal = expectedKeys.size;

    await ctx.withServer({ roots: ctx.ALL_ROOTS }, async ({ call }) => {
      await check("M1", "the summary tier can walk the entire catalogue in offset pages, exactly once each", async () => {
        const seen = [];
        let offset = 0;
        let pages = 0;
        for (let guard = 0; guard < 25; guard++) {
          const r = await call("skills_list", { detail: "summary", limit: 200, offset });
          const sc = r.structuredContent;
          seen.push(...sc.skills.map((e) => `${e.root}/${e.name}`));
          pages++;
          if (!sc.truncated) break;
          offset += sc.returned;
        }
        const dupes = seen.filter((k, i) => seen.indexOf(k) !== i);
        return ok(
          seen.length === expectedTotal &&
            dupes.length === 0 &&
            sameSet(new Set(seen), expectedKeys) &&
            pages === Math.ceil(expectedTotal / 200),
          `${expectedTotal} entries across ${Math.ceil(expectedTotal / 200)} pages, no overlap, complete coverage`,
          `seen=${seen.length}, unique=${new Set(seen).size}, expected=${expectedTotal}, pages=${pages}, overlapping: ${dupes.join(", ") || "none"}`,
        );
      });

      await check("M2", "offset boundaries: partial last page, empty page past the end", async () => {
        const tail = await call("skills_list", { detail: "summary", limit: 200, offset: expectedTotal - 6 });
        const past = await call("skills_list", { detail: "summary", limit: 200, offset: 5000 });
        const t = tail.structuredContent;
        const p = past.structuredContent;
        return ok(
          t.returned === 6 &&
            t.truncated === false &&
            p.returned === 0 &&
            p.truncated === false,
          `offset total-6 returns the 6-item remainder; offset 5000 returns empty; both truncated=false`,
          `tail: returned=${t.returned}, truncated=${t.truncated}; past: returned=${p.returned}, truncated=${p.truncated}`,
        );
      });

      await check("M3", "the names tier honors offset alongside limit", async () => {
        const a = await call("skills_list", { detail: "names", limit: 2 });
        const b = await call("skills_list", { detail: "names", limit: 2, offset: 2 });
        const namesA = Object.values(a.structuredContent.skills).flat();
        const namesB = Object.values(b.structuredContent.skills).flat();
        const overlap = namesA.filter((n) => namesB.includes(n));
        return ok(
          a.structuredContent.returned === 2 &&
            b.structuredContent.returned === 2 &&
            overlap.length === 0 &&
            a.structuredContent.truncated === true &&
            b.structuredContent.truncated === true,
          "two disjoint 2-name pages, both marked truncated",
          `pageA=${JSON.stringify(namesA)}, pageB=${JSON.stringify(namesB)}, overlap=${overlap.length}`,
        );
      });

      await check("M4", "a negative offset is rejected", async () => {
        let rejected = false;
        let how = "accepted";
        try {
          const r = await call("skills_list", { offset: -1 });
          rejected = !!r.isError;
          if (r.isError) how = "isError result";
        } catch (e) {
          rejected = true;
          how = e?.constructor?.name ?? "thrown";
        }
        return ok(rejected, "call rejected (protocol error or isError result)", how);
      });

      await check("M5", "entries flag duplicateRoots when a name exists in several roots", async () => {
        const dup = await call("skills_list", { query: "alpha-short", detail: "full" });
        const uniq = await call("skills_list", { query: "beta-exact-200", detail: "full" });
        const dupEntry = dup.structuredContent.skills[0];
        const uniqEntry = uniq.structuredContent.skills[0];
        return ok(
          JSON.stringify(dupEntry?.duplicateRoots) === JSON.stringify(["custom-1", "custom-2"]) &&
            uniqEntry?.duplicateRoots === undefined,
          'alpha-short carries duplicateRoots=["custom-1","custom-2"]; a unique skill carries none',
          `dup=${JSON.stringify(dupEntry?.duplicateRoots)}, uniq=${JSON.stringify(uniqEntry?.duplicateRoots)}`,
        );
      });

      await check("M6", "a paged walk delivers everything a single flat call would", async () => {
        let pagedChars = 0;
        let offset = 0;
        for (let guard = 0; guard < 25; guard++) {
          const r = await call("skills_list", { detail: "summary", limit: 100, offset });
          pagedChars += jsonChars(r.structuredContent.skills);
          if (!r.structuredContent.truncated) break;
          offset += r.structuredContent.returned;
        }
        const flat = await call("skills_list", { detail: "summary", limit: 2000 });
        const flatChars = jsonChars(flat.structuredContent.skills);
        const ratio = pagedChars / flatChars;
        ctx.measure({ label: "paged full walk (100/page)", chars: pagedChars, tokens: Math.round(pagedChars / 4) });
        ctx.measure({ label: "single flat summary call", chars: flatChars, tokens: Math.round(flatChars / 4) });
        return ok(
          ratio >= 0.95 && ratio <= 1.05,
          "paged ≈ flat within ±5% (envelope overhead only)",
          `paged=${pagedChars} chars over pages, flat=${flatChars} chars, ratio=${(ratio * 100).toFixed(1)}%`,
        );
      });
    });
  },
};
