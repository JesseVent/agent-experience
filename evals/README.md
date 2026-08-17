# agent-experience evals

Deterministic eval suite for the plugin's **progressive disclosure** contract:
the tiered `skills_list` (names / summary / full), pagination, query ranking,
`activate_skill`, `skill://` resources, catalogue isolation, and the token
budgets the README claims (~7 tokens/skill browsing, a catalogue that
outgrows the context window).

Every criterion is binary and machine-scored — no human or LLM judgment in
the loop — following the eval-suite-creator methodology: expected baselines
are recorded, regressions turn the run red, and measurements are tracked
across commits.

## Run

```bash
bun install          # once; dev-only deps, the plugin itself stays dependency-free
bun run eval         # full fixture suite (~20s): 74 checks across 11 suites
bun run eval:real    # read-only checks against your actual inventory
bun run behavioral   # 50 LLM-driven cases: does a model activate the right skill?
```

Flags: `--suite scale,isolation` filters, `--regen` rebuilds fixtures,
`--help` for usage. Reports land in `evals/report/eval-report.{md,json}`.
Exit code is 1 on any unexpected failure — CI-able as-is.

## Behavioral layer — does a model actually navigate the tiers?

The deterministic suites prove the protocol contract; the behavioral layer
proves the behavior. 25 fixture skills with honest "use when…" descriptions,
50 task prompts (one containing the skill's trigger vocabulary, one paraphrased
near-miss that avoids it), run through the real MCP server via a standard
tool-calling loop against a cheap model. Binary score per case: did the model
call `activate_skill` with the expected skill?

```bash
ANTHROPIC_API_KEY=… BEHAVIORAL_MODEL=<cheap model id> bun run behavioral
bun run behavioral -- --limit 5      # smoke
bun run behavioral -- --only 11a,11b # specific cases
```

Speaks the Anthropic Messages protocol against any compatible endpoint
(`ANTHROPIC_BASE_URL`), so OpenRouter and friends work. Costs a few cents on
a mini-class model; deliberately NOT in CI. Report lands in
`evals/report/behavioral-report.{md,json}` with exact-vs-paraphrase splits,
hallucinated-activation counts (SKILL_NOT_FOUND = the model guessed a name
instead of listing), and journey tokens against the flat-listing cost.

## Full-inventory sweep — what actually loads + management shortlists

```bash
bun run sweep         # activate every installed skill, reference sizes from disk
bun run sweep:refs    # also read every skill:// reference and record real loaded chars
```

The sweep is the context ledger scaled to the whole real catalogue
(read-only, `AGENT_EXPERIENCE=0`, no events recorded). For every unique
discoverable skill it activates through `activate_skill`, measures what the
activation puts into context, and inventories the `skill://` references
available on demand — `--with-references` literally reads all of them so the
ledger records the true loaded bytes (base64 for binaries). Per-skill data
lands in `evals/report/inventory-sweep.{md,json}`.

It also produces two management shortlists:

- **Dedupe** — names duplicated across roots, probed per copy via
  root-disambiguated activation. Identical copies get a delete-the-losers
  recommendation (resolution keeps the first root's copy); diverged copies
  get flagged for a manual decision.
- **Dormant** — heaviest skills with no recorded invocation, from
  `~/.agents/experience/audit.json` if present (generate with
  `node plugins/agent-experience/scripts/audit.cjs --out ~/.agents/experience`),
  else from recorded activation events, else reported as unknown.

Machine baseline (265 unique skills + 14 disabled skipped, 0 failures, <1s):

| Path | Tokens |
|---|---:|
| Browse the whole catalogue (names tier) | 1,421 |
| Activate every skill once | 653,649 (mean 2,439 · median 1,912 · p90 4,578 · max 15,818) |
| Read every reference (1,710 files, 172 skills) | 6,137,897 actual · 5,597,912 by stat |
| Everything end to end | ~6.8M |

The tiering math in practice: the complete catalogue costs about as much as
**one** average activation (1,421 vs 2,439), and references — never loaded
unless a skill's instructions point at them — are where the real weight
lives. Management shortlists from the same run: **38 names duplicated across
`.agents` and `.claude`, all byte-identical** (393KB reclaimable by deleting
the `.claude` copies — resolution always loads the `.agents` one), and **11
of 265 skills ever invoked** (10 discretionary) across 249 scanned sessions,
with the heaviest never-invoked skills (canvas-design, adhd-triage-guideline-reference,
graphify — ~3.7M full-load tokens combined) topping the dormant shortlist.

## How it works

- The harness spawns the **real server** (`plugins/agent-experience/scripts/mcp-server.cjs`)
  over stdio via the MCP SDK client, pointed at generated fixture roots with
  `--roots`. Custom roots fully replace the server's default discovery, so
  the catalogue under test is completely controlled.
- **Fixtures** (`lib/fixture-gen.mjs`) are seeded and deterministic: a
  `basic` root with description-length edge cases (40 / exactly-200 / 600 /
  1200 / unicode chars), a disabled skill, a bundled skill with text + binary
  files, a ranking trio, and two invalid skills that must be silently
  excluded; a `second` root with a duplicate name for ambiguity tests; a
  `scale` root with 600 synthetic skills. Expectations are derived from the
  manifest of what's on disk, never hardcoded.
- **Context ledger** (`lib/ledger.mjs`): every content-bearing response is
  recorded — which skills were triggered (`activate_skill`), which
  references were loaded (`skill://` reads), and what each tier of browsing
  cost in estimated tokens (chars/4, same estimator as `audit.cjs`). The
  report answers "what actually entered context, and what did it cost".
- **Side-effect isolation**: all runs set `AGENT_EXPERIENCE=0` so no events
  are written; the one test of event redirection points `AGENT_EXPERIENCE_DIR`
  at a temp dir. `skill_update` (destructive) is never invoked.

## Suites and criteria

| Suite | Checks | What it locks down |
|---|---|---|
| `tier-defaults` | T1–T9 | No-arg call ⇒ `names` tier grouped by root, no description leakage, uncapped; query ⇒ `summary`; the exact `slice(0,200).trimEnd()+"…"` truncation contract; `full` = byte-identical descriptions; tool list stays at 7 regardless of catalogue size; browsing loads zero bodies; >1024-char descriptions truncated to the spec limit |
| `size-ordering` | S1–S4 | names < summary < full for the same query; ≤ 12 tokens/skill browsing; the discovery journey (names → query → activate) ≤ 25% of a flat full listing; journey needs no reference reads |
| `pagination` | P1–P6 | Explicit limits, default 50-item summary page, `truncated === total > limit`, hints exactly when truncated, `limit > 2000` rejected, root-filter totals |
| `query-relevance` | Q1–Q5 | Exact-name first, name-substring over description-only, case-insensitive matching, filter soundness, root isolation |
| `evidence-ranking` | E1–E6 | Outcome-ranked discovery: success evidence lifts a skill above equal-lexical peers, failure sinks it below every unproven peer (which keep their legacy order), cold start is byte-identical to disabled recording, `evidenceRanked` appears only when evidence contributed, evidence cannot outrank lexical relevance, no per-skill tokens added |
| `activation` | A1–A6 | Full body + preamble, bundle metadata, typed `SKILL_NOT_FOUND`, `ambiguousRoots` on duplicates, root disambiguation, references not inlined on activation |
| `resources-security` | R1–R6 | Correct MIME types, base64 blobs for binaries, `..` traversal and absolute-path URIs rejected without leaking content, missing files error |
| `isolation` | I1–I4 | Fixture roots replace the real inventory entirely, invalid fixtures excluded silently, disabled skills hidden until `includeDisabled`, activation events redirected by `AGENT_EXPERIENCE_DIR` |
| `scale` | L1–L3 | 600-skill catalogue returns complete + uncapped names at ≤ 12 tokens/skill; full tier is ≥ 5× larger (why tiering matters); spawn + index + list < 30s |
| `management-listing` | M1–M6 | Full-listing access: offset paging walks the entire catalogue exactly once, boundary/empty-page semantics, names-tier offset, negative offset rejected, `duplicateRoots` flags duplicated names, paged walk ≈ flat call |
| `maintenance` | V1–V8 | The maintain.cjs contract, run as a real subprocess: dry-run default moves nothing, `--apply` archives the identical loser and keeps the winner, diverged duplicates stay for a human, stale/missing audit refused with exit 2, ever-invoked skills never archived, dormant tiers need `--apply --include-dormant`, receipt written with from/to paths, the archive is restorable (a moved-back dir re-detects as a duplicate) |
| `resurfacing` | H1–H10 | The action-time loop's contract against the real suggest hook: fires on 3+ term matches, silent on short/weak prompts, max 2 suggestions, per-skill cooldown surfaces the NEXT candidate then goes silent, disable flag, never blocks on bad input, the closed chain suggest → query → activate → body loaded, transitive reference chains (guide → advanced) counted hop by hop, and usage depth — activation with unread references stays resurface-eligible, reference-only activity never counts as use |
| `real-inventory` (`--real`) | X1–X6 | Read-only spot checks of the same invariants plus the journey ratio and a full offset-page walk against your live inventory |

## Baseline (post-truncation-fix, fixture mode)

**74/74 — no known issues.**

| Measurement | Value |
|---|---:|
| names tier, 611-skill fixture catalogue | 2,054 tok (3.4 tok/skill) |
| discovery journey (names → query → activate) | 2,412 tok |
| flat full listing of the same catalogue | 61,405 tok — journey is **3.9%** |
| scale root, 600 skills | names 2,007 tok vs full 60,421 tok (**30×**) |
| spawn + initialize + index + list 600 skills | ~200ms |
| real inventory (268 skills, `--real`) | 5.3 tok/skill; journey 2,675 tok vs flat 30,206 tok (**8.9%**) |

## Resurfacing loop and prune — use skills better, spend fewer tokens

The product loop this repo exists for: **action → check → activate → load**,
with prune as the terminal stage. Two runners exercise it against real data:

```bash
bun run resurface    # replay the audit's unactivated candidates through the
                     # real suggest hook, then query → activate → load via MCP
bun run prune        # dry-run prune plan (tiers below)
bun run prune:apply  # execute tier 1 only; add --include-dormant for tiers 2+3
```

`resurface.mjs` synthesizes the triggering prompt from each candidate's
matchedTerms (real prompt↔description vocabulary), runs the actual
`hooks/suggest.mjs` with isolated cooldown state, then performs the model's
half against the real server: `skills_list({query})` → `activate_skill` →
**follow the reference chain**. References load transitively — a guide points
at an advanced doc, that at a script — and every hop is read through `skill://`
and counted in the ledger, because that is what "using a skill" really costs.

**Usage depth matters**: activation alone is *partial* use. A skill counts as
fully used only when its body was activated AND every bundled reference has
been followed (cumulative across chances). Partially-used skills re-enter the
next replay's pool as continuations (↻) — their unread references deserve
chances too — and reference-only activity never counts as use (the audit's
transcript scan only counts `Skill`/`activate_skill` calls, never `skill://`
reads, so touching a reference never retires a skill).

Machine baseline: **25/25 top candidates surfaced → found → activated**, hook
~27ms; 50,710 tokens of bodies + 42 chained references for 74,223 more =
**124,933 total** (references are 59% of the true cost); 8 skills reached
full use, 17 remain eligible with 1–15 references apiece unread — and still
only when the model acts, vs the audit's 22,699-token flat listing on every
request.

`prune.mjs` turns the loop's failures into deletions, in tiers of increasing
certainty — and refuses to run on a stale audit or prune anything the audit
saw invoked:

1. **Duplicate copies** — byte-identical bodies probed per root; resolution
   keeps the winner, the rest are unreachable dead weight. Zero-risk.
2. **Hard dormant** — never invoked AND no prompt overlap. Needs
   `--include-dormant`.
3. **Resurface-rejected** — given chances past `--grace-days` (default 14)
   and never FULLY used: activation alone doesn't retire a skill while
   bundled references remain unread. Needs `--include-dormant`.

Machine dry-run: 37 duplicated names / 1.38MB reclaimable in tier 1, one
hard-dormant skill (jupyter-to-marimo) in tier 2, tier 3 empty until the
resurface log matures past the grace window. Deletion is destructive and
unversioned — dry-run is the default, and every applied run writes a receipt
to `report/prune-receipt.json`.

## Fixed by this suite

- **Full-listing access (offset paging + duplicateRoots).** The suite's
  original scope was task-time discovery; extending it to *management* exposed
  that `skills_list` could only ever return the first `limit` items — past
  2,000 skills the description-bearing tiers were unreachable. Added an
  `offset` parameter (both tiers, range hints in `truncated` responses) and a
  `duplicateRoots` field on summary/full entries flagging names that exist in
  several roots (first-match-wins makes the later copies unreachable). Fixed
  in `src/tools/skills-list.ts` + `src/schema.ts` and mirrored into the
  mcp-server bundle; covered by the `management-listing` suite and X6.
- **T9 — descriptions over 1024 chars.** The original baseline (42/43) caught
  `parseSkillMd`'s `description.length > 1024` branch checking the length but
  doing nothing, despite the code comment documenting "truncate rather than
  reject". Fixed in `src/parse.ts` (source tree) and mirrored into both
  shipped bundles: over-length descriptions are now truncated to
  `slice(0,1023).trimEnd() + "…"` (≤1024 chars, same convention as the
  summary tier) instead of passing through raw. No skill is rejected or
  hidden; the discovery list stays bounded. Verified against the live
  inventory: 0 of 490 parsed descriptions exceed 1024 chars, so real
  catalogues are unaffected. Covered by unit tests in the source tree
  (`tests/parse.test.ts`) and by T9 here.

## Adding criteria

Keep them binary and objective — one concept each, assertable from the
protocol response. Derive expectations from the fixture manifest (never
hardcode counts), and if a criterion encodes an unfixed server quirk, return
`known: "<context>"` from the check so it's reported without failing CI.
