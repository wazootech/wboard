import type { SyncDeps } from "@/worker/cloud-sync.ts";
import { SEAL_SWEEP_MAX, sealRun } from "@/worker/seal-run.ts";

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * turnOf picks the requests this tick retries: up to half the slots, more when other runs leave them free. Each
 * minute starts one further on, so requests that keep failing don't hold the others back.
 */
function turnOf<T>(requested: T[], others: number, now: number): T[] {
  const slots = Math.max(SEAL_SWEEP_MAX / 2, SEAL_SWEEP_MAX - others);
  const at = requested.length ? Math.floor(now / 60_000) % requested.length : 0;
  return [...requested.slice(at), ...requested.slice(0, at)].slice(0, slots);
}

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
  const waiting = await internal.unsettled(deps.adapter.id, await internal.sealsSince());
  const turn = turnOf(requested, waiting.length, deps.now());
  for (const run of turn)
    await sealRun(deps, run, { force: true }).catch((error) =>
      console.error("wboard recapture:", run.id, errorText(error)),
    );
  const others = waiting.filter((run) => !turn.some((asked) => asked.id === run.id));
  for (const run of others.slice(0, SEAL_SWEEP_MAX - turn.length))
    await sealRun(deps, run).catch((error) => console.error("wboard seal:", run.id, errorText(error)));
}
