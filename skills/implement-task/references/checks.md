### Select checks for the current issue

Prefer an explicit `checks` array with the smallest meaningful verification plan
for this issue. During its design pass, identify the affected behavior, relevant
tests, exact executable/argument arrays and expected coverage; retain that plan in
its design verification record. Inspect the repository's test runner and existing
scripts rather than guessing filters. Use test-name, file, package, module or target
filters as supported. For example, a Rust crate change may use
`["cargo", "test", "-p", "affected-crate", "regression_name"]`; a Node test change
may use `["node", "--test", "tests/affected.test.mjs"]`. Include a scoped build,
type check or lint check when it establishes relevant correctness.
**Checks must be read-only.** Review accepts check evidence for exactly one source snapshot, so a check that
rewrites files blocks the run (`CHECK_MODIFIED_SOURCE`). Use the non-modifying form: `cargo fmt --check`, not
`cargo fmt`, and not a chain such as `cargo fmt && cargo fmt --check`, whose first half still rewrites files;
`prettier --check`, not `--write`; no `--fix`, `--write` or auto-format flags. Formatting is applied
through executor operations (or by the user), then verified with the `--check` form.
Scope lint, formatter and type checks to the files this issue creates or changes
(`prettier --check <files>`, `eslint <files>`, `ruff check <files>`, `cargo fmt --check -- <files>`)
rather than the whole project, so a problem in a file the change set never touched cannot block the
checkpoint. Use the project-wide form only when the tool cannot take paths or the issue's design says
the whole project is the contract. See "Pre-existing failures" below.
If a tool's exit code does not establish success, set that named check's optional
`successCondition` to an explicit executable/argv array that examines the full
output path or other state. Its exit 0 advances Conductor. Do not add generic
text matching to Cargo build/test when their exit status already expresses
failure; use a tool-specific condition for cases such as a zero-test run.

Leaf issues run targeted regressions; intermediate parents run scoped integration
checks for their immediate children and interfaces. Exclude the full repository or
workspace test command from these nodes' `checks` whenever targeted coverage is
available. Do not append an unfiltered full-suite command as a default safety check.
If the runner cannot select the necessary tests, explain and retain why the broader
command is needed; never substitute an irrelevant passing check or omit required
coverage merely to keep commands narrow. Inspect output to prove the selected tests
actually ran, including correct handling of filters matching no tests.

A first attempt that includes a bare full-suite command (a plain `cargo test`,
`npm test`, `pytest`, `go test ./...`, `dotnet test`, `node --test`, `vitest`,
`jest` or `mocha`) is rejected with `BROAD_CHECK_UNJUSTIFIED` before any source
operation. Narrow it with a test name, file, package or filter. If the runner truly
cannot select the needed tests, name the check in `broadCheckJustifications:
[{check, reason}]` and record the same reason in the issue's design verification
record. Continuations inherit the retained plan and are not re-checked.

Reserve the full test suite for the final root/feature verification through
`run_feature_checks` after required issue checkpoints. The root's implementation
attempt may use focused integration checks; the final gate supplies full-project
build/test commands and runs them mechanically, with no whole-feature agent review.
Avoid duplicating that expensive suite across each issue or parent. If a final check
fails and creates corrective issues, use targeted checks for those issues, then rerun
the full final gate.

### Pre-existing failures

A failing check blocks the checkpoint only when this implementation loop could have caused it.
Before correcting a failed check, classify it:

1. List the change set (`git diff --name-only <baseRef>` plus untracked files) and read the
   failure output. A failure that names a changed file, or is a test whose subject you changed
   (even from an untouched test file), is **introduced**: fix it as usual.
2. Require evidence that the same check failed identically at `baseRef`.
   Use an authorized baseline comparison or ask the operator for that evidence.
   Never run checks directly, create external worktrees or disturb the checkout.
3. For a pre-existing failure, do not fix unrelated files (that expands the change set and
   Review will flag it). Supply a `repair_check` update that scopes the command to the changed
   files, keeping the check's name, order and success condition, and put the proof in `reason`:
   the failing files, the baseline commit and that the same output reproduced there. Review
   receives this reason. Keep original coverage for the changed files; do not drop a test the
   change set could affect.
4. If the tool cannot be scoped to files (a project-wide test run, say) and the failure is
   pre-existing and test-only, narrow it with the runner's own exclusion (`--skip`, `--deselect`,
   `-k "not ..."`), naming exactly the baseline-failing tests in the reason.
5. When baseline proof is unavailable or ambiguous, treat the failure as introduced.

Record every pre-existing failure you scoped around in the issue's design verification record so
`feature-delivery` can report it. This never permits weakening a check to hide a failure the
change introduced.

The selected ordered plan stays fixed within a correction epoch. For an invocation
error, or to scope a check away from a proven pre-existing failure (see above), use a structured
`repair_check` update, preserving names, order, success conditions and coverage of the changed files. Never silently weaken a plan; changed
verification contracts require Design recovery retaining criteria, history and count.
