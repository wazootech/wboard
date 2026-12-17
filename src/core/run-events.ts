import type { FailureReason } from "@/core/log/enums.ts";
import type { EndedBy, SessionState } from "@/core/lifecycle.ts";

/**
 * failureReasonOf says why a run ended adversely, in the log's words (#195). A run that completed has none, and a
 * release is a holder finishing, so it has none either. A wboard stop is a `timeout` when its reason says so, else a
 * person's `human_stop`.
 */
export function failureReasonOf(state: SessionState, endedBy?: EndedBy, reason?: string): FailureReason | null {
  if (endedBy === "lease-expiry") return "lease_expired";
  if (endedBy === "stop") return /time(d)?[ -]?out/i.test(reason ?? "") ? "timeout" : "human_stop";
  if (state !== "failed") return null;
  return reason === "retries_exhausted" ? "provider_recovery_exhausted" : "session_death";
}
