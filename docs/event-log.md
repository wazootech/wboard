# Event log: canonical form and hashing

The per-org append-only log (#195) hashes every event the same way, so an export can be verified offline. The code is
in `src/core/log/`: `enums.ts` and `types.ts` (the envelope), `canonical.ts`, `hash.ts`, and `verify.ts`.

- **Canonical form.** RFC 8785 JSON: keys sorted by UTF-16 code unit, no whitespace, UTF-8. The envelope holds only
  strings, integers, booleans, null, arrays, and objects; a float is refused.
- **Algorithm.** SHA-256, as lower-case hex.
- **`event_hash`** is SHA-256 over the canonical form of one object holding these v1 keys, and no others:
  `schema_version`, `org`, `seq`, `id`, `run_seq`, `recorded_at`, `kind`, `terminal_code`, `failure_reason`, `activity`,
  `definition_hash`, `detail`, `content_hashes`, `sensitive_digest`, `prev_hash`, `actor` (`kind`, `profile_id`,
  `agent_profile_id`), and `subject` (`work_item`, `run_id`, `attempt_id`, `delegation_id`, `message_id`, `verdict_id`,
  `checkpoint_id`, `target_run_id`, `supersedes_seq`). `event_hash`, `observed_at`, and `sensitive` are left out. A null
  field is hashed as `null`, and any extra key an event carries is hashed too. An unknown `kind`, `terminal_code`,
  `failure_reason`, or `activity` hashes as the string it was stored as; a reader's `{ "unknown": "<string>" }` wrapper
  is accepted only for a string it does not know, and any other wrapper is a break.
- **`prev_hash`.** Event 1 has SHA-256 of `"wboard-log-v1 genesis " + org`. Event n has the `event_hash` of event n-1.
- **`sensitive_digest`** is HMAC-SHA-256 keyed by a per-event 32-byte salt over the canonical form of `sensitive`. The
  salt is stored beside the sensitive fields and never in the log, so redacting them leaves the chain intact.
- **Message body.** HMAC-SHA-256 keyed by a per-message 32-byte salt over the UTF-8 body. The salt stays beside the body.
- **Verification.** `verifyRange(events, anchorPrevHash)` recomputes each `event_hash` and checks each `prev_hash` link
  and the sequence, and returns the first broken `seq`, with a reason: `sequence` (the `seq` that was expected, so a
  removed event reports its own number), `prev_hash`, `event_hash`, or `malformed` (an event that cannot be hashed).
  It never throws on its input.
