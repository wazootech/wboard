import { checkAllowlist } from "@/backend/review-policy/allowlist.ts";
import type { ReviewSettings } from "@/backend/review-policy/reviewer.ts";
import type { SessionRecord } from "@/core/session.ts";

/** REVIEW_RETRY_MS is how long after its writer ended a review is retried for a transient GitHub failure (#183). */
export const REVIEW_RETRY_MS = 30 * 60_000;

/** AllowlistRefusal is why a review may not start now. With `retry`, trying again on a later tick may work. */
export interface AllowlistRefusal {
  reason: string;
  retry: boolean;
}

/**
 * allowlistRefusal reads the org's allowlist for a reviewer model. It returns nothing when the model may run, a
 * refusal that fails the review at once, or a retry while a transient failure is within REVIEW_RETRY_MS of the
 * writer's end; past it the failure is a refusal that says how long it was tried.
 */
export async function allowlistRefusal(
  model: string,
  settings: ReviewSettings,
  writer: SessionRecord,
  now: number,
): Promise<AllowlistRefusal | undefined> {
  const check = await checkAllowlist(model, settings.allowedModels);
  if (check.kind === "allowed") return undefined;
  if (check.kind === "refused") return { reason: check.reason, retry: false };
  const waited = now - (writer.endedAt ?? writer.startedAt);
  if (waited <= REVIEW_RETRY_MS) return { reason: check.reason, retry: true };
  return { reason: `${check.reason} (tried for ${REVIEW_RETRY_MS / 60_000} minutes)`, retry: false };
}
