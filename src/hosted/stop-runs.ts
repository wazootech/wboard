import type { BackendAdapter } from "@/backend/contract.ts";
import { endRetracted } from "@/backend/review-policy/retract.ts";
import type { Delegation } from "@/core/delegation/types.ts";
import { isFinal } from "@/core/lifecycle.ts";
import type { RunRecord } from "@/core/run.ts";
import { HostLinkError } from "@/worker/host-link.ts";
import type { Internal } from "@/worker/internal.ts";

/** whyLive is why a run is still live after its stop, in wboard's own words: a backend's error text never shows. */
function whyLive(run: RunRecord, adapter: BackendAdapter | undefined, failure: unknown): string {
  if (!adapter) return "no backend configured here can stop it";
  if (!run.nativeId) return "it is still starting, and is stopped once it has started";
  // A host link's 409 is wboard's own sentence: the host is offline and is told to stop when it reconnects.
  if (failure instanceof HostLinkError && failure.status === 409) return failure.message;
  return "the stop failed, and wboard tries again";
}

/**
 * stopLiveRuns ends each live run under a retracted delegation and returns why each one still live is. Such a run
 * stays live for the next sync.
 */
export async function stopLiveRuns(adapters: BackendAdapter[], internal: Internal, d: Delegation): Promise<string[]> {
  const runs = (await internal.forTask(d.granted.workItem)).filter((r) => r.delegation === d.id && !isFinal(r.state));
  const unstopped: string[] = [];
  for (const run of runs) {
    const adapter = adapters.find((a) => a.id === run.adapter);
    let failure: unknown;
    const at = d.retracted?.at ?? Date.now();
    const ended = await endRetracted(adapter, internal, run, Date.now(), at, (error) => (failure = error));
    if (!ended) unstopped.push(whyLive(run, adapter, failure));
  }
  return unstopped;
}
