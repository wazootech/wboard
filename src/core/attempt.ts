import { HOST_ADAPTER, hostPlace } from "@/backend/host-adapter.ts";
import type { PermissionBits } from "@/core/delegation/types.ts";
import type { FailureReason } from "@/core/log/enums.ts";
import { isFinal } from "@/core/lifecycle.ts";
import { failureReasonOf } from "@/core/run-events.ts";
import type { RunRecord } from "@/core/run.ts";

/** ATTEMPT_REASONS is the closed set of reasons an attempt starts. Only `initial` is written today. */
export const ATTEMPT_REASONS = ["initial", "steering_restart", "retry", "provider_recovery"] as const;

/** AttemptReason is why an attempt started. */
export type AttemptReason = (typeof ATTEMPT_REASONS)[number];

/** AttemptStatus is where an attempt is: running, or how it ended. */
export type AttemptStatus = "running" | "completed" | "failed" | "stopped" | "lost" | "superseded";

/** NativeStrength says how far to trust a native ID: `strong` when the backend minted it, `weak` when wboard did. */
export type NativeStrength = "strong" | "weak" | "none";

/** NativeRef points at the harness session of one attempt. A native ID is never matched across instances. */
export interface NativeRef {
  /** The adapter ID, or `login/machine` for a host. */
  instance: string;
  session?: string;
  strength: NativeStrength;
}

/** AttemptRecord is one execution try inside a run. A whole run is never called an attempt. */
export interface AttemptRecord {
  /** `${runId}.${ordinal}`. */
  id: string;
  runId: string;
  /** Starts at 1. */
  ordinal: number;
  reason: AttemptReason;
  status: AttemptStatus;
  /** The log's reason when it ended adversely. */
  terminationReason?: FailureReason;
  startedAt: number;
  endedAt?: number;
  started: {
    adapter: string;
    harness: string;
    model: string;
    /** The delegation's effective bits when the attempt started. A legacy run, with no delegation, has none. */
    ceiling?: PermissionBits;
    /**
     * Equal to `ceiling` today, because no harness fallback narrows it. A reviewer or fixer records its writer's
     * bits, the delegation it was reserved under, though it has no GitHub write access of its own.
     */
    effective?: PermissionBits;
  };
  native: NativeRef;
}

/** parseAttemptReason returns a known reason and throws on any other, so free text is never stored. */
export function parseAttemptReason(value: unknown): AttemptReason {
  const found = ATTEMPT_REASONS.find((reason) => reason === value);
  if (!found) throw new Error(`unknown attempt reason: ${String(value)}`);
  return found;
}

type Shape = Pick<RunRecord, "id" | "adapter" | "harness" | "model" | "startedAt" | "meta">;

/** firstAttempt is the one attempt a new run starts with. */
export function firstAttempt(run: Shape): AttemptRecord {
  const place = hostPlace(run.meta);
  const instance = run.adapter === HOST_ADAPTER && place ? `${place.login}/${place.machine}` : run.adapter;
  return {
    id: `${run.id}.1`,
    runId: run.id,
    ordinal: 1,
    reason: "initial",
    status: "running",
    startedAt: run.startedAt,
    started: { adapter: run.adapter, harness: run.harness, model: run.model },
    native: { instance, strength: "none" },
  };
}

/**
 * withNative records on a running first attempt where the run is placed and its harness session, once: strong for a
 * cloud ID, weak for a host's, which wboard minted. A later ID changes nothing, and an ended attempt never changes.
 */
export function withNative(attempts: AttemptRecord[], run: Shape & { nativeId: string }): AttemptRecord[] {
  const strength: NativeStrength = run.adapter === HOST_ADAPTER ? "weak" : "strong";
  const instance = firstAttempt(run).native.instance;
  return attempts.map((attempt, i) => {
    if (i !== 0 || attempt.status !== "running") return attempt;
    const { session } = attempt.native;
    const native =
      session || !run.nativeId ? { ...attempt.native, instance } : { instance, session: run.nativeId, strength };
    return { ...attempt, native };
  });
}

/** endAttempt ends the latest attempt when the run moved from live to final; a final run's attempts never change. */
export function endAttempt(before: RunRecord, after: RunRecord, attempts: AttemptRecord[]): AttemptRecord[] {
  if (isFinal(before.state) || !isFinal(after.state)) return attempts;
  const reason = failureReasonOf(after.endedBy, after.cause);
  return attempts.map((attempt, i) =>
    i !== attempts.length - 1
      ? attempt
      : {
          ...attempt,
          status: after.state as AttemptStatus,
          endedAt: after.endedAt,
          ...(reason && { terminationReason: reason }),
        },
  );
}

/** withBits snapshots the delegation's effective bits on a new run's first attempt. No bits leaves the run as it was. */
export function withBits<T extends Pick<RunRecord, "attempts">>(run: T, bits: PermissionBits | undefined): T {
  // A body posted by an older caller may carry no attempts at all.
  const [first, ...rest] = run.attempts ?? [];
  if (!bits || !first) return run;
  const started = { ...first.started, ceiling: bits, effective: bits };
  return { ...run, attempts: [{ ...first, started }, ...rest] };
}

/** StoredAttempts is a run as stored, possibly from before attempts. */
type StoredAttempts = Omit<RunRecord, "attempts" | "kind"> & { attempts?: AttemptRecord[] };

/** attemptsOf reads a stored run's attempts: a record with none gets the one new code would have written. */
export function attemptsOf(raw: StoredAttempts): AttemptRecord[] {
  if (raw.attempts?.length) return raw.attempts;
  const first = [firstAttempt(raw)];
  const named = withNative(first, raw);
  const live = { ...raw, state: "running" } as RunRecord;
  return endAttempt(live, raw as RunRecord, named);
}
