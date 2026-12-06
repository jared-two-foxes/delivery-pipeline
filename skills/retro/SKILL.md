---
name: retro
description: >
  Retrospective on a Scaffold feature delivery (or, if none, the current session): reads the
  feature's ledger and review telemetry, then suggests ranked improvements to the agent's
  environment (navigation, automated checks, review rules, steering files, tooling). Read-only.
disable-model-invocation: true
---

# Retro

The user has asked for a **retrospective**. You suggest improvements to the coding agent's
**environment** so future runs go better. You change nothing: you read evidence and present
ranked candidates.

## Scope

1. If the user names a feature or session, use that.
2. Otherwise use the most recent feature delivery: find `.scaffold/features/*/ledger.jsonl`
   with Glob, and pick the newest by modification time.
3. If there is no delivery in the repository, use the current session. Read the session
   transcript only as a fallback, or to explain one specific mistake.

## Gather evidence (read-only)

The guard denies `Edit`, `Write` and most shell commands, and every direct `scaffold`,
`executor`, `review-cli` or `conductor` call, while a delivery is active. Use **Read** and
**Grep** only. Do not run builds, tests or the delivery CLIs to gather evidence.

- **Ledger** (`.scaffold/features/<feature>.<instance>/ledger.jsonl`, one JSON object per line):
  - `failure-record` entries. Each carries a failure object with `code`, `stage`, `owner`
    (`agent`, `user` or `bug`), `message` and `next`. Grep for `"failure-record"`, then read
    the matching lines.
  - `attempt-record` entries, to count attempts per issue and see which ones needed several.
  - `checkpoint-record` and `validation-*` entries, to see what was checkpointed and what
    failed validation.
  - If the entry shape differs from this, say so and quote one entry. Do not guess fields.
- **Review telemetry** (`~/.delivery-pipeline/review-telemetry.jsonl`, if it exists): outcome,
  model and size per review. `REVIEW_TELEMETRY=off` means none was written. Say so rather than
  inferring a result.
- **Artifacts** under the feature directory, only where a failure record points at one.

Record each line you rely on (ledger sequence or line number, telemetry line) so every
candidate can be checked.

## Classify

Sort each finding first by who has to act, using the failure `owner`:

- **Pipeline defect** (`owner: bug`, or codes such as `PROTOCOL_MISMATCH` or `INTERNAL_ERROR`):
  report it as a defect for the pipeline's maintainers. It is not a steering fix.
- **Decision for the user** (`owner: user`): report what needs deciding. Do not suggest a fix.
- **Agent-fixable** (`owner: agent`, or no failure at all): assign one of the categories below.

Categories:

- **Navigation**: did the agent struggle to find the right files, or to find hidden
  dependencies between them? A navigation pointer may help. *Use when* an issue took many
  attempts while the agent searched for information.
- **Automated checks**: could a lint, type, test or filesystem check have caught a mistake?
  Read the repo's own check scripts and CI first, so an existing check that is unwired or
  broken is the finding, not a new one. A repo with no guardrail at all is itself a finding.
  *Use when* the agent made a mistake a check could have caught.
- **Review rules**: should the independent review be given a new rule, or should an existing
  one be removed or clarified? Classify the violation first. A **mechanical** violation (a
  fixed syntactic pattern, a banned API, an import shape, a file-location rule) needs a
  deterministic check, such as a lint rule or a CI job, not a review rule. Reserve review
  rules for **judgement calls** that no check could make. *Use when* review missed a mistake
  that a check could not have caught.
- **Steering files**: are instructions in `AGENTS.md` or `CLAUDE.md` (repo or user scope)
  better as checks, or are they unused? Those files should hold only navigation pointers.
  *Use when* a steering file is long, or the same instruction keeps being ignored.
- **Tool economy**: did a tool call cost a lot of context or time, and could it be narrowed?
  *Use when* one call dominated the evidence.
- **No-ops**: do any steering instructions change nothing the agent does? *Use when* the
  steering files are long.
- **Information access**: was a fact the agent needed unavailable to it, such as a log or a
  service's output? *Use when* a failure came from missing information.

## Rank and present

Order by severity: repeated failures and pipeline defects first, then the candidates that cost
the most attempts or time. For each candidate give:

1. **Evidence**: the ledger sequence numbers, telemetry lines or transcript lines it rests on.
2. **Category** and the **proposed change**, in one or two sentences.
3. **Who applies it**: a pipeline defect goes to the maintainers. A steering or check change
   goes to the user, to apply after the delivery ends. Memory files cannot be written while a
   guarded delivery is active.

Finish by stating what you could not verify, such as a missing telemetry file or an entry
shape you did not recognise. If the evidence shows no real problem, say so. Do not invent
candidates to fill the list.

## Reference

Every change goes through two stages: **implementation**, which has the most context pressure
because it explores, writes code and debugs, and **review**, which receives a diff and needs
little exploration. So the review should enforce coding standards, and the implementer should
not carry them. Keep steering files short. Put detail in referenced docs, and prefer a check
over a sentence of instruction whenever a check can express the rule.

---

Adapted from the `retro` skill in [mattpocock/skills](https://github.com/mattpocock/skills)
(MIT License, Copyright (c) 2026 Matt Pocock). The delivery-specific evidence sources and
classification are this repository's own.
