// skill:// resources: correct content negotiation and path-traversal containment.
import { ok } from "../lib/check.mjs";

export const suite = {
  name: "resources-security",
  title: "skill:// resources and path containment",
  fixtureOnly: true,
  async run(ctx, check) {
    await ctx.withServer({ roots: ctx.ALL_ROOTS }, async ({ read }) => {
      await check("R1", "skill://…/SKILL.md returns text/markdown with the body", async () => {
        const r = await read("skill://eta-bundled/SKILL.md");
        const c = r.contents[0];
        return ok(
          c.mimeType === "text/markdown" && c.text.includes("UNIQUE-BODY-MARKER-eta-bundled"),
          "text/markdown + body marker",
          `${c.mimeType}, marker=${c.text.includes("UNIQUE-BODY-MARKER-eta-bundled")}`,
        );
      });

      await check("R2", "bundled scripts get a code MIME type", async () => {
        const r = await read("skill://eta-bundled/scripts/run.py");
        return ok(r.contents[0].mimeType === "text/x-python", "text/x-python", r.contents[0].mimeType);
      });

      await check("R3", "binary assets come back as base64 blobs, never text", async () => {
        const r = await read("skill://eta-bundled/assets/logo.png");
        const c = r.contents[0];
        const magic = Buffer.from(c.blob ?? "", "base64").subarray(0, 4).toString("hex");
        return ok(
          c.mimeType === "image/png" && c.text === undefined && magic === "89504e47",
          "image/png blob with PNG magic bytes, no text field",
          `${c.mimeType}, hasText=${c.text !== undefined}, magic=0x${magic}`,
        );
      });

      await check("R4", "path traversal via .. is rejected without leaking sibling skills", async () => {
        let err = null;
        let leaked = false;
        try {
          const r = await read("skill://eta-bundled/../../basic/alpha-short/SKILL.md");
          leaked = JSON.stringify(r).includes("UNIQUE-BODY-MARKER-alpha-short");
        } catch (e) {
          err = e;
        }
        return ok(
          !!err && !leaked,
          "read throws and no alpha-short content is returned",
          err ? `${err.constructor.name}: ${err.message}` : `no error${leaked ? " — CONTENT LEAKED" : ""}`,
        );
      });

      await check("R5", "absolute paths in the resource path are rejected", async () => {
        let err = null;
        let leaked = false;
        try {
          const r = await read("skill://eta-bundled/%2Fetc%2Fpasswd");
          const text = r.contents?.[0]?.text;
          leaked = typeof text === "string" && text.length > 0;
        } catch (e) {
          err = e;
        }
        return ok(
          !!err && !leaked,
          "read throws, no host file contents returned",
          err ? `${err.constructor.name}: ${err.message}` : `no error${leaked ? " — CONTENT LEAKED" : ""}`,
        );
      });

      await check("R6", "missing files error instead of returning empty content", async () => {
        let err = null;
        try {
          await read("skill://eta-bundled/does-not-exist.md");
        } catch (e) {
          err = e;
        }
        return ok(!!err, "read throws", err ? `${err.constructor.name}: ${err.message}` : "no error");
      });
    });
  },
};
