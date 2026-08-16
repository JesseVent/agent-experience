// Scale: a catalogue bigger than a context window still browses completely
// and cheaply through the names tier.
import { ok, jsonChars, estimateTokens } from "../lib/check.mjs";

export const suite = {
  name: "scale",
  title: "600-skill catalogue stays browsable and cheap",
  fixtureOnly: true,
  async run(ctx, check) {
    const { manifest } = ctx;
    const scaleCount = manifest.skills.scale.length;
    let bootAndListMs = Infinity;
    const t0 = performance.now();

    await ctx.withServer({ roots: [ctx.rootPaths.scale] }, async ({ call }) => {
      await check("L1", "names tier returns the whole 600-skill catalogue, uncapped, ≤ 12 tokens/skill", async () => {
        const r = await call("skills_list", {});
        bootAndListMs = performance.now() - t0; // covers process spawn + initialize + lazy index build + list
        const s = r.structuredContent;
        const chars = jsonChars(s);
        const per = chars / 4 / s.total;
        ctx.measure({
          label: `scale root names tier (${s.total} skills)`,
          chars,
          tokens: estimateTokens(chars),
          perSkillTokens: per,
        });
        const groups = Object.keys(s.skills ?? {});
        return ok(
          s.total === scaleCount &&
            s.returned === scaleCount &&
            s.truncated === false &&
            groups.length === 1 &&
            groups[0] === "custom-1" &&
            per <= 12,
          `total=${scaleCount}, returned=total, truncated=false, single custom-1 group, ≤12 tok/skill`,
          `total=${s.total}, returned=${s.returned}, truncated=${s.truncated}, groups=${JSON.stringify(groups)}, ${per.toFixed(1)} tok/skill`,
        );
      });

      await check("L2", "the full tier over the same root is dramatically more expensive", async () => {
        const names = await call("skills_list", {});
        const full = await call("skills_list", { detail: "full", limit: 2000 });
        const s = full.structuredContent;
        const nChars = jsonChars(names.structuredContent);
        const fChars = jsonChars(s);
        ctx.measure({
          label: `scale root full tier (${s.total} skills)`,
          chars: fChars,
          tokens: estimateTokens(fChars),
          perSkillTokens: fChars / 4 / s.total,
        });
        const allDescsPresent = s.skills.every((e) => e.description.length >= 150);
        return ok(
          s.returned === scaleCount && s.truncated === false && fChars >= nChars * 5 && allDescsPresent,
          `all ${scaleCount} untruncated descriptions, full ≥ 5× the names size`,
          `returned=${s.returned}, truncated=${s.truncated}, full/names=${(fChars / nChars).toFixed(1)}×`,
        );
      });

      await check("L3", "spawn + initialize + index + list of 600 skills completes in < 30s", () => {
        ctx.measure({ label: "scale boot + index + list", chars: 0, tokens: 0, ms: Math.round(bootAndListMs) });
        return ok(bootAndListMs < 30_000, "< 30000ms for boot + index + list", `${Math.round(bootAndListMs)}ms`);
      });
    });
  },
};
