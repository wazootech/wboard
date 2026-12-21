import type { RunState } from "@/core/lifecycle.ts";
import type { EventKind } from "@/core/log/enums.ts";
import type { RunRecord } from "@/core/run.ts";
import type { SessionSpend } from "@/core/spend.ts";

/** RunLog is what the session and spend stores tell the log, inside the transaction of the write they record. */
export interface RunLog {
  /** atomically runs a store's write and its appends together, so a failed append rolls the write back. */
  atomically<T>(work: () => T): T;
  /** claimed records a new run and the budget reserved for it. */
  claimed(record: RunRecord): void;
  /** moved records what changed between two readings of one run. */
  moved(before: RunRecord, after: RunRecord): void;
  /** settled records a run's final spend, once. */
  settled(spend: SessionSpend): void;
}

/** quietLog records nothing, for a store with no log. */
export const quietLog: RunLog = { atomically: (work) => work(), claimed() {}, moved() {}, settled() {} };

/** ENDS is the event a run's final state logs. */
export const ENDS: Partial<Record<RunState, EventKind>> = {
  completed: "run_completed",
  failed: "run_failed",
  stopped: "run_stopped",
  lost: "run_lost",
};

/** claimDetail is what a `run_claimed` event says about the run, with its factory role when it has one (#421). */
export function claimDetail(run: RunRecord) {
  const role = run.factoryRole;
  return {
    adapter: run.adapter,
    kind: run.kind,
    ...(run.retryOf ? { retry_of: run.retryOf } : {}),
    ...(role ? { role: role.name, role_commit: role.sha, role_hash: role.promptHash } : {}),
  };
}
