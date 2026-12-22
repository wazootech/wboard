import type { ProfileId } from "@/core/profile.ts";
import type { RepoId } from "@/core/scm/types.ts";
import { sameTask } from "@/core/task.ts";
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

// Two repositories can hold one name in turn, so a record is kept under its repository too.
const keyOf = (record: PresenceRecord) => `${record.task} ${record.repo ?? ""}`;

/** PresenceStore keeps held tasks in memory. A claim is a lease: one holder per task until it lapses. */
export class PresenceStore {
  private readonly records = new Map<string, PresenceRecord>();

  constructor(private readonly now: () => number = Date.now) {}

  /**
   * put claims a task, or renews the caller's own claim. Another holder's live claim on the same work item wins, its
   * repository's earlier or later name included (#250), and so does another login's live lease under the same session
   * ID: session IDs are public, so no one may claim with someone else's (#160).
   */
  put(login: string, input: PresenceInput, profile?: ProfileId, repo?: RepoId): PutResult {
    const now = this.now();
    const live = this.list();
    const own = (r: PresenceRecord) => r.login === login && r.session === input.session && sameProfile(r, profile);
    const known = repo ?? live.find((r) => own(r) && r.task === input.task)?.repo;
    const item = live.filter((r) => sameTask(r.task, r.repo, input.task, known));
    const holder = item.find((r) => !own(r));
    if (holder) return { ok: false, holder };
    const reused = live.find(
      (record) =>
        record.session === input.session &&
        (record.login.toLowerCase() !== login.toLowerCase() || !sameProfile(record, profile)),
    );
    if (reused) return { ok: false, holder: reused };
    const current = item[0];
    const record: PresenceRecord = {
      ...input,
      // A heartbeat without a note keeps the last one.
      note: input.note ?? current?.note,
      login,
      ...(profile && { profile }),
      ...(known && { repo: known }),
      claimedAt: current?.claimedAt ?? now,
      seenAt: now,
      expiresAt: now + LEASE_MS,
    };
    for (const replaced of item) this.records.delete(keyOf(replaced));
    this.records.set(keyOf(record), record);
    return { ok: true, record };
  }

  /**
   * release lets go of a task by name, and tells `released` which lease it was. Any session of the holding login may.
   * With two repositories under one name, the one claimed last goes: it holds the name now.
   */
  release(
    login: string,
    task: string,
    profile?: ProfileId,
    released?: (record: PresenceRecord) => void,
  ): ReleaseResult {
    const named = this.list().filter((record) => record.task === task);
    if (named.length === 0) return "not-held";
    const record = named.filter((r) => r.login === login && sameProfile(r, profile)).at(-1);
    if (!record) return "forbidden";
    this.drop(record);
    released?.(record);
    return "released";
  }

  /** drop removes one lease. */
  drop(record: PresenceRecord): void {
    this.records.delete(keyOf(record));
  }

  /** list returns every live record, oldest claim first. */
  list(): PresenceRecord[] {
    // Deleting from a Map while iterating it is safe.
    for (const [key, record] of this.records) if (record.expiresAt <= this.now()) this.records.delete(key);
    return [...this.records.values()].sort((a, b) => a.claimedAt - b.claimedAt);
  }

  /** load replaces every record with saved ones, as a host that persists records does after a restart. */
  load(records: PresenceRecord[]): void {
    this.records.clear();
    for (const saved of records) {
      const record = readRecord(saved);
      this.records.set(keyOf(record), record);
    }
  }

  /** expire drops lapsed leases, tells `lapsed` each one, and returns the tasks they held. */
  expire(lapsed?: (record: PresenceRecord) => void): string[] {
    const before = [...this.records];
    this.list();
    const dropped = before.flatMap(([key, record]) => (this.records.has(key) ? [] : [record]));
    if (lapsed) dropped.forEach(lapsed);
    return dropped.map((record) => record.task);
  }
}
