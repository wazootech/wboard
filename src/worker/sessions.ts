import type { Usage } from "@/backend/contract.ts";
import { type EndedBy, isFinal, nextState, type Transition } from "@/core/lifecycle.ts";
import { type CardReview, reviewsByTask } from "@/backend/review-policy/card.ts";
import { reviewKey } from "@/backend/review-policy/pull.ts";
import {
  applyAction,
  awaitsAction,
  type ReviewAction,
  type ReviewRecord,
  roundAfter,
} from "@/backend/review-policy/record.ts";
import type { SessionRecord } from "@/core/session.ts";
import type { SpendSql } from "@/worker/spend.ts";

/** SessionUpdate is what a reading of a session can change: its state, usage, and when it was last heard from. */
export interface SessionUpdate {
  move?: Transition;
  usage?: Usage;
  url?: string;
  /** The backend's ID, once a reserved session has started there. Set once; later values are ignored. */
  nativeId?: string;
  meta?: SessionRecord["meta"];
  /** A reviewer's record with its verdict, once it gives one (#140). Ignored for a session that has ended. */
  review?: ReviewRecord;
  /** The pull request link a writer reported done with (#150). Set once, while the session is live. */
  done?: string;
  /** What wboard did with a reviewer's verdict (#158). Applied even once the reviewer ended, under its claim. */
  act?: ReviewAction;
  /** When the session's new GitHub token expires, once wboard rotated it (#183). Ignored once the session ended. */
  githubExpiresAt?: number;
}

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
  ) {
    sql.exec(`CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY, task TEXT NOT NULL, user_id INTEGER NOT NULL, state TEXT NOT NULL,
      intent_key TEXT NOT NULL UNIQUE, started_at INTEGER NOT NULL, detail TEXT NOT NULL)`);
    sql.exec("CREATE INDEX IF NOT EXISTS sessions_task ON sessions (task, state)");
  }

  private rows(where: string, ...bindings: (string | number)[]): SessionRecord[] {
    const rows = this.sql.exec(`SELECT detail FROM sessions WHERE ${where} ORDER BY started_at`, ...bindings);
    return rows.toArray().map((row) => JSON.parse(String(row.detail)) as SessionRecord);
  }

  private save(record: SessionRecord, verb = "INSERT OR REPLACE"): void {
    const { id, task, userId, state, intentKey, startedAt } = record;
    this.sql.exec(
      `${verb} INTO sessions (id, task, user_id, state, intent_key, started_at, detail)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      id,
      task,
      userId,
      state,
      intentKey,
      startedAt,
      JSON.stringify(record),
    );
  }

  /** get returns one session by wboard's ID. */
  get(id: string): SessionRecord | undefined {
    return this.rows("id = ?", id)[0];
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

  /** add registers a new session. It throws if the ID or intent key is taken, and never replaces a session. */
  add(record: SessionRecord): void {
    this.save(record, "INSERT");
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
    this.save(next);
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
