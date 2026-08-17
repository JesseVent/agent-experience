---
name: skill-rewrite
description: Rewrite the frontmatter descriptions of skills the audit flagged as undiscoverable — too short, no overlap with real prompts, or no trigger vocabulary. Use when the user asks to fix, rewrite, or improve skill descriptions after a skill audit; wants dormant skills made findable; or asks why a skill never triggers and the audit says its description cannot match. Backs up every original and writes a receipt; never touches bodies, names, or skills that already fire.
---

# Rewrite undiscoverable skill descriptions

The audit's central finding is a discovery failure: skills don't fire because
their descriptions cannot match the words users actually type. The description
is the entire discovery surface — `skills_list` matches on it, the suggest hook
matches on it, nothing else about the skill is visible at selection time.

This skill is the fix half of that finding. It rewrites descriptions for skills
the audit flagged, using the user's real vocabulary as the source of trigger
words.

## What a description must do

- Say **when to use the skill**, not what it is. "Use when the user asks to X,
  mentions Y, or is doing Z" gives a selector something to match; "Expert in X"
  gives it nothing.
- Use the words the user actually types. The audit's `matchedTerms` fields are
  those words, harvested from real prompts — they are the ground truth for
  trigger vocabulary, not guesses.
- Be concrete about scope in one to three sentences. Under 1024 characters
  (the spec limit — longer descriptions are truncated, and the tail is lost).

## Process

1. **Read the flags.** Run or read the audit report
   (`node "${CLAUDE_PLUGIN_ROOT}/scripts/audit.cjs" --out ~/.agents/experience`,
   then read `audit.json`). Collect `descriptionIssues`:
   - `too_short` — cannot carry trigger vocabulary at all.
   - `no_prompt_overlap` — no term from this description has ever appeared in
     a prompt. It describes work the user does not do, or uses words they
     never type.
   - `no_trigger_vocabulary` — only generic overlap; nothing distinctive.
2. **Study each flagged skill.** Open its SKILL.md and bundle. A rewrite needs
   to be true to what the skill actually does — a discoverable description of
   the wrong behavior is worse than the original.
3. **Draft replacements.** For each skill, propose a new description whose
   trigger phrases come from the report's `matchedTerms` and the user's recent
   requests in this conversation. Show before/after to the user in one batch.
4. **Apply only after confirmation.** For each approved rewrite:
   - Copy the original to `SKILL.md.bak` beside it (never overwrite an
     existing `.bak` — the first backup is the true original).
   - Rewrite the `description:` line in the frontmatter. Change nothing else:
     not the name, not the body, not other frontmatter fields.
   - Append an entry to `~/.agents/experience/rewrite-receipt.json` (an array):
     `{ "name", "root", "issue", "from", "to", "date" }`.

## Hard rules

- Never rewrite a skill the audit shows as invoked — it fires; leave it.
- Never rewrite `disable-model-invocation` skills — they are invisible by
  design; that is an enable/disable decision, not a wording one.
- Change the description line only. If a skill needs deeper surgery, say so
  and stop — that is a different job.
- A rewrite is a hypothesis, not a fix. Suggest re-running the audit after a
  few weeks of real sessions: the proof that a rewrite worked is the skill
  starting to fire, not the new wording reading better.
