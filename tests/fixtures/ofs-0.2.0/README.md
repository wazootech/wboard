Schemas vendored from warpdotdev/open-factory-spec at commit b1eb020 (SPEC.md v0.2.0), MIT licensed, with three edits:

- Every `description` was removed.
- `$id` was added so `ajv` can resolve `common.schema.json` references.
- The `blueprint` definition is abridged, because wboard refuses every blueprint before reading its shape.

Tests check the hand-written parser in `src/factory/` against them with `ajv`.
