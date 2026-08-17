// Behavioral eval fixtures: 25 distinct skills + 50 task prompts.
//
// Unlike the protocol fixtures (built for contract checks), these are written
// the way the skill-rewrite skill says good descriptions should be written:
// "use when …" trigger phrases, concrete scope. Ground truth is unambiguous —
// exactly one skill per prompt — so activation can be scored binary.
//
// Two prompt styles per skill:
//   exact      — contains the skill's distinctive trigger vocabulary
//   paraphrase — describes the task/symptom WITHOUT that vocabulary; the
//                near-miss case the audit showed is where discovery fails
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const SKILLS = [
  {
    name: "pr-release-notes",
    description:
      "Use when cutting a release: turns conventional commits since the last tag into grouped release notes (features/fixes/breaking) and drafts the GitHub release body.",
  },
  {
    name: "db-index-audit",
    description:
      "Use when database queries are slow: reviews Postgres or Supabase query plans and table shapes, then proposes covering or partial indexes with the SQL to create them.",
  },
  {
    name: "dark-mode-sweep",
    description:
      "Use when dark mode looks wrong: scans Tailwind class usage for hardcoded colors, missing dark: variants, and contrast problems, and lists fixes per component.",
  },
  {
    name: "webhook-signature-verify",
    description:
      "Use when adding incoming webhooks from Stripe, GitHub, or Resend: implements and tests HMAC signature verification so unauthenticated payload posts are rejected.",
  },
  {
    name: "cra-to-vite",
    description:
      "Use when migrating a Create React App project: moves it to Vite, rewriting config, env prefixes, and index.html with the smallest possible diff.",
  },
  {
    name: "seed-data-faker",
    description:
      "Use when a dev database needs realistic content: generates deterministic seed SQL or scripts from a schema using faker, honoring foreign keys and enums.",
  },
  {
    name: "a11y-aria-sweep",
    description:
      "Use when auditing accessibility of interactive UI: finds missing ARIA roles, labels, and focus traps in dialogs, menus, and custom controls, citing the WCAG rule for each.",
  },
  {
    name: "core-web-vitals-run",
    description:
      "Use when a page feels slow or PageSpeed dropped: runs mobile-preset Lighthouse, diffs against a stored baseline, and attributes each regression to a layout, script, or image cause.",
  },
  {
    name: "sitemap-router-build",
    description:
      "Use when a Next.js App Router site needs indexing: generates sitemap.xml and robots.txt from the route tree, including dynamic segments and canonical hosts.",
  },
  {
    name: "git-secret-purge",
    description:
      "Use when a credential was committed: rewrites git history with git-filter-repo to remove the secret from every commit, then force-pushes and documents rotation steps.",
  },
  {
    name: "crashloop-diagnosis",
    description:
      "Use when a Kubernetes pod keeps restarting (CrashLoopBackOff): walks events, probes, and container logs to isolate the failing process and its exit cause.",
  },
  {
    name: "csv-schema-infer",
    description:
      "Use when importing an unknown CSV: infers column types from sampled rows and emits a validating Zod schema plus a parse script that reports bad rows.",
  },
  {
    name: "swr-to-tanstack",
    description:
      "Use when migrating data fetching from SWR: maps useSWR call sites to TanStack Query hooks, preserving keys, caching, and mutation flow.",
  },
  {
    name: "transactional-email-setup",
    description:
      "Use when the app must send receipts, resets, or invites: wires react-email templates and Resend delivery with preview, test-send, and bounce handling.",
  },
  {
    name: "feature-flag-cleanup",
    description:
      "Use when flag debt accumulates: finds dead feature flags whose variations are fully rolled out, removes the branching code, and updates the flag provider.",
  },
  {
    name: "monorepo-split",
    description:
      "Use when a single-package repo should become a workspace: converts it to a pnpm monorepo with packages/, shared tsconfig, and filtered scripts.",
  },
  {
    name: "flake-bisect",
    description:
      "Use when a browser test passes sometimes: bisects the flaky Playwright spec by repeated seeded runs, isolating order dependence, timing waits, or shared state.",
  },
  {
    name: "timezone-bug-hunt",
    description:
      "Use when dates are off by a day or scheduling fires twice: traces UTC/local-time handling through Date usage, serializers, and database columns, and proposes one canonical clock.",
  },
  {
    name: "image-cdn-migration",
    description:
      "Use when local images bloat the repo: uploads them to Cloudflare R2, rewrites src references, and adds loader config so nothing ships from /public.",
  },
  {
    name: "openapi-client-gen",
    description:
      "Use when consuming a documented REST API: generates a typed fetch client from its OpenAPI spec with openapi-typescript, including error unions and retry wrapper.",
  },
  {
    name: "sentry-error-triage",
    description:
      "Use when error monitoring shows a spike: groups and dedupes a Sentry issue, links stack frames to commits, and drafts the likely culprit and fix scope.",
  },
  {
    name: "i18n-string-extraction",
    description:
      "Use when preparing the app for translation: extracts hardcoded user-facing strings into locale catalogs, flags plurals and interpolation, and leaves code references swapped.",
  },
  {
    name: "docker-image-slim",
    description:
      "Use when the Docker image is huge: rebuilds it multi-stage with a slim runtime layer, prunes dev dependencies, and compares before/after sizes.",
  },
  {
    name: "sqlite-wal-tuning",
    description:
      "Use when a busy SQLite-backed app hits write lock errors: sets WAL mode, checkpointing, and busy_timeout appropriately for its write pattern.",
  },
  {
    name: "storybook-storygen",
    description:
      "Use when components need visual documentation: generates a Stories file for existing React components from their prop types, covering states and edge cases.",
  },
];

/** id, expected skill, prompt style, prompt */
export const CASES = [
  // 1 pr-release-notes
  { id: "01a", skill: "pr-release-notes", style: "exact", prompt: "We're tagging v2.4.0 — write the release notes from the conventional commits since the last tag." },
  { id: "01b", skill: "pr-release-notes", style: "paraphrase", prompt: "I need to publish v2.4.0 on GitHub and I don't want to hand-write the changelog — summarize what actually shipped from the commit log." },
  // 2 db-index-audit
  { id: "02a", skill: "db-index-audit", style: "exact", prompt: "This Supabase query got slow after the last migration — can you review the query plan and propose an index?" },
  { id: "02b", skill: "db-index-audit", style: "paraphrase", prompt: "The admin dashboard table view takes 4 seconds to load now, the database says sequential scan — figure out what to add." },
  // 3 dark-mode-sweep
  { id: "03a", skill: "dark-mode-sweep", style: "exact", prompt: "Dark mode is broken on the settings page — hardcoded colors keep showing. Sweep the Tailwind usage and list fixes." },
  { id: "03b", skill: "dark-mode-sweep", style: "paraphrase", prompt: "Users complain the night theme on our marketing site has blinding white panels in a few components. Find where and what to change." },
  // 4 webhook-signature-verify
  { id: "04a", skill: "webhook-signature-verify", style: "exact", prompt: "Add a Stripe webhook endpoint that verifies the HMAC signature before processing." },
  { id: "04b", skill: "webhook-signature-verify", style: "paraphrase", prompt: "Someone could POST fake payment events to our callback URL — make sure we only accept requests that genuinely came from the provider." },
  // 5 cra-to-vite
  { id: "05a", skill: "cra-to-vite", style: "exact", prompt: "Migrate this Create React App project to Vite." },
  { id: "05b", skill: "cra-to-vite", style: "paraphrase", prompt: "react-scripts takes 90 seconds to start and is unmaintained — move the build to something faster with a minimal diff." },
  // 6 seed-data-faker
  { id: "06a", skill: "seed-data-faker", style: "exact", prompt: "Generate deterministic seed data for the dev database from the schema using faker." },
  { id: "06b", skill: "seed-data-faker", style: "paraphrase", prompt: "QA needs the staging database to look like production with fake customers, orders, and payments that respect the foreign keys." },
  // 7 a11y-aria-sweep
  { id: "07a", skill: "a11y-aria-sweep", style: "exact", prompt: "Audit our custom dropdown and dialog components for missing ARIA roles and labels." },
  { id: "07b", skill: "a11y-aria-sweep", style: "paraphrase", prompt: "A screen-reader user says our modal menus are unusable — nothing is announced. Check the interactive components and cite the rules we break." },
  // 8 core-web-vitals-run
  { id: "08a", skill: "core-web-vitals-run", style: "exact", prompt: "Our Lighthouse mobile score dropped 15 points — run a core web vitals comparison against last month's baseline and attribute the regressions." },
  { id: "08b", skill: "core-web-vitals-run", style: "paraphrase", prompt: "The landing page feels sluggish on phones and SEO ranking slipped — measure it properly on mobile and tell me exactly what got worse and why." },
  // 9 sitemap-router-build
  { id: "09a", skill: "sitemap-router-build", style: "exact", prompt: "Generate sitemap.xml and robots.txt for our Next.js App Router site including the dynamic product routes." },
  { id: "09b", skill: "sitemap-router-build", style: "paraphrase", prompt: "Google only indexes half our storefront — we never gave crawlers a map of every URL including the generated product pages." },
  // 10 git-secret-purge
  { id: "10a", skill: "git-secret-purge", style: "exact", prompt: "I committed an API token — purge it from the entire git history and document the rotation steps." },
  { id: "10b", skill: "git-secret-purge", style: "paraphrase", prompt: "The credential leaked two months ago in a commit that's long since buried in the log — make it disappear from every old version, not just HEAD." },
  // 11 crashloop-diagnosis
  { id: "11a", skill: "crashloop-diagnosis", style: "exact", prompt: "The deploy pod is in CrashLoopBackOff — walk the events and logs and tell me why it keeps restarting." },
  { id: "11b", skill: "crashloop-diagnosis", style: "paraphrase", prompt: "Since this morning's deploy the worker container on the cluster starts, dies a few seconds later, and k8s just keeps retrying it. Get to the bottom of it." },
  // 12 csv-schema-infer
  { id: "12a", skill: "csv-schema-infer", style: "exact", prompt: "Infer the column types from this CSV export and give me a validating Zod schema for imports." },
  { id: "12b", skill: "csv-schema-infer", style: "paraphrase", prompt: "Customers send us spreadsheets and every third row breaks the import — validate the shape before we touch the data so bad rows get reported." },
  // 13 swr-to-tanstack
  { id: "13a", skill: "swr-to-tanstack", style: "exact", prompt: "Migrate our data fetching from SWR to TanStack Query." },
  { id: "13b", skill: "swr-to-tanstack", style: "paraphrase", prompt: "We want devtools and better mutation handling for remote state — move the existing fetch hooks to the other library without changing behavior." },
  // 14 transactional-email-setup
  { id: "14a", skill: "transactional-email-setup", style: "exact", prompt: "Wire up transactional password-reset and receipt emails with react-email templates and Resend." },
  { id: "14b", skill: "transactional-email-setup", style: "paraphrase", prompt: "Right now password resets are a raw text email from a SES console — build proper branded HTML emails with a preview and a test send." },
  // 15 feature-flag-cleanup
  { id: "15a", skill: "feature-flag-cleanup", style: "exact", prompt: "Find the dead feature flags that are fully rolled out and remove the branching code." },
  { id: "15b", skill: "feature-flag-cleanup", style: "paraphrase", prompt: "LaunchDarkly says half our flags have been at 100% for months — get that noise out of the codebase safely." },
  // 16 monorepo-split
  { id: "16a", skill: "monorepo-split", style: "exact", prompt: "Convert this single-package repo into a pnpm workspace monorepo with packages/ and shared tsconfig." },
  { id: "16b", skill: "monorepo-split", style: "paraphrase", prompt: "The web app and the CLI keep copying the same utils — restructure the repository so shared code becomes a real package both consume." },
  // 17 flake-bisect
  { id: "17a", skill: "flake-bisect", style: "exact", prompt: "This Playwright spec fails about one run in five — bisect the flake with repeated seeded runs." },
  { id: "17b", skill: "flake-bisect", style: "paraphrase", prompt: "CI is red randomly on the checkout browser test: rerun it enough times in isolation to figure out whether it's test order, timing, or shared state." },
  // 18 timezone-bug-hunt
  { id: "18a", skill: "timezone-bug-hunt", style: "exact", prompt: "Events show on the wrong day for some users — hunt the UTC/local timezone bugs through the Date handling." },
  { id: "18b", skill: "timezone-bug-hunt", style: "paraphrase", prompt: "Users in Australia see deadlines shifted and one report ran twice at the DST change — find every place we're careless about clocks." },
  // 19 image-cdn-migration
  { id: "19a", skill: "image-cdn-migration", style: "exact", prompt: "Move all the local images to Cloudflare R2 and rewrite the src references with a loader." },
  { id: "19b", skill: "image-cdn-migration", style: "paraphrase", prompt: "The repo is 2GB because of marketing screenshots and the bundle ships them — serve them from the CDN instead without editing 400 files by hand." },
  // 20 openapi-client-gen
  { id: "20a", skill: "openapi-client-gen", style: "exact", prompt: "Generate a typed fetch client from the provider's OpenAPI spec with openapi-typescript." },
  { id: "20b", skill: "openapi-client-gen", style: "paraphrase", prompt: "We're hand-writing fetch calls against their documented REST API and the types keep drifting from reality — derive the client from the machine-readable spec instead." },
  // 21 sentry-error-triage
  { id: "21a", skill: "sentry-error-triage", style: "exact", prompt: "Triage this Sentry issue spike — group the duplicates, map the stack frames to commits, and draft the likely fix." },
  { id: "21b", skill: "sentry-error-triage", style: "paraphrase", prompt: "Error monitoring woke us up with 400 of the same exception overnight — figure out what they share, what change caused it, and what to patch." },
  // 22 i18n-string-extraction
  { id: "22a", skill: "i18n-string-extraction", style: "exact", prompt: "Extract the hardcoded user-facing strings into locale catalogs for translation." },
  { id: "22b", skill: "i18n-string-extraction", style: "paraphrase", prompt: "Marketing wants German and Japanese versions of the dashboard next quarter — first step is getting every piece of visible text out of the components into one place." },
  // 23 docker-image-slim
  { id: "23a", skill: "docker-image-slim", style: "exact", prompt: "Our Node Docker image is 1.8GB — rebuild it multi-stage with a slim runtime and compare sizes." },
  { id: "23b", skill: "docker-image-slim", style: "paraphrase", prompt: "Deploys are slow because the container we ship carries the whole toolchain — make the runtime artifact as small as reasonably possible." },
  // 24 sqlite-wal-tuning
  { id: "24a", skill: "sqlite-wal-tuning", style: "exact", prompt: "The SQLite-backed app throws database is locked under write load — tune WAL mode, checkpoints, and busy_timeout." },
  { id: "24b", skill: "sqlite-wal-tuning", style: "paraphrase", prompt: "Our embedded store chokes whenever the background job and the API write at the same time — configure it so readers stop blocking writers." },
  // 25 storybook-storygen
  { id: "25a", skill: "storybook-storygen", style: "exact", prompt: "Generate a Stories file for the Button and Select components from their prop types, covering the states." },
  { id: "25b", skill: "storybook-storygen", style: "paraphrase", prompt: "Design wants to click through every variant of our form controls before sign-off — scaffold the visual documentation for the existing components." },
];

/** Write the 25 skill directories. Returns the root path. */
export function buildBehavioralFixtures(baseDir) {
  const root = join(baseDir, "behavioral");
  mkdirSync(root, { recursive: true });
  for (const skill of SKILLS) {
    const dir = join(root, skill.name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "SKILL.md"),
      `---\nname: ${skill.name}\ndescription: ${JSON.stringify(skill.description)}\n---\n\n# ${skill.name}\n\nFollow the trigger conditions in the description.\n`,
      "utf8",
    );
  }
  return root;
}
