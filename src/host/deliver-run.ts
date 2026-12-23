import { agentFor } from "@/agent/registry.ts";
import { LEFT_BEHIND, NOT_STARTED } from "@/core/scm/host-failures.ts";
import { deliver } from "@/host/deliver.ts";
import type { Asked } from "@/host/deliver-text.ts";
import { failureSaid } from "@/host/failures.ts";
import type { Running } from "@/host/headless.ts";
import type { Place } from "@/host/plan.ts";
import type { RunDeps } from "@/host/run.ts";
import type { RunMessage } from "@/presence/run-wire.ts";

/** A host run's delivery (#399): the run stays stoppable while it goes, and it never throws. */

/** Outcome is the pull request a run's work is in, or what the server is told of why there is none. */
export type Outcome = { url: string } | { reason: string };

/** deliverRun delivers a finished writer's or fixer's work, asked for by an agent that only edits files. */
export async function deliverRun(
  message: RunMessage,
  place: Place,
  asked: Asked,
  heldOpen: boolean | undefined,
  deps: RunDeps,
): Promise<Outcome> {
  const { id, harness, role } = message;
  const { changes } = deps;
  if (heldOpen) return { reason: LEFT_BEHIND };
  if (!changes) return { reason: NOT_STARTED };
  // The program has ended; this stands in for it, so a stop from the board still finds the run.
  let stopped = false;
  const done = Promise.resolve({ code: 0, stdout: "", stderr: "" });
  const running: Running = { done, kill: () => void (stopped = true) };
  deps.running.set(id, running);
  deps.report({ type: "status", id, state: "running" });
  try {
    const url = await deliver({
      place,
      run: id,
      agent: agentFor(harness).agent,
      ...(role.kind === "fixer" && { pullRequest: role.pullRequest }),
      asked,
      changes,
      log: deps.log,
      stopped: () => stopped,
    });
    return { url };
  } catch (error) {
    return { reason: failureSaid(id, error, deps.log) };
  } finally {
    deps.running.delete(id);
  }
}
