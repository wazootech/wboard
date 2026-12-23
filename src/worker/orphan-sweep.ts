import { RETRACT_HARD_MS } from "@/backend/review-policy/retract.ts";
import type { Internal } from "@/worker/internal.ts";
import { spendFrom } from "@/worker/spend-line.ts";

/**
 * sweepOrphans fails each live run of a retracted delegation whose backend is not configured, as when the cloud
 * settings were removed. Nothing can stop it, and a reviewer or a fixer holds no lease to lapse, so it would block its
 * work item for good. It waits as long as a failing stop is retried, and never says the run was stopped.
 */
export async function sweepOrphans(internal: Internal, adapters: readonly string[], now: number): Promise<void> {
  for (const run of await internal.live()) {
    if (adapters.includes(run.adapter) || !run.delegation) continue;
    try {
      const at = await internal.retractedAt?.(run.delegation);
      if (at === undefined || now - at <= RETRACT_HARD_MS) continue;
      const reason = "retraction: no backend is configured here that can stop it";
      await internal.update(run.id, { move: { state: "failed", endedBy: "adapter", reason, cause: "timeout" } });
      if (run.nativeId) await internal.recordSpend(spendFrom(run, run.usage, now));
      await internal.lease("release", { task: run.task, session: run.id });
    } catch (error) {
      console.warn("wboard orphan:", run.id, String(error));
    }
  }
}
