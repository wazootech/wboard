import { EVENT_SCHEMA_VERSION } from "@/core/log/enums.ts";
import type { LogEvent, ReadEvent } from "@/core/log/types.ts";
import { type Verification, verifyRange } from "@/core/log/verify.ts";

/** EXPORT_FORMAT names the NDJSON layout of an export, so a reader can refuse one it does not know. */
export const EXPORT_FORMAT = "wboard-event-export";

/** MAX_EXPORT is the most events one export page holds. */
export const MAX_EXPORT = 5000;

/** ExportHeader is the first line of an export: the range it claims and the hash the range chains from. */
export interface ExportHeader {
  format: typeof EXPORT_FORMAT;
  schema_version: number;
  org: string;
  /** The first sequence in the page. */
  from_seq: number;
  /** The last sequence in the page, or `from_seq - 1` for an empty page. */
  to_seq: number;
  /** The `event_hash` of the event before the page, or the org's genesis hash when the page starts at 1. */
  anchor_prev_hash: string;
  /** The profile ID of the member who exported. */
  exported_by: string;
  /** When the page was exported, in ms. */
  exported_at: number;
}

/** exportLines renders a header and its events as NDJSON, one line each. */
export function exportLines(header: ExportHeader, events: ReadonlyArray<LogEvent | ReadEvent>): string {
  return [header, ...events].map((line) => JSON.stringify(line)).join("\n") + "\n";
}

/** isHeader says whether a parsed first line is an export header of the format and version this reader knows. */
function isHeader(value: unknown): value is ExportHeader {
  const head = value as Partial<ExportHeader> | null;
  return (
    typeof head === "object" &&
    head !== null &&
    head.format === EXPORT_FORMAT &&
    head.schema_version === EVENT_SCHEMA_VERSION &&
    typeof head.org === "string" &&
    typeof head.anchor_prev_hash === "string" &&
    Number.isSafeInteger(head.from_seq) &&
    Number.isSafeInteger(head.to_seq)
  );
}

/**
 * verifyExport checks an export file offline: the header, then the claimed range against the events it holds (the first
 * `seq` is `from_seq` and the count is `to_seq - from_seq + 1`, so an empty or tail-cut export fails), then the chain
 * from `anchor_prev_hash`. A break reports the first `seq` that is wrong.
 */
export function verifyExport(text: string): Verification {
  let lines: unknown[];
  try {
    lines = text
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => JSON.parse(line) as unknown);
  } catch {
    return { ok: false, brokenSeq: 0, why: "malformed" };
  }
  const [header, ...events] = lines;
  if (!isHeader(header) || header.from_seq < 1 || header.to_seq < header.from_seq - 1)
    return { ok: false, brokenSeq: 0, why: "malformed" };
  const expected = header.to_seq - header.from_seq + 1;
  if (events.length !== expected) {
    // A short page breaks at the first sequence it lacks; a long one at the first it should not hold.
    return { ok: false, brokenSeq: header.from_seq + Math.min(events.length, expected), why: "range" };
  }
  const first = (events[0] as Partial<ReadEvent> | undefined)?.seq;
  if (events.length > 0 && first !== header.from_seq) return { ok: false, brokenSeq: header.from_seq, why: "range" };
  return verifyRange(events as ReadEvent[], header.anchor_prev_hash);
}
