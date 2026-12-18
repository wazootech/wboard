import { EVENT_SCHEMA_VERSION } from "@/core/log/enums.ts";
import { EXPORT_FORMAT, type ExportHeader, exportLines, MAX_EXPORT } from "@/core/log/export.ts";
import { genesisHash } from "@/core/log/hash.ts";
import type { EventDraft, LogEvent } from "@/core/log/types.ts";
import type { EventLog } from "@/worker/event-log.ts";

const GRANT_KINDS = ["export_authorization_granted", "export_authorization_revoked"];

/** logDraft is an event no run or work item owns, by a person's profile. */
function logDraft(kind: EventDraft["kind"], by: string, detail: EventDraft["detail"], now: number): EventDraft {
  const none = {
    work_item: null,
    run_id: null,
    attempt_id: null,
    delegation_id: null,
    message_id: null,
    verdict_id: null,
    checkpoint_id: null,
    target_run_id: null,
    supersedes_seq: null,
  };
  return {
    kind,
    actor: { kind: "human", profile_id: by, agent_profile_id: null },
    subject: none,
    terminal_code: null,
    failure_reason: null,
    activity: null,
    definition_hash: null,
    observed_at: now,
    detail,
    content_hashes: [],
    sensitive: null,
  };
}

/**
 * exportHolders is the set of profiles holding export authorization: the projection of the grant and revoke events,
 * latest first wins. Board access, membership, and operator access never put a profile in it.
 */
export function exportHolders(log: EventLog): Set<string> {
  const holders = new Set<string>();
  const marks = GRANT_KINDS.map(() => "?").join(", ");
  const rows = log.sql.exec(`SELECT kind, envelope FROM events WHERE kind IN (${marks}) ORDER BY seq`, ...GRANT_KINDS);
  for (const row of rows.toArray()) {
    const member = (JSON.parse(String(row.envelope)) as Pick<LogEvent, "detail">).detail.member;
    if (typeof member !== "string") continue;
    if (row.kind === GRANT_KINDS[0]) holders.add(member);
    else holders.delete(member);
  }
  return holders;
}

/** setGrant appends a grant or a revocation by `by` for `member`, and returns whether the holder set changed. */
export function setGrant(log: EventLog, by: string, member: string, grant: boolean, now: number): boolean {
  return log.transactionSync(() => {
    if (exportHolders(log).has(member) === grant) return false;
    const kind = GRANT_KINDS[grant ? 0 : 1] as EventDraft["kind"];
    log.append(logDraft(kind, by, { member }, now));
    return true;
  });
}

/**
 * exportPage reads up to `limit` events after `after` and renders them as NDJSON under a header, then appends
 * `export_recorded` for the range in the same transaction. It returns undefined when `after` is past the log's tail.
 */
export function exportPage(log: EventLog, org: string, by: string, after: number, limit: number, now: number) {
  return log.transactionSync(() => {
    const cap = Math.min(Math.max(1, Math.floor(limit)), MAX_EXPORT);
    const events: LogEvent[] = [];
    while (events.length < cap) {
      const page = log.range(events.at(-1)?.seq ?? after, cap - events.length);
      if (page.length === 0) break;
      events.push(...page);
    }
    const prev = after === 0 ? [] : log.sql.exec("SELECT event_hash FROM events WHERE seq = ?", after).toArray();
    if (after > 0 && prev.length === 0) return undefined;
    const header: ExportHeader = {
      format: EXPORT_FORMAT,
      schema_version: EVENT_SCHEMA_VERSION,
      org,
      from_seq: after + 1,
      to_seq: after + events.length,
      anchor_prev_hash: after === 0 ? genesisHash(org) : String(prev[0]?.event_hash),
      exported_by: by,
      exported_at: now,
    };
    const detail = { from_seq: header.from_seq, to_seq: header.to_seq, count: events.length };
    log.append(logDraft("export_recorded", by, detail, now));
    return exportLines(header, events);
  });
}
