Closes #295. Slice 6 (F) of #191.

- `claimed` also appends `attempt_started` in the same transaction; a run's end also appends `attempt_completed` or `attempt_failed` with the run's terminal code and failure reason. All three carry the attempt ID; other events keep a null one.
- `DelegationGuard` returns the delegation's effective bits; `reserveStart` stores them on the first attempt as `started.ceiling` and `started.effective` (via `withBits` in `attempt.ts`). A legacy run has none.
- Docs: `docs/event-log.md` lists the three kinds and the no-backfill note.

**Divergence from the issue:** the `attempt_started` detail key is `start_reason`, not `reason`, because the log refuses any detail key named `reason` (`BODY_KEYS`).

No stored names change. Downstream dependents: none (log events only). Not observed: a deployed run; `bun run ci` passes locally.

Merging this: normal worker deploy, no extra risk.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
