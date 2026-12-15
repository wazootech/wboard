import type { BackendAdapter, Usage } from "@/backend/contract.ts";
import { openingSpend } from "@/backend/records.ts";
import { readReviewer } from "@/backend/review-policy/record.ts";
import { type ReviewSettings, startReview } from "@/backend/review-policy/reviewer.ts";
import { isFinal, transitionFor } from "@/core/lifecycle.ts";
import type { SessionRecord } from "@/core/session.ts";
import { deliverMessages } from "@/worker/cloud-delivery.ts";
import type { Internal } from "@/worker/internal.ts";
import type { MessageAccess } from "@/worker/message-access.ts";

/** NEVER_STARTED_MS is how long a reservation may wait for its paid session before wboard gives up on it. */
export const NEVER_STARTED_MS = 10 * 60_000;

/** SyncDeps is what syncing one org's cloud sessions needs. */
export interface SyncDeps {
  adapter: BackendAdapter;
  internal: Internal;
  now: () => number;
  /** messages is the org's message store; with it, sync delivers queued messages to live sessions (#105). */
  messages?: MessageAccess;
  /** review starts a reviewer when a session reports its pull request done (#140). Without it, review is off. */
  review?: ReviewSettings;
}

/** spendFrom is a session's spend line with its latest usage, ended when the session is. */
function spendFrom(record: SessionRecord, usage: Usage, endedAt?: number) {
  const { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, activeSeconds } = usage;
  const counts = { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, activeSeconds };
  return { ...openingSpend(record, record.nativeId), ...counts, cents: usage.cents ?? 0, ...(endedAt && { endedAt }) };
}

/**
 * syncSession reads one session at its backend and records what it found: its state, its usage and spend, and its
 * lease, renewed while it lives and released once it ends. An ended session is also stopped, which removes its vault.
 * A session that ends with a done report gets a reviewer; a reviewer ends with its turn, and its verdict is recorded.
 */
export async function syncSession(deps: SyncDeps, record: SessionRecord): Promise<void> {
  const { adapter, internal } = deps;
  const lease = { task: record.task, session: record.id };
  const [status, usage] = await Promise.all([adapter.status(record.nativeId), adapter.usage?.(record.nativeId)]);
  // A reviewer works for nobody on the task, so messages to the task never reach it.
  if (!record.review) await deliverMessages(deps, record, status);
  const reading = record.review ? readReviewer(record.review, status) : { move: transitionFor(status) };
  const updated = await internal.update(record.id, { ...reading, ...(usage && { usage }) });
  const ended = updated !== undefined && isFinal(updated.state);
  if (usage) await internal.recordSpend(spendFrom(record, usage, ended ? deps.now() : undefined));
  if (!ended) return void (await internal.lease("renew", lease));
  await internal.lease("release", lease);
  await adapter.stop(record.nativeId).catch(() => {});
  if (status.report?.kind === "done" && !record.review && updated.state === "completed") {
    await startReview(deps, updated, status.report.detail);
  }
}

/** syncOrg syncs every live session of this backend in one org, and fails reservations that never started. */
export async function syncOrg(deps: SyncDeps): Promise<number> {
  let synced = 0;
  for (const record of await deps.internal.live()) {
    if (record.adapter !== deps.adapter.id) continue;
    if (!record.nativeId) {
      if (deps.now() - record.startedAt < NEVER_STARTED_MS) continue;
      const move = { state: "failed" as const, endedBy: "adapter" as const, reason: "the session never started" };
      await deps.internal.update(record.id, { move });
      await deps.internal.lease("release", { task: record.task, session: record.id });
      continue;
    }
    // One session's error must not stop the rest; its next sync tries again, and its lease lapses if none succeeds.
    await syncSession(deps, record).then(
      () => synced++,
      (error) => console.error("wboard sync:", record.id, error instanceof Error ? error.message : String(error)),
    );
  }
  return synced;
}
