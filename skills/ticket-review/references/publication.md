## 4. Decide placement

For each finding:

- **Inline** when it has a `path` and `line` and that line is part of the PR diff
  (an added or changed line, or unchanged context shown in the diff hunk on the head
  side). Check against the PR's file patches from `pull_request_read`.
- **Summary only** when it has no path/line, the path is not in the PR, the line is
  not in a diff hunk, it is about something missing (an absent behaviour or test with
  no line to anchor it), or the finding is about the criterion as a whole.

Inline comments are for specific, actionable code points. Do not scatter a criterion-level
conclusion across many lines.

## 5. Publish

Publishing writes to the pull request, which is outward-facing. If the user asked for
the review to be posted (this skill's purpose), proceed; if they asked only to
"look at" or "assess" the PR, show the planned comments and ask first.

### Idempotency

Begin every comment this skill posts with a hidden marker:
`<!-- ticket-review ticket=<ID> head=<short-sha> -->`.
Before posting, list the PR's existing reviews and comments with `pull_request_read`. If a
prior run for the same ticket and head SHA exists, report it and ask whether to
post again rather than duplicating comments. A prior run on an older head SHA is fine;
say in the summary that earlier comments may be outdated. Do not edit or delete other
people's comments.

### Inline comments (one review)

1. Create a pending review with `pull_request_review_write` (method `create`), pinned to
   the head SHA.
2. For each inline finding, `add_comment_to_pending_review` on the file and line (use the
   RIGHT side for head code). Comment body:

   ```
   <!-- ticket-review ticket=SA-585 head=abc1234 -->
   **[AC2] Medium, blocking**: <message>

   **Suggestion:** <recommendation>
   ```

   Mark each as blocking or suggestion; name the criterion id(s); keep it to the point.
3. Submit with `pull_request_review_write` (method `submit_pending`), event `COMMENT`.
   Never submit `APPROVE`; never `REQUEST_CHANGES` unless the user explicitly asks. The
   review body is one line pointing at the summary comment, since the summary is posted next.
   (This skill does not approve or merge.)

If the review has no inline findings, skip this step.

### Summary comment

After the review is submitted, read it back (`pull_request_read` for the review's
comments) to get each inline comment's URL, then post one summary with `add_issue_comment`:

```
<!-- ticket-review ticket=SA-585 head=abc1234 -->
## Review against SA-585

Reviewed `<merge-base-short>..<head-short>` against <N> criteria from <ticket URL>.

| Criterion | Result | Findings |
|---|---|---|
| AC1: <short text> | ✅ No blocking concern | none |
| AC2: <short text> | ❌ Changes requested | 2 inline ([1](url), [2](url)), 1 below |
| AC3: <short text> | ⚠️ Not assessed (INDETERMINATE: <reason>) | n/a |

### Findings without an inline location
- **[AC2] High, blocking**: <message>. <recommendation>
- **[AC3] Low, suggestion**: <message>

### Notes
- Semantic review only: it does not show that tests pass.
- <discarded findings, outdated earlier review, criteria that could not be assessed, etc.>
```

Rules for the summary:

- Every criterion appears exactly once with an honest result. Blocking findings are listed
  before suggestions.
- Each inline comment is referenced by link; every finding that was **not** inline is
  written out in full here. Nothing found may be dropped.
- If inline comments could not be posted (e.g. a line rejected by GitHub), move that
  finding to the "without an inline location" section and say so.
- Add any attribution footer the host environment requires for agent-posted GitHub
  comments, to the summary and to each inline comment.
