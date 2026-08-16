// Read-only checks against the machine's real skill inventory (run with --real).
// No fixture assumptions: totals and ratios are computed from live responses.
import { ok, jsonChars, estimateTokens } from "../lib/check.mjs";

export const suite = {
  name: "real-inventory",
  title: "Read-only checks against the actual installed inventory",
  realOnly: true,
  async run(ctx, check) {
    await ctx.withServer({ roots: undefined }, async ({ call }) => {
      await check("X1", "names tier is the default and complete on the real inventory", async () => {
        const r = await call("skills_list", {});
        const s = r.structuredContent;
        return ok(
          s.detail === "names" && s.total > 0 && s.returned === s.total && s.truncated === false,
          "detail=names, returned=total>0, truncated=false",
          `detail=${s.detail}, total=${s.total}, returned=${s.returned}, truncated=${s.truncated}`,
        );
      });

      await check("X2", "real-inventory names tier stays ≤ 12 tokens/skill", async () => {
        const r = await call("skills_list", {});
        const s = r.structuredContent;
        const chars = jsonChars(s);
        const per = chars / 4 / s.total;
        ctx.measure({
          label: `real inventory names tier (${s.total} skills)`,
          chars,
          tokens: estimateTokens(chars),
          perSkillTokens: per,
        });
        return ok(per <= 12, "≤ 12 tokens/skill", `${per.toFixed(1)} tokens/skill over ${s.total} skills`);
      });

      await check("X3", "a broad query pages at 50 with correct truncation semantics", async () => {
        const r = await call("skills_list", { query: "skill" });
        const s = r.structuredContent;
        const hintOk = s.truncated ? /^Showing \d+-\d+ of \d+\./.test(s.hint ?? "") : s.hint === undefined;
        return ok(
          s.detail === "summary" && s.returned <= 50 && s.truncated === (s.total > s.returned) && hintOk,
          "summary default, returned ≤ 50, hint exactly when truncated",
          `detail=${s.detail}, returned=${s.returned}, total=${s.total}, truncated=${s.truncated}, hint=${JSON.stringify(s.hint)}`,
        );
      });

      await check("X4", "summary is never larger than full for the same query", async () => {
        const summ = await call("skills_list", { query: "skill", limit: 10 });
        const full = await call("skills_list", { query: "skill", limit: 10, detail: "full" });
        const sC = jsonChars(summ.structuredContent);
        const fC = jsonChars(full.structuredContent);
        const anyLong = full.structuredContent.skills.some((e) => e.description.length > 200);
        return ok(
          fC >= sC && (fC > sC || !anyLong),
          "full ≥ summary, strictly greater when any description exceeds 200 chars",
          `summary=${sC}, full=${fC}, anyDescriptionOver200=${anyLong}`,
        );
      });

      await check("X5", "journey cost ≤ 30% of the flat listing on the real inventory", async () => {
        const names = await call("skills_list", {});
        const first = Object.values(names.structuredContent.skills).flat()[0];
        const summ = await call("skills_list", { query: first });
        const target = summ.structuredContent.skills?.[0]?.name ?? first;
        const act = await call("activate_skill", { name: target });
        const flat = await call("skills_list", { detail: "full", limit: 2000 });
        const jChars =
          jsonChars(names.structuredContent) + jsonChars(summ.structuredContent) + (act.content?.[0]?.text?.length ?? 0);
        const fChars = jsonChars(flat.structuredContent);
        const ratio = jChars / fChars;
        ctx.measure({ label: "real journey (names → query → activate)", chars: jChars, tokens: estimateTokens(jChars) });
        ctx.measure({ label: "real flat full listing", chars: fChars, tokens: estimateTokens(fChars) });
        return ok(
          ratio <= 0.3,
          "journey ≤ 30% of flat (the README's own math lands around 23%)",
          `journey=${estimateTokens(jChars)} tok, flat=${estimateTokens(fChars)} tok, ratio=${(ratio * 100).toFixed(1)}%`,
        );
      });
      await check("X6", "the real catalogue is fully walkable in offset pages", async () => {
        const names = await call("skills_list", {});
        const expected = new Set(
          Object.entries(names.structuredContent.skills).flatMap(([root, ns]) => ns.map((n) => `${root}/${n}`)),
        );
        const seen = [];
        let offset = 0;
        for (let guard = 0; guard < 50; guard++) {
          const r = await call("skills_list", { detail: "summary", limit: 100, offset });
          seen.push(...r.structuredContent.skills.map((e) => `${e.root}/${e.name}`));
          if (!r.structuredContent.truncated) break;
          offset += r.structuredContent.returned;
        }
        const missing = [...expected].filter((k) => !seen.includes(k));
        const dupes = seen.filter((k, i) => seen.indexOf(k) !== i);
        return ok(
          seen.length === expected.size && missing.length === 0 && dupes.length === 0,
          `all ${expected.size} root/name entries walked exactly once`,
          `seen=${seen.length}, expected=${expected.size}, missing=${missing.length}, duplicated=${dupes.length}`,
        );
      });
    });
  },
};
