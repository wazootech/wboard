import type { SyncDeps } from "@/worker/cloud-sync.ts";
import { SEAL_SWEEP_MAX, sealRun } from "@/worker/seal-run.ts";

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * sweepSeals seals the ended write runs that have no seal yet, or whose latest seal is still missing, ten a tick. It
 * covers every ending that never passes through syncSession: a lease release or lapse, a retraction, a run that never
 * started, and a host run whose host went silent (#311). One run's failure never stops the rest.
 */
export async function sweepSeals(deps: SyncDeps): Promise<void> {
  const { internal } = deps;
  if (!deps.review || !internal.sealsSince || !internal.unsettled) return;
  // A person's recapture request goes first, and forces a new seal over the failed one (#313).
  const requested = ((await internal.recaptures?.()) ?? []).filter((run) => run.adapter === deps.adapter.id);
  for (const run of requested.slice(0, SEAL_SWEEP_MAX))
    await sealRun(deps, run, { force: true }).catch((error) =>
      console.error("wboard recapture:", run.id, errorText(error)),
    );
  const from = await internal.sealsSince();
  for (const run of (await internal.unsettled(deps.adapter.id, from)).slice(
    0,
    Math.max(0, SEAL_SWEEP_MAX - requested.length),
  ))
    await sealRun(deps, run).catch((error) => console.error("wboard seal:", run.id, errorText(error)));
}
