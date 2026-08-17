// Maintenance: the bundled maintain.cjs CLI archives (never deletes) the
// audit's dead weight. These checks run the real bundle as a subprocess
// against throwaway roots, an audit, and an archive dir — the full production
// path, including the refusal guards and the receipt.
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, readFileSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { ok } from "../lib/check.mjs";

const run = promisify(execFile);

function makeSkill(root, name, description, body = `# ${name}\nSame body.`) {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`, "utf8");
  return dir;
}

/** Seed a scenario: identical + diverged duplicates, a dormant skill, an invoked skill. */
function seedScenario(base) {
  const rootA = join(base, "root-a");
  const rootB = join(base, "root-b");
  const experience = join(base, "experience");
  const archive = join(base, "archive");
  mkdirSync(rootA, { recursive: true });
  mkdirSync(rootB, { recursive: true });
  mkdirSync(experience, { recursive: true });

  const identicalWinner = makeSkill(rootA, "twin", "Identical copy.");
  const identicalLoser = makeSkill(rootB, "twin", "Identical copy.");
  const divergedA = makeSkill(rootA, "split", "Original copy.");
  const divergedB = makeSkill(rootB, "split", "Edited copy differs.");
  const dormant = makeSkill(rootA, "dead-weight", "Never matched anything at all.");
  const precious = makeSkill(rootA, "precious", "Invoked everywhere, also dormant-listed.");

  const auditPath = join(experience, "audit.json");
  writeFileSync(
    auditPath,
    JSON.stringify({
      generatedAt: new Date().toISOString(),
      used: [{ name: "precious" }],
      dormant: ["dead-weight", "precious"],
    }),
    "utf8",
  );

  return { rootA, rootB, experience, archive, auditPath, identicalWinner, identicalLoser, divergedA, divergedB, dormant, precious };
}

function maintainArgs(s, extra = []) {
  return [
    "--roots",
    `${s.rootA},${s.rootB}`,
    "--audit",
    s.auditPath,
    "--archive",
    s.archive,
    ...extra,
  ];
}

export const suite = {
  name: "maintenance",
  title: "Archive-not-delete maintenance CLI",
  fixtureOnly: true,
  async run(ctx, check) {
    const script = join(ctx.repoRoot, "plugins", "agent-experience", "scripts", "maintain.cjs");
    const directRun = (s, extra = []) =>
      run("node", [script, ...maintainArgs(s, extra)], { env: { ...process.env, AGENT_EXPERIENCE_DIR: s.experience } }).catch((e) => e);

    await check("V1", "dry run is the default and moves nothing", async () => {
      const base = mkdtempSync(join(tmpdir(), "maint-eval-1-"));
      try {
        const s = { ...seedScenario(base), base };
        const result = await directRun(s, ["--json"]);
        const plan = JSON.parse(result.stdout);
        return ok(
          (result.code ?? 0) === 0 && existsSync(s.identicalLoser) && existsSync(s.dormant) && plan.duplicates.length === 1,
          "exit 0, all dirs intact, plan computed",
          `code=${result.code ?? 0}, duplicates=${plan.duplicates?.length}, loserExists=${existsSync(s.identicalLoser)}`,
        );
      } finally {
        rmSync(base, { recursive: true, force: true });
      }
    });

    await check("V2", "--apply archives the identical loser and keeps the winner", async () => {
      const base = mkdtempSync(join(tmpdir(), "maint-eval-2-"));
      try {
        const s = { ...seedScenario(base), base };
        const result = await directRun(s, ["--apply", "--json"]);
        const receipt = JSON.parse(result.stdout);
        const archivedOk = receipt.archived.length === 1 && receipt.archived[0].name === "twin";
        return ok(
          (result.code ?? 0) === 0 &&
            archivedOk &&
            existsSync(s.identicalWinner) &&
            !existsSync(s.identicalLoser) &&
            existsSync(receipt.archived[0].to),
          "loser moved into the archive, winner untouched",
          `code=${result.code ?? 0}, archived=${JSON.stringify(receipt.archived?.map((a) => a.name))}, winner=${existsSync(s.identicalWinner)}, loser=${existsSync(s.identicalLoser)}`,
        );
      } finally {
        rmSync(base, { recursive: true, force: true });
      }
    });

    await check("V3", "diverged duplicates are listed for a human, never archived", async () => {
      const base = mkdtempSync(join(tmpdir(), "maint-eval-3-"));
      try {
        const s = { ...seedScenario(base), base };
        const result = await directRun(s, ["--apply", "--json"]);
        const receipt = JSON.parse(result.stdout);
        return ok(
          existsSync(s.divergedA) && existsSync(s.divergedB) && receipt.plan.manual.some((m) => m.name === "split"),
          "both diverged copies intact, flagged manual",
          `a=${existsSync(s.divergedA)}, b=${existsSync(s.divergedB)}, manual=${JSON.stringify(receipt.plan.manual?.map((m) => m.name))}`,
        );
      } finally {
        rmSync(base, { recursive: true, force: true });
      }
    });

    await check("V4", "a stale or missing audit is refused with exit 2", async () => {
      const base = mkdtempSync(join(tmpdir(), "maint-eval-4-"));
      try {
        const s = { ...seedScenario(base), base };
        writeFileSync(s.auditPath, JSON.stringify({ generatedAt: new Date(Date.now() - 9 * 86_400_000).toISOString(), used: [], dormant: [] }), "utf8");
        const stale = await directRun(s, ["--json"]);
        rmSync(s.auditPath);
        const missing = await directRun(s, ["--json"]);
        return ok(
          stale.code === 2 && missing.code === 2,
          "stale audit refused, missing audit refused",
          `staleCode=${stale.code}, missingCode=${missing.code}, staleErr=${JSON.stringify((stale.stderr ?? "").slice(0, 80))}`,
        );
      } finally {
        rmSync(base, { recursive: true, force: true });
      }
    });

    await check("V5", "an ever-invoked skill is never archived, even when duplicated and dormant-listed", async () => {
      const base = mkdtempSync(join(tmpdir(), "maint-eval-5-"));
      try {
        const s = { ...seedScenario(base), base };
        const result = await directRun(s, ["--apply", "--include-dormant", "--json"]);
        const receipt = JSON.parse(result.stdout);
        return ok(
          existsSync(s.precious) && !receipt.archived.some((a) => a.name === "precious"),
          "precious untouched despite dormant listing",
          `exists=${existsSync(s.precious)}, archivedNames=${JSON.stringify(receipt.archived?.map((a) => a.name))}`,
        );
      } finally {
        rmSync(base, { recursive: true, force: true });
      }
    });

    await check("V6", "dormant tiers require --apply --include-dormant", async () => {
      const base = mkdtempSync(join(tmpdir(), "maint-eval-6-"));
      try {
        const s = { ...seedScenario(base), base };
        const tier1Only = await directRun(s, ["--apply", "--json"]);
        const receipt1 = JSON.parse(tier1Only.stdout);
        const withDormant = await directRun(s, ["--apply", "--include-dormant", "--json"]);
        const receipt2 = JSON.parse(withDormant.stdout);
        return ok(
          !receipt1.archived.some((a) => a.name === "dead-weight") &&
            receipt2.archived.some((a) => a.name === "dead-weight") &&
            !existsSync(s.dormant),
          "dormant archived only with the explicit opt-in",
          `tier1Names=${JSON.stringify(receipt1.archived?.map((a) => a.name))}, optInNames=${JSON.stringify(receipt2.archived?.map((a) => a.name))}`,
        );
      } finally {
        rmSync(base, { recursive: true, force: true });
      }
    });

    await check("V7", "a receipt lands in the experience dir with every archived path", async () => {
      const base = mkdtempSync(join(tmpdir(), "maint-eval-7-"));
      try {
        const s = { ...seedScenario(base), base };
        await directRun(s, ["--apply"]);
        const receiptPath = join(s.experience, "maintain-receipt.json");
        const receipt = JSON.parse(readFileSync(receiptPath, "utf8"));
        return ok(
          receipt.applied === true && receipt.archived.length === 1 && typeof receipt.archived[0].to === "string",
          "receipt written with from/to paths",
          `applied=${receipt.applied}, entries=${receipt.archived?.length}`,
        );
      } finally {
        rmSync(base, { recursive: true, force: true });
      }
    });

    await check("V8", "the archive is restorable — moving the dir back re-detects the duplicate", async () => {
      const base = mkdtempSync(join(tmpdir(), "maint-eval-8-"));
      try {
        const s = { ...seedScenario(base), base };
        const applied = await directRun(s, ["--apply", "--json"]);
        const receipt = JSON.parse(applied.stdout);
        renameSync(receipt.archived[0].to, s.identicalLoser);
        const again = await directRun(s, ["--json"]);
        const plan = JSON.parse(again.stdout);
        return ok(
          plan.duplicates.length === 1 && plan.duplicates[0].name === "twin",
          "restored copy is seen again as an identical duplicate",
          `duplicates=${JSON.stringify(plan.duplicates?.map((d) => d.name))}`,
        );
      } finally {
        rmSync(base, { recursive: true, force: true });
      }
    });
  },
};
