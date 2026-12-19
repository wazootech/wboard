import { HOST_ADAPTER } from "@/backend/host-adapter.ts";
import { type AttemptRecord, attemptsOf } from "@/core/attempt.ts";
import type { RunRecord } from "@/core/run.ts";

/** StoredRun is a run as stored: a record from before `kind` or `attempts` has neither. */
export type StoredRun = Omit<RunRecord, "kind" | "attempts"> & {
  kind?: RunRecord["kind"];
  attempts?: AttemptRecord[];
};

/**
 * readRun reads a stored run in either shape: with no `kind`, a host run is `local` and any other is `cloud` (#293);
 * with no `attempts`, it gets the one attempt new code would have written (#294).
 */
export function readRun(raw: StoredRun): RunRecord {
  const kind = raw.kind ?? (raw.adapter === HOST_ADAPTER ? "local" : "cloud");
  return { ...raw, kind, attempts: attemptsOf(raw) };
}
