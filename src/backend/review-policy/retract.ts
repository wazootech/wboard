import type { BackendAdapter, Usage } from "@/backend/contract.ts";
import { openingSpend } from "@/backend/records.ts";
import { stopSession } from "@/backend/review-policy/stop.ts";
import { isFinal } from "@/core/lifecycle.ts";
import type { SessionRecord } from "@/core/session.ts";
import type { Internal } from "@/worker/internal.ts";
import { spendFrom } from "@/worker/spend-line.ts";

/**
 * endRetracted ends a live run whose delegation was retracted (#269): it reads the usage, stops the backend session,
 * ends the record `stopped` with reason `retraction` in the same update as the usage, closes its spend line, and
 * releases its lease. A failed usage read does not keep the run alive. It says whether the run ended; a failed stop
 * leaves it live, and the next sync tries again.
 */
export async function endRetracted(
  adapter: BackendAdapter | undefined,
  internal: Internal,
  run: SessionRecord,
  now: number,
): Promise<boolean> {
  let usage: Usage | undefined;
  const { nativeId } = run;
  if (adapter && nativeId) {
    usage = await Promise.resolve()
      .then(() => adapter.usage?.(nativeId))
      .catch(() => undefined);
    if (await stopSession(adapter, nativeId)) return false;
  }
  const move = { state: "stopped" as const, endedBy: "stop" as const, reason: "retraction" };
  await internal.update(run.id, { move, ...(usage && { usage }) });
  if (nativeId) await internal.recordSpend(spendFrom(run, usage, now));
  await internal.lease("release", { task: run.task, session: run.id });
  return true;
}

/**
 * recordOpened opens a started run's spend line, unless its record had already ended: that session is stopped and no
 * line is left open. It says whether the run was stopped.
 */
export async function recordOpened(
  adapter: BackendAdapter,
  internal: Internal,
  record: SessionRecord,
  updated: SessionRecord | undefined,
  nativeId: string,
): Promise<boolean> {
  if (await stopIfEnded(adapter, updated, nativeId)) return true;
  await internal.recordSpend(openingSpend(record, nativeId));
  return false;
}

/**
 * stopIfEnded stops a session that started after its record ended, as when a retraction landed while it was starting.
 * It says whether the record had ended, so the caller does not renew its lease.
 */
export async function stopIfEnded(
  adapter: BackendAdapter,
  record: SessionRecord | undefined,
  nativeId: string,
): Promise<boolean> {
  if (!record || !isFinal(record.state)) return false;
  const failure = await stopSession(adapter, nativeId);
  if (failure) console.warn("wboard: could not stop a session that started after its run ended", record.id);
  return true;
}
