## Load the source and reconcile existing state

For a Linear identifier, fetch the ticket with a read-only Linear integration (Pi provides
`linear_get_ticket`; otherwise use a configured Linear MCP server's issue-read tool). If none is
available, ask the user to paste the ticket contents. Do not create, modify or close any Linear
issues. Capture its identifier,
URL, title, full description, acceptance criteria and relevant constraints
verbatim in the original feature context. Preserve the ticket as source material:
do not invent requirements, silently discard constraints or treat Linear status as
authorization to modify code. Derive a concise engineering objective and extract the
feature **requirements** as `[{id, text, source}]`: use the stable ids the source already
gives (a checklist label such as `SA-585.AC1`, or the identifier plus a short stable slug
such as `SA-585.scope-guard`), the text as the source states it, and the ticket item as
`source`. For user-supplied requirements, agree ids with the user and use `source: "user"`.
Ids are never list positions; add, split or drop requirements by id and never renumber.
Explicitly report important ambiguity.

Inspect the current Git repository root, full baseline commit, feature branch,
working-tree/index status and repository-specific instructions. Verify the Linear
ticket belongs to this repository; do not infer a repository from its identifier.
Use a stable feature ID from the ticket identifier (for example `SA-585`) unless
an existing mapping is already established. Store the source reference in the
immutable feature context and use `origin: {kind:"ticket", reference:"SA-585"}`
on any additional ticket-derived issues; the Scaffold root is created automatically
by `init`. Preserve the original baseline/branch binding.

**Before creating anything**, query `scaffold_tasks summary` (and scoped `issue`
when applicable) for that feature ID. If it already exists, verify the source
identifier, original approved direction, design reference, repository, baseline,
branch, status and any current attempt/checkpoint receipts. Reuse the existing
feature and resume only its unfinished design phase when compatible. Never call
`init` again to overwrite, rebase, or conceal a mismatch. If the ticket changed
after the immutable design context was captured, report the delta and use the
explicit feature-amendment/design recovery procedure where permitted; do not
silently mutate original criteria or treat a new Linear revision as an approval.
Do not start a replacement feature or reset attempt history on errors.

## Discover the source requirements and record the direction

Inspect the actual repository, existing source, relevant tests, interfaces, Git
branch/status and local instructions. Establish the ticket objective, acceptance
criteria, boundaries, important interfaces, constraints and proposed approach.
Ask the user only when a choice that affects their objectives, public behaviour,
compatibility, cost or scope cannot be inferred from the source; otherwise decide and
carry on. Do not design every private detail up front.

### Constraints and gates must come from the source

Record the ticket's own requirements as stated; do not strengthen them. In particular,
do not turn a ticket's stated dependency or ordering ("depends on SA-588") into a stricter
gate of your own, such as a retained local receipt, a validation result or an approval, and
do not record such a gate as a feature or issue constraint or in a design. Record the
dependency as the ticket states it (a Scaffold dependency edge where one exists in this
graph, otherwise plain context) and treat the stricter question as a delta to raise.

If you believe an extra constraint, prerequisite or gate is genuinely needed, do not put it
in the ticket-derived constraints. List it in the final presentation under the heading
**Agent-added constraints (not in the ticket)**, with the reason. If the user has not
seen it, it is not an approved constraint. When you later find that a blocker is an
obligation you added yourself, say so and ask the user to override it with
`approve_delivery_amendment` rather than stopping.
