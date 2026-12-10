import type { PresenceEvent, PresenceRecord } from "@/presence/types.ts";

/** ChangeKind names a presence change: `held` (already held when the watch connected), `claim`, `renew`, `release`. */
export type ChangeKind = "held" | "claim" | "renew" | "release";

/** Change is one line of `wboard watch`. */
export interface Change {
  /** When the change was seen, in milliseconds since the epoch. */
  time: number;
  event: ChangeKind;
  task: string;
  /** The holder's record; for a release, the last one seen, if any. */
  record?: PresenceRecord;
}

/**
 * ChangeTracker turns the server's events into changes. It remembers who holds what, to tell a claim from a renewal
 * and to say who released a task. A snapshot, sent on each (re)connect, yields `held` for tasks it had not seen and
 * `release` for tasks that are gone, so a reconnect does not repeat what was already printed.
 */
export class ChangeTracker {
  private readonly known = new Map<string, PresenceRecord>();

  /** changes folds one event in and returns what changed. */
  changes(event: PresenceEvent, now: number = Date.now()): Change[] {
    if (event.type === "put") {
      const kind = this.known.has(event.record.task) ? "renew" : "claim";
      this.known.set(event.record.task, event.record);
      return [{ time: now, event: kind, task: event.record.task, record: event.record }];
    }
    if (event.type === "release") return this.drop(event.task, now);
    const live = new Set(event.records.map((record) => record.task));
    const gone = [...this.known.keys()].filter((task) => !live.has(task)).flatMap((task) => this.drop(task, now));
    const held = event.records.filter((record) => !this.known.has(record.task));
    for (const record of event.records) this.known.set(record.task, record);
    return [...gone, ...held.map((record): Change => ({ time: now, event: "held", task: record.task, record }))];
  }

  private drop(task: string, now: number): Change[] {
    const record = this.known.get(task);
    this.known.delete(task);
    return [{ time: now, event: "release", task, record }];
  }
}
