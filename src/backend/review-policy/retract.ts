import type { BackendAdapter, Usage } from "@/backend/contract.ts";
import { openingSpend } from "@/backend/records.ts";
import { stopSession } from "@/backend/review-policy/stop.ts";
import { isNotFound } from "@/worker/review-sweep.ts";
import { isFinal } from "@/core/lifecycle.ts";
import { REVIEWER_HARD_MS } from "@/core/reviewer-limits.ts";
import type { RunRecord } from "@/core/run.ts";
import type { Internal } from "@/worker/internal.ts";
import { spendFrom } from "@/worker/spend-line.ts";

/** RETRACT_HARD_MS is how long after a retraction wboard retries a failing stop before it gives the run up. */
export const RETRACT_HARD_MS = REVIEWER_HARD_MS;

/** gaveUp is the reason on a run whose stop still failed RETRACT_HARD_MS after its retraction. */
const gaveUp = `retraction: stopping it failed for ${RETRACT_HARD_MS / 60_000} minutes`;

/**
 * endRetracted ends a live run whose delegation was retracted at `retractedAt` (#269): it reads the usage, stops the
 * backend session, ends the record `stopped` with reason `retraction` in the same update as the usage, closes its
 * spend line, and releases its lease. A failed usage read does not keep the run alive. It says whether the run ended.
 *
 * It leaves the run live when no adapter can stop it, or when it has no session yet: the Start stops it once it has
 * one. A failed stop leaves it live too, with its lease renewed, and the next sync tries again. RETRACT_HARD_MS after
 * the retraction it fails the run instead, so it never holds its work item for good; its budget caps the session.
 */
export async function endRetracted(
  adapter: BackendAdapter | undefined,
  internal: Internal,
  run: RunRecord,
  now: number,
  retractedAt: number,
  /** failed is told why the backend's stop failed. */
  failed?: (error: unknown) => void,
): Promise<boolean> {
  const { nativeId } = run;
  if (!adapter) {
    console.warn("wboard retract: no adapter can stop", run.id, run.adapter);
    return false;
  }
  if (!nativeId) return false;
  const read = await Promise.resolve()
    .then(() => adapter.usage?.(nativeId))
    .catch(() => undefined);
  const usage: Usage | undefined = read ?? run.usage;
  const failure = await stopSession(adapter, nativeId);
  const stopped = !failure || isNotFound(failure.error);
  if (!stopped) failed?.(failure.error);
  const lease = { task: run.task, session: run.id };
  if (!stopped && now - retractedAt <= RETRACT_HARD_MS) {
    console.warn("wboard retract: could not stop; retrying", run.id);
    await internal.lease("renew", lease);
    return false;
  }
  const move = stopped
    ? { state: "stopped" as const, endedBy: "stop" as const, reason: "retraction" }
    : { state: "failed" as const, endedBy: "adapter" as const, reason: gaveUp, cause: "timeout" as const };
  await internal.update(run.id, { move, ...(usage && { usage }) });
  await internal.recordSpend(spendFrom(run, usage, now));
  await internal.lease("release", lease);
  return true;
}

/**
 * recordOpened opens a started run's spend line, unless its record had already ended: that session is stopped and no
 * line is left open. It says whether the run was stopped.
 */
export async function recordOpened(
  adapter: BackendAdapter,
  internal: Internal,
  record: RunRecord,
  updated: RunRecord | undefined,
  nativeId: string,
): Promise<boolean> {
  if (await stopIfEnded(adapter, internal, updated, nativeId)) return true;
  await internal.recordSpend(openingSpend(record, nativeId));
  return false;
}

/**
 * stopIfEnded stops a session that started after its run ended or its delegation was retracted. A retracted run whose
 * stop fails stays live for sync to retry. It says whether it did, so the caller opens no spend line and renews no lease.
 */
export async function stopIfEnded(
  adapter: BackendAdapter,
  internal: Internal,
  record: RunRecord | undefined,
  nativeId: string,
): Promise<boolean> {
  if (!record) return false;
  if (isFinal(record.state)) {
    const failure = await stopSession(adapter, nativeId);
    if (failure) console.warn("wboard: could not stop a session that started after its run ended", record.id);
    return true;
  }
  // A failed read leaves the run to sync, which reads it again: it must not fail a Start whose session is running.
  const at = await Promise.resolve()
    .then(() => (record.delegation ? internal.retractedAt?.(record.delegation) : undefined))
    .catch(() => undefined);
  if (at === undefined) return false;
  // A failure here leaves the run live, which sync ends: it must not fail the Start either.
  await endRetracted(adapter, internal, record, Date.now(), at).catch(() =>
    console.warn("wboard retract: sync will end", record.id),
  );
  return true;
}
