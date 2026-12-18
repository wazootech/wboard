import { type EndedBy, isFinal, nextState } from "@/core/lifecycle.ts";
import { type CardReview, reviewsByTask } from "@/backend/review-policy/card.ts";
import { reviewKey } from "@/backend/review-policy/pull.ts";
import { applyAction, awaitsAction, roundAfter } from "@/backend/review-policy/record.ts";
import type { SessionRecord } from "@/core/session.ts";
import type { SessionUpdate } from "@/worker/session-update.ts";
import { quietLog, type RunLog } from "@/worker/run-events.ts";
import { createSessionTables, type DelegationGuard } from "@/worker/session-tables.ts";
import type { SpendSql } from "@/worker/spend.ts";

/** REVIEW_SWEEP_MS is how far back the sweep for missed reviews looks: writers that started within it. */
export const REVIEW_SWEEP_MS = 24 * 60 * 60_000;

/** REVIEW_CARD_MS is how far back the board looks for a task's latest review or fix. */
export const REVIEW_CARD_MS = 7 * 24 * 60 * 60_000;

/** REVIEW_SWEEP_MAX caps the writers one sweep returns, so a backlog costs a few reviews a run, never a burst. */
export const REVIEW_SWEEP_MAX = 10;

const LIVE = "state NOT IN ('completed', 'failed', 'stopped', 'lost')";

/**
 * SessionStore is the org's session registry in its PresenceObject. Columns hold what queries filter on; `detail`
 * holds the whole record. A session's intent key is unique, so one intent can never pay for two sessions.
 */
export class SessionStore {
  constructor(
    private readonly sql: SpendSql,
    private readonly now: () => number = Date.now,
    private readonly log: RunLog = quietLog,
    private readonly guard: DelegationGuard = () => {},
  ) {
    createSessionTables(sql);
  }

  /** admit throws unless a new run's delegation exists, is signed, and is granted for its task (#265). */
  admit(record: SessionRecord): void {
    if (!record.delegation) throw new Error("a run needs a delegation");
    this.guard(record.delegation, record.task);
  }

  private rows(where: string, ...bindings: (string | number)[]): SessionRecord[] {
    const rows = this.sql.exec(`SELECT detail, legacy FROM sessions WHERE ${where} ORDER BY started_at`, ...bindings);
    return rows.toArray().map((row) => {
      const record = JSON.parse(String(row.detail)) as SessionRecord;
      return row.legacy === 1 ? { ...record, legacy: true } : record;
    });
  }

  // An update is an UPDATE, never a REPLACE: a REPLACE fires the insert trigger and would block ending a run under a
  // retracted delegation.
  private save(record: SessionRecord, insert: boolean): void {
    const { id, task, userId, state, intentKey, startedAt } = record;
    const detail = JSON.stringify(record);
    if (insert) {
      const extra = [record.delegation ?? null, record.legacy ? 1 : 0, record.profile ?? null];
      this.sql.exec(
        `INSERT INTO sessions (id, task, user_id, state, intent_key, started_at, detail, delegation, legacy, profile)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        task,
        userId,
        state,
        intentKey,
        startedAt,
        detail,
        ...extra,
      );
    } else {
      this.sql.exec(
        "UPDATE sessions SET task = ?, user_id = ?, state = ?, intent_key = ?, started_at = ?, detail = ? WHERE id = ?",
        task,
        userId,
        state,
        intentKey,
        startedAt,
        detail,
        id,
      );
    }
  }

  /** get returns one session by wboard's ID. */
  get(id: string): SessionRecord | undefined {
    return this.rows("id = ?", id)[0];
  }

  /** byNativeId returns the session a backend knows by this ID, if one is registered. */
  byNativeId(nativeId: string): SessionRecord | undefined {
    return this.rows("json_extract(detail, '$.nativeId') = ?", nativeId)[0];
  }

  /** byIntent returns the session started for an intent key, if one was. */
  byIntent(intentKey: string): SessionRecord | undefined {
    return this.rows("intent_key = ?", intentKey)[0];
  }

  /** forTask returns every session that worked on a task, oldest first, ended ones included. */
  forTask(task: string): SessionRecord[] {
    return this.rows("task = ?", task);
  }

  /** live returns the sessions that have not ended. */
  live(): SessionRecord[] {
    return this.rows(LIVE);
  }

  /**
   * unreviewed returns an adapter's recent writers that completed with a done link but have no reviewer of their own yet,
   * as a sync that ended before starting one leaves them (#150). It skips a writer whose task has a live session,
   * since its review could not start yet, and one whose next round's key is held or that a later reviewer covers.
   * Starting a review reserves its key, so each comes back at most until then.
   */
  unreviewed(adapter: string): SessionRecord[] {
    const since = this.now() - REVIEW_SWEEP_MS;
    const done = "state = 'completed' AND started_at >= ? AND json_extract(detail, '$.done') IS NOT NULL";
    const busy = new Set(this.live().map((record) => record.task));
    const missed = (record: SessionRecord) => {
      const { done } = record;
      if (record.adapter !== adapter || record.review || done === undefined || busy.has(record.task)) return false;
      const sessions = this.forTask(record.task);
      const round = roundAfter(record, done, sessions);
      return (
        round !== undefined &&
        !sessions.some((session) => session.review?.writer === record.id) &&
        !this.byIntent(reviewKey(record.task, done, round))
      );
    };
    return this.rows(done, since).filter(missed).slice(0, REVIEW_SWEEP_MAX);
  }

  /**
   * unacted returns an adapter's recent reviewers with a verdict that still need wboard: not yet acted on, a claim that
   * may have stalled, or a merge whose deploy check is still pending (#158).
   */
  unacted(adapter: string): SessionRecord[] {
    const since = this.now() - REVIEW_SWEEP_MS;
    const where = "state = 'completed' AND started_at >= ? AND json_extract(detail, '$.review.verdict') IS NOT NULL";
    const waiting = (record: SessionRecord) => record.adapter === adapter && awaitsAction(record.review);
    return this.rows(where, since).filter(waiting).slice(0, REVIEW_SWEEP_MAX);
  }

  /** reviews returns each task's latest review or fix as its card shows it (#158). */
  reviews(): Record<string, CardReview> {
    const where =
      "started_at >= ? AND (json_extract(detail, '$.review') IS NOT NULL OR json_extract(detail, '$.fixes') IS NOT NULL)";
    return reviewsByTask(this.rows(where, this.now() - REVIEW_CARD_MS));
  }

  /**
   * add registers a new session. It throws if the ID or intent key is taken, and never replaces a session. The run and
   * its reserved budget are logged in the same transaction.
   */
  add(record: SessionRecord): void {
    this.log.atomically(() => {
      this.save(record, true);
      this.log.claimed(record);
    });
  }

  /** update applies one reading to a session and returns it, or undefined if there is no such session. */
  update(id: string, change: SessionUpdate): SessionRecord | undefined {
    const record = this.get(id);
    if (!record) return undefined;
    const now = this.now();
    const moved = change.move ? nextState(record.state, change.move) : undefined;
    const review = change.review && !isFinal(record.state) ? change.review : record.review;
    const acted = review && change.act ? applyAction(review, change.act) : review;
    const next: SessionRecord = {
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
    this.log.atomically(() => {
      this.save(next, false);
      this.log.moved(record, next);
    });
    return next;
  }

  /**
   * endForTask ends the live sessions on a task whose lease just ended, except reviewers (#140) and fixers (#158). A release means the
   * holder finished, so the session completed; a lapsed lease means nobody heard from it, so it is lost, never completed.
   */
  endForTask(task: string, endedBy: Extract<EndedBy, "release" | "lease-expiry">): SessionRecord[] {
    const state = endedBy === "release" ? "completed" : "lost";
    const reason = endedBy === "release" ? "the task was released" : "its lease lapsed without a heartbeat";
    // A reviewer holds no lease, so a lease ending is not its end: cloud sync ends it with its verdict and stops it.
    // A fixer holds none either (#158): sync ends it when its turn ends and stops its session, so its credential goes.
    const holders = this.rows(`task = ? AND ${LIVE}`, task).filter((record) => !record.review && !record.fixes);
    return holders.flatMap((record) => this.update(record.id, { move: { state, endedBy, reason } }) ?? []);
  }
}
