## Supported input

A JSON document has one top-level `operations` array. Operations run in order and affect the working tree only; they do not stage or commit changes.

Use `edit_file` for exact-text changes to an existing file:

```json
{
  "operations": [
    {
      "type": "edit_file",
      "path": "src/example.rs",
      "edits": [
        {"oldText": "let old = 1;", "newText": "let new = 2;"},
        {"oldText": "fn old_name()", "newText": "fn new_name()"}
      ]
    }
  ]
}
```

Supported operations (field names and shapes are significant):

| Type | Fields | Semantics |
|---|---|---|
| `edit_file` | `path`, `edits: [{oldText, newText}]` | Apply literal exact-text replacements to an existing regular UTF-8 file |
| `create_file` | `path`, `content` | Create a new UTF-8 file; fails if it exists |
| `replace_file` | `path`, `expected_sha256`, `content` | Replace only if the existing file matches the verified lowercase SHA-256 |
| `delete_file` | `path` | Delete an existing file |
| `move_file` | `from`, `to` | Move a file; destination must not exist |
| `create_directory` | `path` | Create a directory; parent must exist |
| `delete_directory` | `path` | Remove an empty directory |
| `move_directory` | `from`, `to` | Move a directory; destination must not exist |

For `edit_file`, `edits` must be non-empty. Every `oldText` must be non-empty and occur exactly once in the file contents at the start of that operation; overlapping occurrences also make a match ambiguous (`aa` in `aaa` is ambiguous). All edits resolve against that same snapshot, after any earlier operations. Intersecting ranges are rejected; adjacent ranges are allowed, and input order does not affect the result. Replacements are literal: whitespace, Unicode, case, and line endings are not normalized. Empty `newText` deletes the matched text; identical replacements are valid.

The target must already exist as a regular UTF-8 file. Decoding is strict UTF-8; valid BOMs, NUL characters, and mixed line endings are accepted and untouched content is preserved. All edits are validated and assembled before the file is written once, preserving permissions. Validation or decoding failures leave the file unchanged; an OS truncation/write failure may still leave partial changes. `edit_file` never creates a file.

The `patch` operation has been removed, with no fallback. Never emit `patch` or unified-diff source fields: a `patch` anywhere in the input is rejected during parsing before any operation executes. Use `replace_file` for hash-guarded whole-file replacement and the dedicated create/delete/move operations for structural changes.
