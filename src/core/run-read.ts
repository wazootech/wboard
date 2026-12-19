import { HOST_ADAPTER } from "@/backend/host-adapter.ts";
import type { RunRecord } from "@/core/run.ts";

/** StoredRun is a run as stored: a record from before `kind` has none. */
export type StoredRun = Omit<RunRecord, "kind"> & { kind?: RunRecord["kind"] };

/** readRun reads a stored run in either shape: with no `kind`, a host run is `local` and any other is `cloud` (#293). */
export function readRun(raw: StoredRun): RunRecord {
  return { ...raw, kind: raw.kind ?? (raw.adapter === HOST_ADAPTER ? "local" : "cloud") };
}
