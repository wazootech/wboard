import { checkAllowlist } from "@/backend/review-policy/allowlist.ts";
import { readerFor } from "@/backend/review-policy/reader-for.ts";
import type { RepoReader } from "@/core/scm/repo-reader.ts";
import { isTransient } from "@/core/scm/transient.ts";
import type { ReviewSettings } from "@/backend/review-policy/reviewer.ts";
import type { RunRecord } from "@/core/run.ts";
import { INSIDE, ourWords } from "@/backend/our-words.ts";

/** REVIEW_RETRY_MS is how long after its writer ended a review is retried for a transient GitHub failure (#183). */
export const REVIEW_RETRY_MS = 30 * 60_000;

/** AllowlistRefusal is why a review may not start now. With `retry`, trying again on a later tick may work. */
export interface AllowlistRefusal {
  reason: string;
  retry: boolean;
}

/**
 * windowed is a refusal for a failure: a retry while a transient failure is within REVIEW_RETRY_MS of the writer's
 * end, and otherwise a refusal, which says how long it was tried when it was transient.
 */
function windowed(reason: string, transient: boolean, writer: RunRecord, now: number): AllowlistRefusal {
  if (!transient) return { reason, retry: false };
  const waited = now - (writer.endedAt ?? writer.startedAt);
  if (waited <= REVIEW_RETRY_MS) return { reason, retry: true };
  return { reason: `${reason} (tried for ${REVIEW_RETRY_MS / 60_000} minutes)`, retry: false };
}

/**
 * allowlistRefusal reads the org's allowlist for a reviewer model. It returns nothing when the model may run, a
 * refusal that fails the review at once, or a retry while a transient failure is within REVIEW_RETRY_MS of the
 * writer's end; past it the failure is a refusal that says how long it was tried.
 */
export async function allowlistRefusal(
  model: string,
  settings: ReviewSettings,
  writer: RunRecord,
  now: number,
): Promise<AllowlistRefusal | undefined> {
  const check = await checkAllowlist(model, settings.allowedModels);
  if (check.kind === "allowed") return undefined;
  return windowed(check.reason, check.kind === "retry", writer, now);
}

/**
 * reviewRead gets how a review reads the pull request's repository, before anything is reserved: a transient failure
 * to get an App token is a retry within the same window as the allowlist's, and any other a refusal (#183).
 */
export async function reviewRead(
  settings: ReviewSettings,
  repo: string,
  writer: RunRecord,
  now: number,
): Promise<RepoReader | AllowlistRefusal> {
  try {
    return await readerFor(settings, repo);
  } catch (error) {
    const reason = `wboard could not get a GitHub token: ${ourWords(error, INSIDE)}`;
    return windowed(reason, isTransient(error), writer, now);
  }
}
