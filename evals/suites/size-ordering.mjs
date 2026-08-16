// The core progressive-disclosure economics: sizes grow monotonically across
// tiers, browsing is cheap per skill, and the canonical discovery journey
// costs a small fraction of a flat listing.
import { ok, jsonChars, estimateTokens } from "../lib/check.mjs";

export const suite = {
  name: "size-ordering",
  title: "Progressive disclosure grows monotonically and beats flat listings",
  fixtureOnly: true,
  async run(ctx, check) {
    const { manifest } = ctx;
    await ctx.withServer({ roots: ctx.ALL_ROOTS }, async ({ call, ledger }) => {
      const axiom = manifest.constants.axiomToken;

      await check("S1", "response size grows strictly names < summary < full for the same query", async () => {
        const namesRes = await call("skills_list", { query: axiom, detail: "names" });
        const summaryRes = await call("skills_list", { query: axiom });
        const fullRes = await call("skills_list", { query: axiom, detail: "full" });
        const n = jsonChars(namesRes.structuredContent);
        const s = jsonChars(summaryRes.structuredContent);
        const f = jsonChars(fullRes.structuredContent);
        ctx.measure({ label: "axiom query — names tier", chars: n, tokens: estimateTokens(n) });
        ctx.measure({ label: "axiom query — summary tier", chars: s, tokens: estimateTokens(s) });
        ctx.measure({ label: "axiom query — full tier", chars: f, tokens: estimateTokens(f) });
        return ok(n < s && s < f, `names(${n}) < summary(${s}) < full(${f})`, `names=${n}, summary=${s}, full=${f}`);
      });

      await check("S2", "names-tier browsing costs ≤ 12 tokens per skill (README claims ~7)", async () => {
        const r = await call("skills_list", {});
        const sc = r.structuredContent;
        const chars = jsonChars(sc);
        const per = chars / 4 / sc.total;
        ctx.measure({
          label: `full catalogue names tier (${sc.total} skills)`,
          chars,
          tokens: estimateTokens(chars),
          perSkillTokens: per,
        });
        return ok(per <= 12, "≤ 12 tokens/skill", `${per.toFixed(1)} tokens/skill over ${sc.total} skills`);
      });

      const probe = manifest.constants.probeSkill;
      const journeyStart = ledger.entries.length;
      const namesAll = await call("skills_list", {});
      const summ = await call("skills_list", { query: probe });
      const act = await call("activate_skill", { name: probe });
      const journeyChars =
        jsonChars(namesAll.structuredContent) + jsonChars(summ.structuredContent) + (act.content?.[0]?.text?.length ?? 0);
      const flat = await call("skills_list", { detail: "full", limit: 2000 });
      const flatChars = jsonChars(flat.structuredContent);
      const ratio = journeyChars / flatChars;

      await check("S3", "the discovery journey (names → query → activate) ≤ 25% of a flat full listing", () => {
        ctx.measure({ label: "journey: names + query summary + activate", chars: journeyChars, tokens: estimateTokens(journeyChars) });
        ctx.measure({ label: "flat: full listing of every skill", chars: flatChars, tokens: estimateTokens(flatChars) });
        return ok(
          ratio <= 0.25,
          "journey ≤ 25% of the flat listing",
          `journey=${estimateTokens(journeyChars)} tok, flat=${estimateTokens(flatChars)} tok, ratio=${(ratio * 100).toFixed(1)}%`,
        );
      });

      await check("S4", "the journey needs no reference reads — references stay on demand", () => {
        const refs = ledger.entries.slice(journeyStart).filter((e) => e.kind === "reference");
        return ok(refs.length === 0, "0 skill:// reads during the journey", `${refs.length} reference reads: ${refs.map((e) => e.label).join(", ") || "none"}`);
      });
    });
  },
};
