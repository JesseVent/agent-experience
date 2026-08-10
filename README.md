# agent-experience

A Claude Code plugin that audits your installed Agent Skills against what your
sessions **actually did**.

Most installed skills never run. This finds out which, and why.

## Install

```
/plugin marketplace add JesseVent/agent-experience
/plugin install agent-experience@agent-experience
```

## Why

This started as a skill *performance* tracker: record how each skill did, learn
which ones work. Before building further, the premise got measured against a
real inventory — 277 skills, 140 sessions, 50,023 transcript lines, 9,663 tool
calls:

| | |
|---|---|
| Skills installed | 277 |
| Skills ever invoked | 7 |
| Invocations, total | 14 (0.14% of all tool calls) |
| **Discretionary** invocations | **6** — the rest were mandated by tool instructions |
| Skills installed twice across roots | 38 |

No skill will ever accumulate enough outcomes for a success rate to mean
anything, so the confidence machinery was deleted rather than left to report
"insufficient evidence" forever.

The question the data *does* support is why almost nothing in the inventory is
ever reached. That is a **discovery** problem, not a quality problem — and it is
answerable retroactively, because Claude Code already writes a complete record
of every session. No telemetry required: the transcript is the event log.

## What it does

| Piece | Role |
|---|---|
| `scripts/audit.cjs` | Scans transcripts + skill inventory → `audit.json` / `audit.md` |
| `skills/skill-audit` | Reads the report and does the judgement the script won't |
| `hooks/suggest.mjs` | `UserPromptSubmit` — surfaces a never-used skill matching your prompt |

Ask Claude to *"audit my skills"* and the skill takes it from there, or run it
directly:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/audit.cjs" --out ~/.agents/experience
```

The script has no dependencies and no install step.

## The report

- **Invoked** — with mandated invocations flagged separately, so forced calls
  don't flatter the numbers
- **Near-misses** — unused skills whose vocabulary overlaps real prompts, ranked
  by prevalence × distinctiveness, always showing the matched terms
- **Duplicates across roots** — resolution is first-match-wins, so the second
  copy is unreachable; `diverged: true` means the copy you edit may never load
- **Description problems** — `too_short`, `no_prompt_overlap`,
  `no_trigger_vocabulary`
- **Dormant** — the deletion shortlist, and only a shortlist

Scoring is deliberately mechanical and explainable. **A match means the words
line up, not that the skill would have helped.** The script never decides a
skill is dead; judgement belongs to the skill reading the report, and deletion
belongs to you.

## The hook

Conservative by design — a prompt-path hook that cries wolf is worse than none:

- reads the precomputed `audit.json`; never scans the filesystem (~48ms
  including Node startup)
- fires only on 3+ distinct term matches, on prompts of 25+ characters
- suggests at most 2 skills, phrased as availability rather than instruction
- 6-hour per-skill cooldown, so it cannot nag
- prints nothing and exits 0 on any error — never blocks a prompt

Disable with `AGENT_EXPERIENCE_SUGGEST=0`. It stays silent until you have
generated an `audit.json` with `--out`.

This is the experimental part. The audit is the part that stands on measurement.

## Privacy

Everything runs locally and nothing is transmitted.

Prompt text is read to extract term frequencies and is never retained or
written out. Only counts and normalised terms leave the scanner, and a term
survives only if it already appears in one of your skill descriptions. The
generated `audit.json` contains your skill names and matched terms — it lives
under `~/.agents/experience` and should not be committed to a public repo.

## Development

`scripts/audit.cjs` is a bundle of a TypeScript source tree, produced with:

```bash
esbuild bin/audit.ts --bundle --platform=node --format=cjs --target=node20 \
  --outfile=plugins/agent-experience/scripts/audit.cjs
```

Bundled rather than published as a package so the plugin has no install step and
no dependency resolution at hook time.

## License

MIT
