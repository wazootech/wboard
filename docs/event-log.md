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

## Storage

The store is `src/worker/event-log.ts`, in the org's `PresenceObject` beside `sessions` (the run table; see Stored names), `spend`, and `messages` (#234).

- **Stored names.** The table is still called `sessions` and run IDs start `ws_`, because stored names did not change when
  the registry record became a run.
- **Org.** The log reads its org at each append (the routed header, else the object's own name), so an alarm or socket
  message that wakes an evicted object still chains from the right genesis hash. `append` throws on an empty org.
- **Append.** `EventLog.append(draft)` checks the draft, then in one `transactionSync` reads the tail, sets `seq = tail + 1`,
  chains and hashes (synchronously), and inserts. Called inside a store's own transaction, a throw rolls that write back.
  A restart reads the tail from SQLite, so a sequence is never reused. `run_seq` counts per `run_id`.
- **Append-only.** `EventLog` has no update or delete method. Triggers on `events` refuse both at the database, and
  Miniflare's Durable Object SQLite runs them (checked by hand on 2026-12-17), and CI's `worker:smoke` appends inside store writes there, which proves the nested `transactionSync` and a refused append's rollback. A test also greps `src/` for `UPDATE events`, `DELETE FROM events`, and `REPLACE INTO events`. A
  third trigger refuses an insert over an existing sequence, because `INSERT OR REPLACE` rewrites a row without firing
  the delete trigger. Redaction (`src/worker/redact.ts`) appends `redaction_tombstone_recorded` (naming the event, its field names, and a category) and deletes from `event_sensitive` only; a read then shows `[redacted]` for each named field.
- **Sensitive fields** (`why`, labels, decision, result, evidence) sit in `event_sensitive` with their salt, never in the
  `events` envelope; a read joins them back.
- **Draft check** (`src/core/log/schema.ts`). `append` refuses, before writing, any `detail` key named `body`, `text`,
  `prompt`, `transcript`, `summary`, `note`, or `reason`, any `detail` key off its kind's list (a kind with no list
  carries none), any value that is not its field's type and size: a `detail` value must be a string of 200 characters or fewer, a safe
  integer, a boolean, or null (never nested), and every other string (activity, subject IDs, definition hash, sensitive
  fields, labels) is capped the same way; `terminal_code`, `failure_reason`, and actor kind must be on their lists;
  an actor, and `from` and `to` in a `message_sent`, must be `prof_<uuid>` (or `ws_` for a run); `payer` is `org` or
  `personal`; each content hash is exactly a `message_body` HMAC-SHA-256 of 64 hex digits; and any key the envelope does not
  name. `why` is capped at 200 characters and is **metadata-visible**: anyone who can read events
  sees it, so it never holds a body. Heartbeats, lease renewals, and usage readings have no kind, so they cannot be
  appended.
- **Stats.** `GET /internal/events/stats` (Worker-only) returns `{ count, last24h, databaseSize }`. It reads the count from the tail
  sequence and the last day from the `recorded_at` index, so the cron can call it every minute. The log never refuses
  an append to stay under a limit. Workers Free allows 100,000 rows written and 5 million rows read a day and 5 GB
  stored for SQLite Durable Objects (rechecked 2026-12-17 against Cloudflare's docs); an event writes about 3 rows.

## Run and spend emission (#235)

`RunEvents` (`src/worker/run-events.ts`) is what `RunStore` and `SpendStore` call, inside the transaction of their own
write, so a failed append rolls the write back. Nothing catches the throw, so the internal route's `fetch` rejects (the
Worker's caller sees an error, not an HTTP 500), and a retried cron call finds nothing written.

- **Actors.** Actor kind comes from the source. A person's Start is `human`, with the pilot's profile, minted with
  `profileFor` (never refreshing the login) if they had none, so a money event always names who is accountable. A reviewer
  or fixer reserved by the cron (`record.review` or `record.fixes`) is `system`. **Every `system` event has a null
  `profile_id`**, as `Actor.profile_id` documents; the payer names who paid. A stop (`endedBy: "stop"`) is `human` with the pilot's profile.
- `RunStore.add` (which `reserveStart` calls): `run_claimed` (adapter, kind, `retry_of` on a retry,
  and `role`, `role_commit` and `role_hash` for a factory role), `budget_reserved` (cents, payer), and
  `attempt_started` (ordinal, `start_reason`; the log refuses a key named `reason`) for the run's first attempt, whose ID is its `attempt_id`. It is logged at claim,
  not at first start, so a run that fails while starting still has a matched start and end.
- When a run ends, `RunStore.update` also logs `attempt_completed` (run completed) or `attempt_failed` (failed, stopped,
  or lost), with detail `ordinal`, the same `terminal_code` and `failure_reason` as the run's own event, and the attempt's
  `attempt_id`. Other run events keep a null `attempt_id` for now.
- `RunStore.update`: `run_started` when a starting run first has a backend ID, and at every real move into
  `running` (so a run back from `blocked` or `waiting` reads as running); only the start is de-duplicated.
  `run_waiting_recorded`; `run_activity_changed` with activity `blocked` (until #90 and #191 move it out of lifecycle); and
  `run_completed`, `run_failed`, `run_stopped`, or `run_lost` with `terminal_code` and a `failure_reason`.
- **Failure reason** comes from a machine `cause` the moving code sets (`Transition.cause`, kept on the record), never
  from prose: `lease_expired` for a lapsed lease, `timeout` (`expireReviewer`, a run that never started),
  `provider_recovery_exhausted` (`retries_exhausted`), `budget_exhausted` (`budget_reached`), and `session_death` only
  when the backend reported the session failed. A failure with no cause, a completion, and a release have none; a stop
  with no cause is `human_stop`.
- `SpendStore.record`: `budget_settled` and `spend_recorded` (cents, payer, model, token counts, and, only when the run proved them, `billing` and
  `ran_model`; an absent key means unknown, and `unknown` is never written), once, on the first
  record with an `endedAt`. Readings while the run is live stay in the spend table. The run ID is found by the backend
  session ID (the native one), and is null if none is registered. What the harness did not report is **null, not zero**:
  `SessionSpend.unknown` is `usage` (no usage at all: null cents and token counts) or `cents` (counts but no cost: null
  cents). The price-table stamp belongs to #192.
- **Segmentation.** `EventLog.append` first writes `run_segment_started` (`from_seq`, `to_seq`) when a run that already has
  events appends after other events, naming the range it did not write. The marker is built from scratch: its subject has
  only the work item and run, and its terminal code, failure reason, activity, and definition hash are null.
- **Alarm.** The hub saves a lapsed lease before it tells the registry, and retries an ending that threw at the next alarm
  (30 seconds on; the pending list is in memory, so an evicted object relies on the cron's sync of live runs).
- **No backfill.** The log has none, so a run live at deploy has an attempt that ends in the log with no earlier
  `attempt_started`.
- Lease renewals, heartbeats, and usage readings never emit.

## Message, verdict, gate, and merge emission (#236)

- `MessageStore.send` (created, never a repeat) appends `message_sent` in the transaction of its write: `from` and `to` as
  profile or `ws_` refs, `message_kind`, `priority`, and one `message_body` content hash. A `task:` address, or an older
  address that is not a profile or run ID, has no ref and is left out; a `task:` address is the `work_item`. A recipient
  run is named only when it is registered, so an unknown recipient is left out. A sender or acknowledger is
  named as a run only when that run is live and its owner's profile is the side's verified profile: a lease may take
  any `ws_...` name, an ended run's too, so such a lease is `agent_run` with no run, no `from`, and no run work item. Only
  the acting side's run supplies a `work_item` when no address is a `task:` address. A person sender is `human` under their
  profile; a side that sends as a `session:` address is `agent_run` under its stamped owner, with its run when one is registered.
- `move` to `acknowledged` appends `message_acknowledged` as whoever acknowledged: the API passes in the authenticated
  caller (a `session:` address is `agent_run`, with its run when one is registered; a person is `human`). A move with no caller is `system`. Other moves,
  expiry, and the sweep never emit.
- **Salt.** Each message gets a 32-byte salt in `message_salts`, beside the body and apart from the record, so no board
  response or log event carries it. The spec put the salt in the record; it stays outside because a record is shown on
  the board. `MessageStore.salt(id)` reads it, and no route exposes it until the export and verify slice does. The sweep
  deletes it with the message, so a `message_sent` hash can be checked only while the body is kept (30 days). A body with
  a lone surrogate cannot be hashed, so the API answers 400 with the reason and writes nothing.
- `RunStore.update`: `verdict_recorded` (verdict, round and the reviewed head SHA, with no `verdict_id`: it is the reviewer's own verdict,
  and the stored record has its own event below) whenever
  `review.verdict` changes; `gate_decided` when `act.stage` becomes `done` (below); `merge_recorded` (merge SHA) when
  `act.mergeSha` first appears. These are `system` events on the reviewer's run, stamped when the update happened, not
  when the reviewer ended. A repeated reading, or a deploy check settling, adds nothing.

### `gate_decided` (#326)

- **Record.** `subject.verdict_id` is the verdict record the gate decided from: the carried one after a rebase. It is
  null when the gate decided without one: a review from before records, no saved record, a superseded or altered one,
  a failure to read, today's gate refusing before the record was read, or a claim written before this field.
- **Detail.** `outcome`; `waiver_id` when a signed waiver let the merge through; `merge_refused`, a code, when the
  writer's delegation turned a merge into a person's call; `same_family`, the record's `true`,
  `false` or `"unknown"`, absent with no record; `definition`, `matched` or `unstamped`, absent when the gate did not
  get as far as agreeing the definition. Events written before these keys are still valid.
- **Failure reason.** `evidence_unsettled`, `definition_stale` or `checks_unavailable` when the gate gave that code with the
  decision (it is never read from the reason line, which can start with a path, except `evidence_unsettled` on a claim
  written before the code was kept); else `merge_gate_blocked` for `human`, `review_send_back` for `iterate`, and null for `merge`.
- **Once.** It commits in the transaction that marks the action `done`, so a run has at most one, and a later event can
  name it by `run_id` and its `seq`. A failed append writes neither: the sync retries once, then the claim stays
  `acting`, nothing is acted on twice, and after 10 minutes the sweep records `human` for it, still naming the record.

## Override emission (#439)

`gate_overridden` records that a person overrode a gate decision. It is a record only: nothing reads it to merge, and it
changes no verdict, waiver or delegation.

- **Actor** is the person's profile, taken from the signed-in account. **Subject** is the decision's, with
  `supersedes_seq` set to the `gate_decided` event it answers.
- **Detail.** `reason_category` (`finding_wrong`, `risk_accepted`, `verified_by_hand`, `urgent` or `other`), `head_sha`,
  `patch_identity`, `own_run` when the person started the run, and `unreviewed_head`: `true` when no
  verdict of the review was about this head, `false` when one was, `"unknown"` when no reviewed head is stored. The object
  checks each value, since detail cannot be redacted. The reason text is the sensitive field `why`, so a tombstone
  redacts it.
- **After a merge by hand.** An override recorded once GitHub says the pull request is merged also has `after_merge:
true`, `merge_sha`, and `merged_by_self`: whether the account GitHub names as `merged_by` is the person's, compared by
  ID, or `"unknown"` when it names none. It needs a non-empty patch and the head and patch of the decision's verdict
  record. It is refused for a merge in `merge_recorded`, and when wboard tried to merge for the decision and nothing
  shows it did not (the action's `mergeAttempted`; on an older action, its reason).
- **Routes.** `GET /api/runs/<review run>/gate-override` previews and `POST .../override-gate` records, for a signed-in
  person with `write` on the work item's repository. The POST repeats `decisionSeq`, `headSha`, `patchIdentity` and, for
  a merged pull request, `mergeSha` from the preview. The profile and role are checked before anything about the decision is read. A `merge` decision, or one
  replaced by a newer review of the pull request that is running or gave a verdict, cannot be overridden. Neither can one where the gate had no objection: it passed the review, and only a policy switch
  (auto-merge, deploys or publishes off, or a delegation that grants no merge), the pass being a host's, or a failed merge left the merge to a
  person.
- **Once each.** Each person holds one override of a decision, head and patch before the merge and one after it. It
  applies only to that head and patch.
- A merge done by hand on GitHub is logged only if a person records an override of it.

## Verdict emission (#322)

`VerdictStore.append` writes a row of the insert-only `verdicts` table and `verdict_recorded` in one transaction; a
record that supersedes another also writes `verdict_superseded` (terminal code `superseded`, `supersedes_seq` the old
`verdict_recorded` event). A carry is a new verdict that supersedes the old. The new event has `verdict_id` set; a
`verdict_recorded` with no `verdict_id` is the pre-object record from `ReviewRecord.verdict`, which is never backfilled.
Details hold enums, counts, hashes and refs, never finding text or a path. `rebuild` reads the `verdict_*` events and
the table to give each work item's current verdict.

## Waiver emission (#314)

`WaiverStore.record` writes one `verdict_waiver_recorded` event beside a row of the insert-only `seal_waivers` table
(triggers refuse an update, a delete and a replacing insert). Detail keys: `waiver_kind`, `waiver_id`, `patch_identity`,
`scopes` (a count), `reason_category` (one of `capture_unavailable`, `verified_out_of_band`, `other`) and `waived_by`.
The reason text (`why`) and its random salt are sensitive fields (`why`, `labels.why_salt`) of the event and nowhere
else. The row keeps only `whyDigest`, a salted sha256, and the signature covers that digest. Redaction deletes the text
and the salt, so every read gives placeholders, the digest cannot be guessed back, and the signature still verifies.

A grant has `waiver_kind: settlement`. A withdrawal (#315) is the same event kind with
`waiver_kind: settlement_withdrawn` and `waiver_id` only, written beside a row of the insert-only
`seal_waiver_revocations` table in one transaction. Its actor is the person who withdrew, its subject has the run's work
item, and `supersedes_seq` is the grant's event. It has no sensitive fields.

## Seal emission (#310)

- `SealStore.capture` (`src/worker/seal-store.ts`) inserts into `seals` and appends in one `transactionSync`, so a
  refused append rolls the row back. All three events are `system` with no profile, subject `checkpoint_id` = the seal ID,
  `observed_at` = `capturedAt`, and the seal's `definition_hash`.
- `checkpoint_created`: the first seal of a run. `checkpoint_sealed`: a seal whose scope is `ready`, `error`, or `missing`
  past the capture deadline. `checkpoint_settlement_recorded`: the settlement state changed to `provider_completed`,
  `evidence_settled` (`completed`), or `settlement_failed` (`failed`, `evidence_unsettled`).
- Details hold hashes, refs and counts only (`content_hash`, `end_ref`, `patch_identity`, `authored_paths_hash`,
  `path_count`, ...), never a path list, file body or diff. A repeat capture with equal scopes writes nothing.
- `seals` is insert-only: triggers refuse `UPDATE` and `DELETE`, and a test greps `src/` for both. A recapture is a new
  row with `supersedesSealId`.
- **Recapture request (#313).** A person (the run's pilot or an org owner) asks to recapture a `settlement_failed` run
  through `POST /api/runs/<id>/recapture`. The request is `recapture:<runId>` in the org's key-value storage (profile ID
  and time only) and a `decision_recorded` event: actor `human` with the profile ID, subject `run_id` and `checkpoint_id`
  (the failed seal), `detail.decision = "recapture_requested"`. The next seal sweep forces a new seal and clears the request.
- **Rebuild.** `rebuildSettlements` takes the `checkpoint_*` events plus the `seals` table. Stale needs the live branch
  head, and a missing scope aging into failure needs the clock of the read, so neither is rebuilt.
- Nothing calls `capture` outside tests yet (slice D does).

## Export and authorization (#237)

- **Export.** `GET /<org>/v1/events/export?after=<seq>&limit=<n>` (n at most 5,000) returns NDJSON
  (`src/worker/export-route.ts`, `export-log.ts`). Line one is a header: `format`, `schema_version`, `org`, `from_seq`,
  `to_seq` (`from_seq - 1` for an empty page), `anchor_prev_hash`, `exported_by`, `exported_at`. The events follow as
  stored, with sensitive fields joined in. Each page appends `export_recorded` (`from_seq`, `to_seq`, `count`) in the
  same transaction, so it is the first event of the next page.
- **Authorization.** Only a member holding an export authorization may export. `PUT` or `DELETE`
  `/<org>/v1/events/export/grants/<profile>` grants or revokes it, and only a GitHub org owner (`isOrgOwner`) may call
  it. Each change is an `export_authorization_granted` or `export_authorization_revoked` event with the member in
  `detail`; the holder set is a projection of those events. Membership, board access, operator access, and being an org
  owner never imply it.
- **Verify.** `wboard log export [--after SEQ] [--count N] [--out FILE]` and `wboard log verify FILE`. `verifyExport`
  checks the header against what the file holds (the first `seq` is `from_seq` and the count is
  `to_seq - from_seq + 1`, so an empty or tail-cut file breaks with `range`), then runs `verifyRange` from
  `anchor_prev_hash`. `verifyRange` also treats a `seq` below 1 as malformed. It prints the first broken `seq`.
- **Stored hashes.** `GET /<org>/v1/events/verify`, for a GitHub org owner, recomputes every stored hash and signature:
  events (with their chain and sensitive digests), verdicts, seals, delegations, waivers, and withdrawals. It writes
  nothing and answers counts and failed IDs only, at most 100 per type, with how many records carry a repository
  reference. One request checks at most 1,000 records; repeat with `?cursor=<next>` until `next` is null. It cannot
  see records cut from the end of a table.
