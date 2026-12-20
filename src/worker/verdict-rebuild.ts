import type { ReadEvent } from "@/core/log/types.ts";
import type { VerdictRecord } from "@/core/verdict/record.ts";

/**
 * rebuildVerdicts recovers the current verdict of each work item from the log's `verdict_*` events plus the table, with
 * no other input. An event with no `verdict_id` is the legacy record and is skipped. The current verdict is the last
 * one recorded that no `verdict_superseded` event names; the record itself comes from the table, since events hold no
 * findings or paths. It is keyed by work item alone, so a work item with two pull requests keeps the last recorded.
 */
export function rebuildVerdicts(
  events: readonly ReadEvent[],
  table: readonly VerdictRecord[],
): Record<string, VerdictRecord> {
  const byId = new Map(table.map((r) => [r.id as string, r]));
  const superseded = new Set<string>();
  const recorded: string[] = [];
  for (const event of events) {
    const id = event.subject.verdict_id;
    if (!id) continue;
    if (event.kind === "verdict_recorded") recorded.push(id);
    if (event.kind === "verdict_superseded") superseded.add(id);
  }
  const out: Record<string, VerdictRecord> = {};
  for (const id of recorded) {
    const record = byId.get(id);
    if (record && !superseded.has(id)) out[record.workItem] = record;
  }
  return out;
}
