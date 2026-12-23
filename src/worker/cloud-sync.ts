import { runFacts } from "@/core/spend.ts";
import type { BackendAdapter } from "@/backend/contract.ts";
import { endRetracted } from "@/backend/review-policy/retract.ts";
import { readFixer, readReviewer } from "@/backend/review-policy/record.ts";
import { type ReviewSettings, startReview } from "@/backend/review-policy/reviewer.ts";
import { isFinal, transitionFor } from "@/core/lifecycle.ts";
import type { RunRecord } from "@/core/run.ts";
import { deliverMessages } from "@/worker/cloud-delivery.ts";
import { rotateFixer } from "@/worker/fixer-rotate.ts";
import { actOnReview } from "@/worker/review-act.ts";
import { sweepActions } from "@/worker/review-followup.ts";
import { expireReviewer, isNotFound, sweepMissedReviews } from "@/worker/review-sweep.ts";
import type { Internal } from "@/worker/internal.ts";
import type { MessageAccess } from "@/worker/message-access.ts";
import { sealRun } from "@/worker/seal-run.ts";
import { sweepSeals } from "@/worker/seal-sweep.ts";
import { spendFrom } from "@/worker/spend-line.ts";

/** NEVER_STARTED_MS is how long a reservation may wait for its paid session before wboard gives up on it. */
export const NEVER_STARTED_MS = 10 * 60_000;

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** SyncDeps is what syncing one org's cloud sessions needs. */
export interface SyncDeps {
  adapter: BackendAdapter;
  internal: Internal;
  now: () => number;
  /** messages is the org's message store; with it, sync delivers queued messages to live sessions (#105). */
  messages?: MessageAccess;
  /** review starts a reviewer when a session reports its pull request done (#140). Without it, review is off. */
  review?: ReviewSettings;
  /** acted holds the reviewers acted on this tick, so no review is acted on twice in one tick (#158). */
  acted?: Set<string>;
}

/**
 * syncSession reads one session at its backend and records what it found: its state, its usage and spend, and its
 * lease, renewed while it lives and released once it ends. An ended session is also stopped, which removes its vault.
 * A session that ends with a done report keeps its link and gets a reviewer for the pull request's next round; a reviewer ends with its
 * turn, its verdict is recorded, and wboard acts on it (#158). It says whether the session has ended.
 */
export async function syncSession(deps: SyncDeps, record: RunRecord): Promise<boolean> {
  const { adapter, internal } = deps;
  const lease = { task: record.task, session: record.id };
  const [status, usage] = await Promise.all([adapter.status(record.nativeId), adapter.usage?.(record.nativeId)]);
  // A reviewer works for nobody on the task, so messages to the task never reach it.
  if (!record.review) await deliverMessages(deps, record, status);
  const reading = record.review
    ? readReviewer(record.review, status)
    : { move: record.fixes ? readFixer(status) : transitionFor(status) };
  const done = status.report?.kind === "done" && !record.review ? status.report.detail : undefined;
  const facts = runFacts(status);
  const change = { ...reading, ...facts, ...(usage && { usage }), ...(done && { done }) };
  const updated = await internal.update(record.id, change);
  const ended = updated !== undefined && isFinal(updated.state);
  if (usage) await internal.recordSpend(spendFrom({ ...record, ...facts }, usage, ended ? deps.now() : undefined));
  if (!ended) {
    await internal.lease("renew", lease);
    if (updated?.fixes)
      await rotateFixer(deps, updated).catch((error) => console.warn("wboard rotate:", errorText(error)));
    return false;
  }
  await internal.lease("release", lease);
  await adapter.stop(record.nativeId).catch(() => {});
  // A failure to seal never fails the sync; the sweep tries again (#311).
  await sealRun(deps, updated).catch((error) => console.error("wboard seal:", errorText(error)));
  if (done && updated.state === "completed") await startReview(deps, updated, done);
  // A failure to act leaves the review unacted, and the next sync's sweep tries again.
  if (updated.review?.verdict && updated.state === "completed")
    await actOnReview(deps, updated).catch((error) => console.error("wboard act:", errorText(error)));
  return true;
}

/**
 * syncOrg syncs every live session of this backend in one org, fails reservations that never started, fails and stops
 * reviewers that ran too long, starts the reviews a past sync missed, and follows up on verdicts and merges (#158).
 */
export async function syncOrg(given: SyncDeps): Promise<number> {
  const deps: SyncDeps = { ...given, acted: given.acted ?? new Set<string>() };
  let synced = 0;
  for (const record of await deps.internal.live()) {
    if (record.adapter !== deps.adapter.id) continue;
    if (!record.nativeId) {
      if (deps.now() - record.startedAt < NEVER_STARTED_MS) continue;
      const move = {
        state: "failed" as const,
        endedBy: "adapter" as const,
        reason: "the session never started",
        cause: "timeout" as const,
      };
      await deps.internal.update(record.id, { move });
      await deps.internal.lease("release", { task: record.task, session: record.id });
      continue;
    }
    // A retracted delegation's run is stopped and settled here, so a stop that failed at retraction is retried (#269).
    const retractedAt = record.delegation
      ? await Promise.resolve(deps.internal.retractedAt?.(record.delegation)).catch(() => undefined)
      : undefined;
    if (retractedAt !== undefined) {
      const ended = await endRetracted(deps.adapter, deps.internal, record, deps.now(), retractedAt).catch(() => false);
      if (ended) synced++;
      continue;
    }
    // One session's error must not stop the rest; its next sync tries again, and its lease lapses if none succeeds.
    const sync = await syncSession(deps, record).then(
      (ended) => {
        synced++;
        return { ended, lost: false };
      },
      (error: unknown) => {
        console.error("wboard sync:", record.id, errorText(error));
        return { ended: false, lost: isNotFound(error) };
      },
    );
    if (!sync.ended)
      await expireReviewer(deps, record, sync.lost).catch((error) => console.error("wboard expire:", errorText(error)));
  }
  await sweepMissedReviews(deps).catch((error) => console.error("wboard sweep:", errorText(error)));
  await sweepSeals(deps).catch((error) => console.error("wboard seal:", errorText(error)));
  await sweepActions(deps).catch((error) => console.error("wboard act sweep:", errorText(error)));
  return synced;
}
