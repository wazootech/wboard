import type { RunRecord } from "@/core/run.ts";
import type { EventLog } from "@/worker/event-log.ts";
import { handleOverrides, OVERRIDES_PATH } from "@/worker/override-route.ts";
import { runsForWriter } from "@/worker/writer-runs.ts";
import { readRuns } from "@/worker/run-tables.ts";
import { handleSealsAt, type SealStorage, SEALS_PATH } from "@/worker/seal-route.ts";
import { handleVerdictsAt, VERDICTS_PATH, verdictsAt } from "@/worker/verdict-route.ts";

/** isEvidencePath is true for the internal routes of checkpoint seals, verdicts and gate overrides. */
export function isEvidencePath(path: string): boolean {
  return [SEALS_PATH, VERDICTS_PATH, OVERRIDES_PATH].some((prefix) => path.startsWith(prefix));
}

/** handleEvidenceAt answers a seal, verdict or override request, so the Durable Object keeps one branch for them. */
export function handleEvidenceAt(request: Request, storage: SealStorage, log: EventLog): Promise<Response> {
  const path = new URL(request.url).pathname;
  if (path.startsWith(OVERRIDES_PATH)) {
    const runs = {
      get: (id: string) => readRuns(storage.sql, "id = ?", [id])[0],
      surelyOfItem: (review: RunRecord) => runsForWriter(storage.sql, review).filter((r) => !r.guessed),
      verdictHeads: (run: RunRecord) =>
        verdictsAt(storage.sql, log)
          .forWorkItem(run.task)
          .filter((v) => v.verifier.runId === run.id)
          .map((v) => v.headSha),
      verdict: (id: string) => verdictsAt(storage.sql, log).get(id),
    };
    return handleOverrides(request, log, runs, storage.kv);
  }
  return path.startsWith(SEALS_PATH)
    ? handleSealsAt(request, storage, log)
    : handleVerdictsAt(request, storage.sql, log);
}
