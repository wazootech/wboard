import type { ProfileId } from "@/core/profile.ts";
import type { RepoId } from "@/core/scm/types.ts";
import { sameTask } from "@/core/task.ts";
import { LEASE_MS, type PresenceInput, type PresenceRecord } from "@/presence/types.ts";

/** PutResult says whether a claim or renewal took, and who holds the task if it did not. */
export type PutResult = { ok: true; record: PresenceRecord; left: string[] } | { ok: false; holder: PresenceRecord };

/** ReleaseResult says whether a release took. */
export type ReleaseResult = "released" | "not-held" | "forbidden" | "unclear";

// A login taken over by another account names a different profile, so it does not reach the old holder's lease. A lease
// without a profile, claimed before profiles, is compared by login alone; a lease with one is never reached by a caller
// without it.
const sameProfile = (record: PresenceRecord, profile: ProfileId | undefined) =>
  !record.profile || record.profile === profile;

/**
 * PresenceStore keeps held tasks in memory. A claim is a lease: one holder per task until it lapses. A lapsed lease is
 * no longer held, but only `expire` drops it, so whoever calls that hears of every lease that ended.
 */
export class PresenceStore {
  private readonly records = new Set<PresenceRecord>();

  constructor(private readonly now: () => number = Date.now) {}

  /**
   * put claims a task, or renews the caller's own claim. Another holder's live claim on the same work item wins, its
   * repository's earlier or later name included (#250), and so does another login's live lease under the same session
   * ID: session IDs are public, so no one may claim with someone else's (#160). `left` names the other names the
   * claim was held under until now.
   */
  put(login: string, input: PresenceInput & { run?: true }, profile?: ProfileId, repo?: RepoId): PutResult {
    const now = this.now();
    const live = this.list();
    const own = (r: PresenceRecord) => r.login === login && r.session === input.session && sameProfile(r, profile);
    const known = repo ?? live.find((r) => own(r) && r.task === input.task)?.repo;
    const same = (r: PresenceRecord) => sameTask(r.task, r.repo, input.task, known);
    const item = live.filter(same);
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
      // The same goes for a reported payer. A run's payer is on its own record, so a report never sits beside it.
      payer: input.run ? undefined : (input.payer ?? current?.payer),
      login,
      ...(profile && { profile }),
      ...(known && { repo: known }),
      claimedAt: current?.claimedAt ?? now,
      seenAt: now,
      expiresAt: now + LEASE_MS,
    };
    // A late renewal replaces the caller's own lapsed lease too, so that one never ends the run that just renewed.
    for (const old of this.records) if (own(old) && same(old)) this.records.delete(old);
    this.records.add(record);
    const left = item.filter((r) => r.task !== input.task).map((r) => r.task);
    return { ok: true, record, left };
  }

  /**
   * release lets go of a task by name, and tells `released` which lease it was. Any session of the holding login may:
   * the one it names, or the only one it holds under the name. With two repositories under one name it must name one,
   * and a lease of a known repository is never released for another session's name.
   */
  release(
    login: string,
    task: string,
    profile?: ProfileId,
    session?: string,
    released?: (record: PresenceRecord) => void,
  ): ReleaseResult {
    const named = this.list().filter((record) => record.task === task);
    if (named.length === 0) return "not-held";
    const mine = named.filter((r) => r.login === login && sameProfile(r, profile));
    if (mine.length === 0) return "forbidden";
    const only = mine.length === 1 && (session === undefined || !mine[0]?.repo) ? mine[0] : undefined;
    const record = mine.find((r) => r.session === session) ?? only;
    if (!record) return "unclear";
    this.records.delete(record);
    released?.(record);
    return "released";
  }

  /** drop removes one lease. */
  drop(record: PresenceRecord): void {
    this.records.delete(record);
  }

  /** list returns every live record, oldest claim first. */
  list(): PresenceRecord[] {
    return this.all()
      .filter((record) => record.expiresAt > this.now())
      .sort((a, b) => a.claimedAt - b.claimedAt);
  }

  /** all returns every record not yet dropped, lapsed ones too, for a host to save. */
  all(): PresenceRecord[] {
    return [...this.records];
  }

  /** load replaces every record with saved ones, as a host that persists records does after a restart. */
  load(records: PresenceRecord[]): void {
    this.records.clear();
    for (const saved of records) this.records.add({ ...saved });
  }

  /** expire drops lapsed leases, tells `lapsed` each one, and returns the tasks they held. */
  expire(lapsed?: (record: PresenceRecord) => void): string[] {
    const dropped = this.all().filter((record) => record.expiresAt <= this.now());
    for (const record of dropped) this.records.delete(record);
    if (lapsed) dropped.forEach(lapsed);
    return dropped.map((record) => record.task);
  }
}
