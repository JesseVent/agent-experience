// Activation (tier 3): full body delivery, bundle metadata, error and ambiguity handling.
import { ok } from "../lib/check.mjs";

export const suite = {
  name: "activation",
  title: "activate_skill contract",
  fixtureOnly: true,
  async run(ctx, check) {
    const { manifest } = ctx;

    await ctx.withServer({ roots: ctx.ALL_ROOTS }, async ({ call }) => {
      const eta = manifest.skills.basic.find((s) => s.name === "eta-bundled");

      await check("A1", "activation returns the full SKILL.md body with a provenance-style preamble", async () => {
        const r = await call("activate_skill", { name: "eta-bundled" });
        const text = r.content?.[0]?.text ?? "";
        const sc = r.structuredContent;
        return ok(
          text.includes("UNIQUE-BODY-MARKER-eta-bundled") &&
            text.includes("# Skill: eta-bundled") &&
            text.includes("skill://eta-bundled/references/guide.md") &&
            sc?.name === "eta-bundled" &&
            sc?.root === "custom-1",
          "body marker + preamble + structured name/root",
          `body=${text.includes("UNIQUE-BODY-MARKER-eta-bundled")}, preamble=${text.includes("# Skill: eta-bundled")}, sc=${JSON.stringify({ name: sc?.name, root: sc?.root })}`,
        );
      });

      await check("A2", "bundle metadata lists the bundled files and a positive size", async () => {
        const r = await call("activate_skill", { name: "eta-bundled" });
        const sc = r.structuredContent;
        const got = [...(sc?.bundleFiles ?? [])].sort();
        const expected = [...eta.bundleFiles].sort();
        return ok(
          JSON.stringify(got) === JSON.stringify(expected) && sc?.sizeBytes > 0,
          `bundleFiles=${JSON.stringify(expected)}, sizeBytes>0`,
          `bundleFiles=${JSON.stringify(got)}, sizeBytes=${sc?.sizeBytes}`,
        );
      });

      await check("A3", "an unknown skill returns a typed SKILL_NOT_FOUND error", async () => {
        const r = await call("activate_skill", { name: "does-not-exist" });
        const sc = r.structuredContent;
        return ok(
          sc?.error === true && sc?.code === "SKILL_NOT_FOUND",
          "error=true, code=SKILL_NOT_FOUND",
          JSON.stringify({ error: sc?.error, code: sc?.code }),
        );
      });

      await check("A4", "a name present in two roots reports ambiguity and resolves first-match", async () => {
        const r = await call("activate_skill", { name: "alpha-short" });
        const sc = r.structuredContent;
        return ok(
          sc?.root === "custom-1" && JSON.stringify(sc?.ambiguousRoots) === JSON.stringify(["custom-1", "custom-2"]),
          'root="custom-1", ambiguousRoots=["custom-1","custom-2"]',
          `root=${sc?.root}, ambiguousRoots=${JSON.stringify(sc?.ambiguousRoots)}`,
        );
      });

      await check("A5", "the root argument disambiguates to the requested copy", async () => {
        const r = await call("activate_skill", { name: "alpha-short", root: "custom-2" });
        const text = r.content?.[0]?.text ?? "";
        const sc = r.structuredContent;
        return ok(
          sc?.root === "custom-2" && text.includes("SECOND-ROOT-BODY-MARKER"),
          'root="custom-2" with the custom-2 body',
          `root=${sc?.root}, secondRootBody=${text.includes("SECOND-ROOT-BODY-MARKER")}`,
        );
      });

      await check("A6", "activation does not inline bundled reference contents — only their URIs", async () => {
        const r = await call("activate_skill", { name: "eta-bundled" });
        const text = r.content?.[0]?.text ?? "";
        const leaked = text.includes("Bundled reference for eta-bundled.");
        return ok(
          !leaked,
          "references/guide.md body absent (URI mentioned only)",
          leaked ? "reference content leaked into the activation response" : "clean",
        );
      });
    });
  },
};
