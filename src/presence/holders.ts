import type { Holder } from "@/core/board.ts";
import { STALE_MS, type PresenceEvent, type PresenceRecord } from "@/presence/types.ts";

/** toHolder turns a presence record into what a card shows. */
export function toHolder(record: PresenceRecord, now: number): Holder {
  return {
    login: record.login,
    agent: record.agent,
    harness: record.harness,
    machine: record.machine,
    session: record.session,
    url: record.url,
    activity: record.activity,
    note: record.note,
    ...(record.agent && !record.run && { payer: record.payer ?? "unreported" }),
    seenAt: record.seenAt,
    stale: now - record.seenAt > STALE_MS,
  };
}

/** PresenceMirror keeps a local copy of the server's records from its event stream. */
export class PresenceMirror {
  private readonly records = new Map<string, PresenceRecord>();

  /** apply folds one event into the copy. */
  apply(event: PresenceEvent): void {
    if (event.type === "snapshot") {
      this.records.clear();
      for (const record of event.records) this.records.set(record.task, record);
    } else if (event.type === "put") this.records.set(event.record.task, event.record);
    else this.records.delete(event.task);
  }

  /** holders returns the live records as card holders, keyed by task id. */
  holders(now: number = Date.now()): Map<string, Holder> {
    const out = new Map<string, Holder>();
    for (const record of this.records.values()) {
      if (record.expiresAt > now) out.set(record.task, toHolder(record, now));
    }
    return out;
  }
}
