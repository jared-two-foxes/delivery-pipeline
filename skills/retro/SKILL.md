---
name: retro
description: >
  Retrospective on a feature delivery: finds where the environment (checks, design contracts,
  review guidance, steering files, tooling, information access) made the agent slow or wrong,
  and proposes ranked, evidence-backed fixes. Read-only; changes nothing.
disable-model-invocation: true
---

# Retro

The user wants a **retrospective**. Find the places where this repository's environment made
delivery slower or let a mistake through, then propose the smallest durable fix for each. A
retro **proposes**; it never edits, never reruns checks, and never calls a write operation.

## Choose the feature

1. If the user names a feature, use it.
2. Otherwise call `scaffold_tasks` with operation `list` and use the feature in progress, or
   the most recent one if none is in progress.
3. With no feature in the repository, run the retro on the current session transcript and say
   that the evidence is weaker.

## Gather evidence through the pipeline's read-only tools

Read Scaffold state only through its tools, never by opening `.scaffold/` files: the
architecture makes Scaffold the only state owner. Use only these reads:

- `scaffold_tasks` `summary` (feature): coverage, phases, blocked and failed issues.
- `scaffold_tasks` `issue` (per issue): design, checks, attempts and recorded failures. Read
  every issue that has a failure, was blocked, or needed more than one attempt.
- `scaffold_tasks` `requirements`: which requirements stayed unmapped or were corrected later.
- `inspect_issue_attempt`: the receipt of a failed or repeated attempt, for its failure
  `code`, `stage`, `owner` and evidence.
- `inspect_feature_validation`: the final checks and what they reported.
- `inspect_feature_drift`: only if the history shows rebases, foreign commits or suspensions.
- `~/.delivery-pipeline/review-telemetry.jsonl`, read with Read, if it exists: review outcome
  by model and change size. `REVIEW_TELEMETRY=off` means it was not written, so say so.
- The session transcript: only to explain one specific mistake the tools cannot show.

Cite every finding by issue id, attempt id, failure code or telemetry line. Do not restate
remedies from the failure table: the `next` text in each failure is the single source for that.

The guard blocks `Edit`, `Write`, most shell commands and direct `scaffold`, `executor`,
`review-cli` and `conductor` calls while a delivery is active. Stay within these reads; do not
run builds, tests or the CLIs to check a hypothesis.

## Classify each finding

Name the environment layer that should have prevented or shortened the problem:

| Layer | Symptom in the evidence | Where the fix goes |
|---|---|---|
| **Pipeline defect** | `owner: bug`, `PROTOCOL_MISMATCH`, `INTERNAL_ERROR`, or a tool that returned an inconsistent state | A bug for the pipeline's maintainers. Not a steering fix. |
| **Decision for the user** | `owner: user`, a scope or requirement question the agent could not settle | Report the decision needed. Do not propose a fix. |
| **Design contract gap** | An issue's design lacked a precondition, postcondition or edge case that the attempts later hit | The issue design, via `/skill:design`. Name the missing contract line. |
| **Missing check** | A mistake a lint, type, test or CI job could have caught; or a configured check that is unwired or broken | A deterministic check in the repo's own tooling, added to the issue's `checks` where it belongs. Read the repo's check scripts and CI first. |
| **Review gap** | The independent review passed something a rule should have caught | A **mechanical** rule becomes a check, not a review rule. Only a **judgement** call goes into review guidance. |
| **Steering gap** | The agent did not know a convention, or an `AGENTS.md` instruction is ignored, too long or stale | The nearest `AGENTS.md` in the cascade. The reviewer reads the same files, so one fix serves both. Keep them to navigation pointers and short rules. |
| **Navigation** | Many reads or searches to find the right file, or a hidden dependency between files | A pointer in the nearest `AGENTS.md`, or a link to the doc that already holds it. |
| **Information access** | A fact the agent needed was not available: a service's output, a log, a dev server | Expose it to the agent: retain the output or make it readable. |
| **Tool friction** | Denied commands, repeated retries, or a costly call where a read-only tool would do | Use the right tool, or a narrower one. Report a guard that blocks a legitimate read-only check as a finding for the maintainers. |

## Rank and present

Rank by impact on delivery: pipeline defects and repeated failures first, then findings that
cost the most attempts. Present a table with these columns:

| # | Layer | Evidence | Proposed change | Where it goes | Who applies it |

Then list:

- **Not verified:** anything you could not check, such as a missing telemetry file or an
  unrecognised record.
- **Not a problem:** patterns you looked at and ruled out, when that helps the user trust the
  list.

If the evidence shows no real problem, say that plainly. Do not invent findings to fill the
table.

## After the retro

- Changes to `AGENTS.md`, checks and source go to the user. Steering files cannot be written
  while a guarded delivery is active, so apply them after the delivery ends, or let the user
  choose.
- A design-contract gap is a change to an issue, so it goes through `/skill:design`, not a
  direct edit.
- Keep the retro itself out of the repo unless the user asks for a file.

---

Inspired by the `retro` skill in [mattpocock/skills](https://github.com/mattpocock/skills)
(MIT License, Copyright (c) 2026 Matt Pocock). This version is rebuilt around the delivery
pipeline's own state and tools and shares no text with the original.
