---
name: skill-audit
description: Audit an installed Agent Skills inventory against real session history — find skills that never fire, descriptions that never match actual work, duplicate installs across roots, and near-misses where a skill should have triggered but didn't. Use when the user asks to review, prune, clean up, or improve their skills; asks "which of my skills are useless / never used / worth keeping"; asks why a skill never triggers or isn't being picked up; or wants to know whether a new skill is worth installing. Also use before writing a new skill, to check whether one already covers the need.
---

# Skill inventory audit

Most installed skills never run. On the inventory this was built against, 282
skills produced 21 invocations across 250 sessions — and 9 of those were a
mandatory trigger, leaving 12 discretionary uses. That is a **discovery**
failure, not a quality failure, and it is diagnosable from session transcripts
that already exist.

## Run the audit

```bash
# markdown to stdout
node "${CLAUDE_PLUGIN_ROOT}/scripts/audit.cjs"

# write audit.json + audit.md (audit.json also feeds the suggest hook)
node "${CLAUDE_PLUGIN_ROOT}/scripts/audit.cjs" --out ~/.agents/experience
```

Flags: `--json`, `--out <dir>`, `--transcripts <path>`, `--roots a,b`.

Self-contained: no dependencies, no install step, reads only local files. If
`${CLAUDE_PLUGIN_ROOT}` is unset (running outside a hook context), substitute
the plugin's install path.

The script does mechanical recall only — it counts, matches vocabulary, and
always shows the terms behind a match. **Every judgement below is yours.** The
script never decides a skill is dead.

## Reading the report

### Headline
`invocationRate` and `discretionaryInvocations` are the honest numbers. If
discretionary invocations are near zero, no amount of per-skill analysis
matters yet — the problem is that nothing fires at all.

### Invoked
Skills with `mandated: true` were forced by tool instructions, not chosen.
Exclude them before concluding anything about discovery working.

### Near-misses
Unused skills whose description vocabulary overlaps real prompts, ranked by
prevalence × distinctiveness. **A match means the words line up, not that the
skill would have helped.** For each candidate worth considering, open its
SKILL.md and ask:

1. Would this skill actually have helped on that work, or does it just share
   jargon? Shared vocabulary between a GCP skill and a Supabase task is a
   coincidence, not a miss.
2. If it would have helped, why didn't it fire? Usually the description
   describes *what the skill is* rather than *when to use it*. A description
   that opens "Expert in X" gives a selector nothing to match; one that says
   "Use when the user asks to X, mentions Y, or is doing Z" does.
3. Is the trigger vocabulary the words the user actually types? Match the
   report's `matchedTerms` against the description — if the overlap comes only
   from generic words, the distinctive ones are missing.

### Duplicates across roots
Resolution is first-match-wins, so the second copy is unreachable. When
`diverged: true`, the copy being edited may be the one that never loads —
check which root wins before debugging "my edit did nothing".

### Description problems
- `too_short` — cannot carry trigger vocabulary. Rewrite with concrete triggers.
- `no_prompt_overlap` — describes work never done, or describes it in words
  never used. Either delete it or re-describe it in the user's vocabulary.
- `no_trigger_vocabulary` — only generic overlap. Nothing distinctive to fire on.

### Dormant
No invocation and no meaningful overlap. This is the deletion shortlist, not a
deletion list. A skill can be dormant because it is genuinely unneeded, **or**
because its description never had a chance to match. Check which before
suggesting removal — the second case is a fixable description, and deleting it
destroys work.

## Recommending changes

Group findings into three buckets and present them separately:

- **Delete** — dormant, duplicated, or superseded. Say how many and name them;
  do not delete anything without explicit confirmation. When the user confirms,
  prefer archiving over deleting: `node "${CLAUDE_PLUGIN_ROOT}/scripts/maintain.cjs"`
  prints a plan (dry-run by default); `--apply` moves byte-identical duplicate
  copies to `~/.agents/.skill-archive/` and writes a receipt. `--apply
  --include-dormant` also archives the dormant and resurface-rejected tiers.
  Everything archived is restorable by moving the directory back.
- **Rewrite** — would be useful but cannot be found. This is usually the
  largest and most valuable bucket. Propose a concrete replacement description
  with real trigger phrases drawn from the matched terms. The `skill-rewrite`
  skill automates this end to end (backups + receipt).
- **Keep** — invoked, or plausibly needed but not yet triggered.

State the count in each bucket up front. A recommendation to prune 200 skills
needs its reasoning visible, not buried.

## Hard rules

- Never delete or edit a skill without explicit confirmation. Proposing is the
  job; applying is the user's call.
- Never present a keyword match as evidence a skill would have worked.
- Report the numbers as they are. If discovery is failing almost completely,
  say so plainly rather than finding an encouraging framing.
