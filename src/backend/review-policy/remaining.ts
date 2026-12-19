import { SESSION_CAP_CENTS } from "@/backend/records.ts";
import type { SessionRecord } from "@/core/session.ts";
import type { Internal } from "@/worker/internal.ts";

/**
 * delegationLeft is the cap a reviewer or fixer under this run's delegation may have (#268): what the delegation has
 * left of its ceiling, never more than one session's cap. It is undefined when the run has no delegation or the
 * delegation is unknown, and then nothing is paid for.
 */
export async function delegationLeft(internal: Internal, run: SessionRecord): Promise<number | undefined> {
  if (!run.delegation) return undefined;
  const spend = await internal.delegationSpend(run.delegation);
  // An ended cloud run that started but has no cost reading counts at its cap (`unknownRuns` reports them); a host run counts at $0.
  return spend && Math.min(SESSION_CAP_CENTS, spend.remainingCents);
}
