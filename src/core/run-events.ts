import type { FailureReason } from "@/core/log/enums.ts";
import type { Cause, EndedBy } from "@/core/lifecycle.ts";

const BY_CAUSE: Record<Cause, FailureReason> = {
  timeout: "timeout",
  retries_exhausted: "provider_recovery_exhausted",
  budget_reached: "budget_exhausted",
  session_death: "session_death",
};

/**
 * failureReasonOf says why a run ended adversely, in the log's words (#195), from the machine codes the moving code
 * set, never from prose. A lapsed lease is `lease_expired`; a run with no cause has no reason, unless a person stopped
 * it (`human_stop`).
 */
export function failureReasonOf(endedBy?: EndedBy, cause?: Cause): FailureReason | null {
  if (endedBy === "lease-expiry") return "lease_expired";
  if (cause) return BY_CAUSE[cause];
  return endedBy === "stop" ? "human_stop" : null;
}
