import { parseTask } from "@/backend/managed-agents-map.ts";
import type { ReadEvent } from "@/core/log/types.ts";
import { contentHashOf } from "@/core/seal/hash.ts";
import { CAPTURE_DEADLINE_MS, isPartial, rollup, sealProblem, settlementOf } from "@/core/seal/rollup.ts";
import type { SettlementProjection } from "@/core/seal/rollup.ts";
import type { CheckpointSeal, SealScope, SealSettlement } from "@/core/seal/types.ts";
import type { RunRecord } from "@/core/run.ts";
import type { SealEvents } from "@/worker/seal-events.ts";
import { rebuildSettlements } from "@/worker/seal-rebuild.ts";
import { referredScopes } from "@/worker/seal-refs.ts";
import { createSealTables, loadAllSeals, loadSeals, saveSeal, sealsSince, supersededBy } from "@/worker/seal-rows.ts";
import { lastAttemptId, latestSeal, providerEndOf, sameScopes } from "@/worker/seal-run.ts";
import { createRunTables, readRuns } from "@/worker/run-tables.ts";
import type { SpendSql } from "@/worker/spend.ts";
import { Said } from "@/core/scm/transient.ts";

const ENDED = "('completed', 'failed', 'stopped', 'lost')";
const LATEST_MISSING = `EXISTS (SELECT 1 FROM seals x WHERE x.run_id = sessions.id
  AND NOT EXISTS (SELECT 1 FROM seals y WHERE y.supersedes_seal_id = x.id)
  AND EXISTS (SELECT 1 FROM json_each(x.detail, '$.scopes') j WHERE json_extract(j.value, '$.status') = 'missing'))`;

/** isFinal is true when a stored scope is final: ready, error, or missing past the deadline. */
function isFinal(scope: SealScope | undefined, late: boolean): boolean {
  return scope !== undefined && (scope.status !== "missing" || late);
}

/**
 * SealStore is the org's checkpoint seals in its PresenceObject. The `seals` table is a projection of the log, keyed by
 * `contentHash`, and insert-only: a recapture is a new row that supersedes the old one. Every write and its events
 * commit in one transaction, so a refused append undoes the row. v1 writes exactly one scope per seal.
 */
export class SealStore {
  constructor(
    private readonly sql: SpendSql,
    readonly events: SealEvents,
    private readonly now: () => number = Date.now,
  ) {
    createRunTables(sql);
    createSealTables(sql, now());
  }

  /** since is when the seals table was first created. A run that ended before it reads not_applicable. */
  since(): number {
    return sealsSince(this.sql);
  }

  /** forRun returns the run's seals, oldest first. */
  forRun(runId: string): CheckpointSeal[] {
    return loadSeals(this.sql, runId);
  }

  /** supersededBy reads the seal that replaced this one, if any. */
  supersededBy(id: string): CheckpointSeal | undefined {
    return supersededBy(this.sql, id);
  }

  /** run reads one run of the org, or undefined. */
  run(id: string): RunRecord | undefined {
    return readRuns(this.sql, "id = ?", [id])[0];
  }

  /**
   * capture stores a seal and logs it. It writes nothing when the run's latest seal has equal scopes, so a retry that
   * learns nothing adds no row and no event; the existing seal is returned. Otherwise the new row supersedes the latest.
   */
  capture(seal: CheckpointSeal, force = false): CheckpointSeal {
    const problem = sealProblem(seal);
    if (problem) throw new Said(`seal refused: ${problem}`);
    if (seal.scopes.length > 1) throw new Said("seal refused: v1 writes one scope per seal");
    if (seal.contentHash !== contentHashOf(seal)) throw new Said("seal refused: its content hash does not match");
    const run = this.run(seal.runId);
    if (!run) throw new Said(`seal refused: no run ${seal.runId}`);
    if (seal.org !== this.events.org()) throw new Said("seal refused: its org is not the log's");
    if (seal.delegationId !== run.delegation) throw new Said("seal refused: its delegation is not the run's");
    const prior = this.forRun(seal.runId);
    const latest = latestSeal(prior);
    const scopes = referredScopes(this.sql, seal.scopes, latest, run.id);
    // A `force` (a person's recapture, #313) writes a superseding seal even for equal scopes, and logs the settlement again.
    if (latest && !force && sameScopes(latest, seal)) return latest;
    // A slow failing read from an overlapping tick never replaces a settled seal.
    // A forced recapture over a seal that is not ready still stores its result, so a repeat failure is recorded.
    const replaceable = force && latest?.scopes[0]?.status !== "ready";
    if (latest && !replaceable && latest.scopes[0]?.status !== "missing" && seal.scopes[0]?.status === "missing")
      return latest;
    const linked = {
      ...seal,
      scopes,
      providerEnd: providerEndOf(run),
      attemptId: lastAttemptId(run),
      supersedesSealId: latest?.id ?? null,
    };
    const next = { ...linked, contentHash: contentHashOf(linked) };
    const clock = { endedAt: run.endedAt ?? next.capturedAt, now: next.capturedAt };
    // The state last recorded: the latest seal read at its own capture time, not the new seal's clock.
    const before = latest
      ? rollup(latest.scopes, { endedAt: clock.endedAt, now: latest.capturedAt })
      : settlementOf(prior, { ...clock, applicable: true }).state;
    const after = rollup(next.scopes, clock);
    return this.events.atomically(() => {
      saveSeal(this.sql, next);
      if (!latest) this.events.created(next, run.task);
      if (isFinal(next.scopes[0], clock.now - clock.endedAt > CAPTURE_DEADLINE_MS)) this.events.sealed(next, run.task);
      if (before !== after || force) {
        const readyCount = next.scopes.filter((s) => s.status === "ready").length;
        this.events.settled(next, run.task, { state: after, partial: isPartial(next.scopes), readyCount });
      }
      return next;
    });
  }

  /** settlement projects a run's seals. It is not_applicable for a legacy run, a reviewer, a run still going, or one that ended before `since()`. */
  settlement(run: RunRecord, now: number = this.now()): SettlementProjection {
    const ended = run.endedAt;
    const applicable = !!run.delegation && !run.legacy && !run.review && ended !== undefined && ended >= this.since();
    return settlementOf(this.forRun(run.id), { applicable, endedAt: ended ?? now, now });
  }

  /**
   * unsettled lists ended write runs of an adapter that ended at or after `from` (never before `since()`), with no seal
   * or whose latest seal has a missing scope. It joins by run ID in SQL, so RunStore is untouched.
   */
  unsettled(adapter: string, from: number): RunRecord[] {
    const where = `delegation IS NOT NULL AND legacy = 0 AND state IN ${ENDED}
      AND json_extract(detail, '$.adapter') = ? AND json_extract(detail, '$.review') IS NULL
      AND json_extract(detail, '$.endedAt') >= ?
      AND (NOT EXISTS (SELECT 1 FROM seals WHERE seals.run_id = sessions.id) OR ${LATEST_MISSING})`;
    const runs = readRuns(this.sql, where, [adapter, Math.max(from, this.since())]).filter((r) => parseTask(r.task));
    // Runs with no seal go first, so ones being retried never hold back a run that has not been tried.
    const fresh = (r: RunRecord) => this.forRun(r.id).length === 0;
    return [...runs.filter(fresh), ...runs.filter((r) => !fresh(r))];
  }

  /** rebuild recovers every run's settlement from the log's events and the seals table alone. */
  rebuild(events: readonly ReadEvent[]): Record<string, SealSettlement> {
    return rebuildSettlements(events, loadAllSeals(this.sql));
  }
}
