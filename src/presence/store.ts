import type { ProfileId } from "@/core/profile.ts";
import { LEASE_MS, readRecord, type PresenceInput, type PresenceRecord } from "@/presence/types.ts";

/** PutResult says whether a claim or renewal took, and who holds the task if it did not. */
export type PutResult = { ok: true; record: PresenceRecord } | { ok: false; holder: PresenceRecord };

/** ReleaseResult says whether a release took. */
export type ReleaseResult = "released" | "not-held" | "forbidden";

// A login taken over by another account names a different profile, so it does not reach the old holder's lease. A lease
// without a profile, claimed before profiles, is compared by login alone; a lease with one is never reached by a caller
// without it.
const sameProfile = (record: PresenceRecord, profile: ProfileId | undefined) =>
  !record.profile || record.profile === profile;

/** PresenceStore keeps held tasks in memory. A claim is a lease: one holder per task until it lapses. */
export class PresenceStore {
  private readonly records = new Map<string, PresenceRecord>();

  constructor(private readonly now: () => number = Date.now) {}

  /** held returns the live record for a task, dropping it if its lease has lapsed. */
  private held(task: string): PresenceRecord | undefined {
    const record = this.records.get(task);
    if (record && record.expiresAt <= this.now()) {
      this.records.delete(task);
      return undefined;
    }
    return record;
  }

  /**
   * put claims a task, or renews the caller's own claim. Another holder's live claim wins, and so does another login's
   * live lease under the same session ID: session IDs are public, so no one may claim with someone else's (#160).
   */
  put(login: string, input: PresenceInput, profile?: ProfileId): PutResult {
    const now = this.now();
    const current = this.held(input.task);
    if (current && (current.login !== login || current.session !== input.session || !sameProfile(current, profile)))
      return { ok: false, holder: current };
    const reused = this.list().find(
      (record) =>
        record.session === input.session &&
        (record.login.toLowerCase() !== login.toLowerCase() || !sameProfile(record, profile)),
    );
    if (reused) return { ok: false, holder: reused };
    const record: PresenceRecord = {
      ...input,
      // A heartbeat without a note keeps the last one.
      note: input.note ?? current?.note,
      login,
      ...(profile && { profile }),
      claimedAt: current?.claimedAt ?? now,
      seenAt: now,
      expiresAt: now + LEASE_MS,
    };
    this.records.set(input.task, record);
    return { ok: true, record };
  }

  /** release lets go of a task. Any session of the holding login may release it. */
  release(login: string, task: string, profile?: ProfileId): ReleaseResult {
    const current = this.held(task);
    if (!current) return "not-held";
    if (current.login !== login || !sameProfile(current, profile)) return "forbidden";
    this.records.delete(task);
    return "released";
  }

  /** list returns every live record, oldest claim first. */
  list(): PresenceRecord[] {
    // Deleting from a Map while iterating it is safe.
    for (const task of this.records.keys()) this.held(task);
    return [...this.records.values()].sort((a, b) => a.claimedAt - b.claimedAt);
  }

  /** load replaces every record with saved ones, as a host that persists records does after a restart. */
  load(records: PresenceRecord[]): void {
    this.records.clear();
    for (const saved of records) {
      const record = readRecord(saved);
      this.records.set(record.task, record);
    }
  }

  /** expire drops lapsed leases and returns the tasks they held. */
  expire(): string[] {
    const before = new Set(this.records.keys());
    this.list();
    return [...before].filter((task) => !this.records.has(task));
  }
}
