---
name: executor
description: Use when preparing a deterministic change set for the standalone executor CLI. Explains the current operations JSON format, safety constraints, and how to hand it off without applying changes.
---

# Executor — Prepare Change Operations

Prepare complete operations for one issue. Use the [operation schema and example](references/operations.md)
when constructing input. Only native delivery tools may execute the plan.
Operations run in order without staging or committing. Failure may leave earlier
changes in place. Inspect the current tree before proposing a correction.

## Authoring rules

1. Inspect the exact current source contents before preparing operations. Never guess `oldText` or file contents.
2. Use `edit_file` for in-place text changes. Each non-empty `oldText` must be a unique literal in the file at the start of that operation; use a larger anchor if needed. Batch only non-overlapping edits that can all be resolved against the same original contents.
3. Use `replace_file` for hash-guarded whole-file replacement, calculating `expected_sha256` from actual bytes. Use create, delete, move, and directory operations for structural changes. The `patch` operation has been removed; do not emit unified diffs or patch-source files.
   Never reconstruct a long existing file from memory for a small change. Prefer
   a unique `edit_file` anchor to append tests or repair assertions, preserving
   existing imports, signatures and tests. A matching hash only guards the input;
   it does not prove replacement content preserves existing behavior.
4. Represent multi-file changes as explicit operations, one target file per operation. Include the complete JSON; never emit pseudocode, ellipses, or placeholders.
5. Order operations by dependency (create parent directories first; move files before deleting their old parent directories).
6. Keep every path relative to the repository root. Do not target absolute paths, `..`, `.git`, symlinks, or paths outside the repository; executor enforces its repository-boundary and symlink protections.
7. Keep requirements, rationale, architectural decisions, and acceptance criteria **outside** the executor JSON. Executor consumes operations, not a design specification.
8. Produce valid JSON only, without extra schema fields. If a change cannot be represented reliably with supported operations, ask for missing context or propose a smaller coherent slice.
9. Do not claim operations were executed, validated, or successful merely because they were generated.

## Handoff

Offer full operations on request. Use `execute_and_review` for the first attempt
and `continue_execution` for authorized corrections. The adapter invokes Executor.
Never run Executor or Conductor directly. Keep `.scaffold` out of operations.

For partial failures, inspect the current tree and the baseline. Supply just the
remaining changes, including any code that needs restoring. Use
`{"operations":[]}` for verification alone. Follow `implement-task` for receipt
selection, recovery and scope changes.
