import { endAttempt, withNative } from "@/core/attempt.ts";
import { type EndedBy, isFinal, nextState } from "@/core/lifecycle.ts";
import { type CardReview, reviewsByTask } from "@/backend/review-policy/card.ts";
import { applyAction, awaitsAction } from "@/backend/review-policy/record.ts";
import { applyWaiting } from "@/backend/review-policy/waiting.ts";
import { applyRecording, owesRecord } from "@/backend/review-policy/recording.ts";
import { delegationSpend } from "@/core/delegation/spend.ts";
import type { DelegationId, DelegationSpend, PermissionBits } from "@/core/delegation/types.ts";
import type { RunRecord } from "@/core/run.ts";
import type { RepoId } from "@/core/scm/types.ts";
import { idsOfItem, runsOfItem } from "@/worker/item-rows.ts";
import { followedRepository, ofAnotherRepository } from "@/worker/repository-runs.ts";
import { runsForWriter } from "@/worker/writer-runs.ts";
import { type MergeCheck, storable, storableWait } from "@/worker/merge-grant.ts";
import { missedReview } from "@/worker/missed-review.ts";
import type { RunUpdate } from "@/worker/run-update.ts";
import { LIVE, REVIEW_CARD_MS, REVIEW_SWEEP_MAX, REVIEW_SWEEP_MS, holdsLease } from "@/worker/run-windows.ts";
import { quietLog, type RunLog } from "@/worker/run-log.ts";
import type { VaultStorage } from "@/worker/vault.ts";
import { createRunTables, type DelegationGuard, readRuns, saveRun, stamped } from "@/worker/run-tables.ts";
import type { SpendSql } from "@/worker/spend.ts";

/**
 * RunStore is the org's run registry in its PresenceObject. Columns hold what queries filter on; `detail`
 * holds the whole record. A run's intent key is unique, so one intent can never pay for two runs.
 */
export class RunStore {
  constructor(
    private readonly sql: SpendSql,
    private readonly now: () => number = Date.now,
    private readonly log: RunLog = quietLog,
    private readonly guard: DelegationGuard = () => undefined,
    /** mergeCheck refuses every merge claim unless the delegation store is wired in (#438). */
    private readonly mergeCheck: MergeCheck = () => "unreadable",
    /** accounts is the org's KV, which holds the profile of each account. Without it no run is stamped. */
    private readonly accounts?: VaultStorage,
  ) {
    createRunTables(sql);
  }

  /** admit throws unless a new run's delegation exists, is signed, and is granted for its task (#265). */
  admit(record: RunRecord): PermissionBits | undefined {
    if (!record.delegation) throw new Error("a run needs a delegation");
    return this.guard(record.delegation, record.task);
  }

  private rows(where: string, ...bindings: (string | number)[]): RunRecord[] {
    return readRuns(this.sql, where, bindings);
  }

  private save(record: RunRecord, insert: boolean, repo?: RepoId): void {
    saveRun(this.sql, insert ? stamped(record, this.accounts) : record, insert, repo);
  }

  /** spendFor sums the runs under a delegation against its ceiling, as one query (#268). */
  spendFor(delegation: DelegationId, ceilingCents: number): DelegationSpend {
    return delegationSpend(delegation, ceilingCents, this.rows("delegation = ?", delegation));
  }

  /** get returns one run by wboard's ID. */
  get(id: string): RunRecord | undefined {
    return this.rows("id = ?", id)[0];
  }

  /** byNativeId returns the run a backend knows by this ID, if one is registered. */
  byNativeId(nativeId: string): RunRecord | undefined {
    return this.rows("json_extract(detail, '$.nativeId') = ?", nativeId)[0];
  }

  /** byIntent returns the run started for an intent key, if one was. */
  byIntent(intentKey: string): RunRecord | undefined {
    return this.rows("intent_key = ?", intentKey)[0];
  }

  /** forTask returns every run of a work item, oldest first, earlier repository names included; see runsForWriter. */
  forTask(task: string, writer?: string): RunRecord[] {
    const of = writer === undefined ? undefined : this.get(writer);
    return of ? runsForWriter(this.sql, of) : runsOfItem(this.sql, task);
  }

  /** ofAnotherRepository is true only when both runs have a row and the rows differ. */
  ofAnotherRepository(run: string, other: string): boolean {
    return ofAnotherRepository(this.sql, run, other);
  }

  /** followed returns the repository of the run a reviewer or fixer follows. */
  followed(run: RunRecord): RepoId | undefined {
    return followedRepository(this.sql, run)?.repo;
  }

  /** liveOn returns a live run on a work item, one started under an earlier name of its repository included (#250). */
  liveOn(task: string, delegation?: string, repo?: RepoId): RunRecord | undefined {
    const ids = new Set(idsOfItem(this.sql, "sessions", task, { delegation, repo, live: true }));
    return ids.size > 0 ? this.live().find((record) => ids.has(record.id)) : undefined;
  }

  /** live returns the runs that have not ended. */
  live(): RunRecord[] {
    return this.rows(LIVE);
  }

  /**
   * unreviewed returns an adapter's recent writers that completed with a done link but have no reviewer of their own yet,
   * as a sync that ended before starting one leaves them (#150). It skips a writer whose task has a live run,
   * since its review could not start yet, and one whose next round's key is held or that a later reviewer covers.
   * Starting a review reserves its key, so each comes back at most until then.
   */
  unreviewed(adapter: string): RunRecord[] {
    const since = this.now() - REVIEW_SWEEP_MS;
    const done = "state = 'completed' AND started_at >= ? AND json_extract(detail, '$.done') IS NOT NULL";
    const busy = new Set(this.live().map((record) => record.task));
    const missed = (record: RunRecord) =>
      record.adapter === adapter && !record.review && !busy.has(record.task) && missedReview(this, record);
    return this.rows(done, since).filter(missed).slice(0, REVIEW_SWEEP_MAX);
  }

  /**
   * unacted returns an adapter's recent reviewers with a verdict that still need wboard: not yet acted on, a claim that
   * may have stalled, or a merge whose deploy check is still pending (#158). Those owed only a verdict record (#326)
   * come last, least recently tried first, so one that keeps failing crowds out neither a review still to act on nor
   * another record.
   */
  unacted(adapter: string): RunRecord[] {
    const since = this.now() - REVIEW_SWEEP_MS;
    const where = "state = 'completed' AND started_at >= ? AND json_extract(detail, '$.review.verdict') IS NOT NULL";
    const mine = this.rows(where, since).filter((record) => record.adapter === adapter);
    const waiting = mine.filter((record) => awaitsAction(record.review));
    const owed = mine.filter((record) => !awaitsAction(record.review) && owesRecord(record.review));
    owed.sort((a, b) => (a.review?.recordTriedAt ?? 0) - (b.review?.recordTriedAt ?? 0));
    return [...waiting, ...owed].slice(0, REVIEW_SWEEP_MAX);
  }

  /** writers returns the recent runs that are not reviewers, for each task's evidence line (#313). */
  writers(): RunRecord[] {
    return this.rows("started_at >= ? AND json_extract(detail, '$.review') IS NULL", this.now() - REVIEW_CARD_MS);
  }

  /** reviews returns each task's latest review or fix as its card shows it (#158). */
  reviews(): Record<string, CardReview> {
    return reviewsByTask(this.reviewRuns());
  }

  /** reviewRuns returns the recent reviewers and fixers, which the cards' reviews are read from. */
  reviewRuns(): RunRecord[] {
    const where =
      "started_at >= ? AND (json_extract(detail, '$.review') IS NOT NULL OR json_extract(detail, '$.fixes') IS NOT NULL)";
    return this.rows(where, this.now() - REVIEW_CARD_MS);
  }

  /**
   * add registers a new run. It throws if the ID or intent key is taken, and never replaces a run. The run and
   * its reserved budget are logged in the same transaction.
   */
  add(record: RunRecord, repo?: RepoId): void {
    this.log.atomically(() => {
      this.save(record, true, repo);
      this.log.claimed(record);
    });
  }

  /** update applies one reading to a run and returns it, or undefined if there is no such run. */
  update(id: string, change: RunUpdate): RunRecord | undefined {
    const record = this.get(id);
    if (!record) return undefined;
    const now = this.now();
    const moved = change.move ? nextState(record.state, change.move) : undefined;
    const review = change.review && !isFinal(record.state) ? change.review : record.review;
    // Checked here, with nothing between it and the save: a withdrawn waiver (#315), the writer's delegation (#438).
    const act = storable(this.sql, change.act, record, (id) => this.get(id), this.mergeCheck);
    const claimed =
      review && act
        ? applyAction(review, act)
        : review && applyWaiting(review, storableWait(this.sql, id, change.waiting));
    const acted = claimed && change.recording ? applyRecording(claimed, change.recording) : claimed;
    const next: RunRecord = {
      ...record,
      ...(change.usage && !isFinal(record.state) && { usage: change.usage }),
      ...(change.url && { url: change.url }),
      ...(change.nativeId && !record.nativeId && { nativeId: change.nativeId }),
      ...(change.meta && { meta: change.meta }),
      ...(acted && { review: acted }),
      ...(change.done && !record.done && !isFinal(record.state) && { done: change.done }),
      ...(change.githubExpiresAt && !isFinal(record.state) && { githubExpiresAt: change.githubExpiresAt }),
      ...moved,
      heartbeatAt: now,
      ...(moved && isFinal(moved.state) && { endedAt: now }),
    };
    const written = { ...next, attempts: endAttempt(record, next, withNative(next.attempts, next)) };
    this.log.atomically(() => {
      this.save(written, false);
      this.log.moved(record, written);
    });
    return written;
  }

  /**
   * endForTask ends the live runs on a task whose lease just ended, except reviewers (#140) and fixers (#158). A release means the
   * holder finished, so the run completed; a lapsed lease means nobody heard from it, so it is lost, never completed.
   */
  endForTask(task: string, endedBy: Extract<EndedBy, "release" | "lease-expiry">, run?: string): RunRecord[] {
    const state = endedBy === "release" ? "completed" : "lost";
    const reason = endedBy === "release" ? "the work item was released" : "its lease lapsed without a heartbeat";
    // A reviewer holds no lease, so a lease ending is not its end: cloud sync ends it with its verdict and stops it.
    // A fixer holds none either (#158): sync ends it when its turn ends and stops its session, so its credential goes.
    const holders = this.rows(`task = ? AND ${LIVE}`, task).filter(holdsLease(run));
    return holders.flatMap((record) => this.update(record.id, { move: { state, endedBy, reason } }) ?? []);
  }
}
