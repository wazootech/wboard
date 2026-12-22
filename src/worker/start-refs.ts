import { startTerms, type StartTermsInput, type StartTermsResult } from "@/core/delegation/start-terms.ts";
import type { WorkItemRef } from "@/core/scm/types.ts";

/**
 * shownTerms is a Start's terms with the work item's reference, or without it when the hash the person saw is of those:
 * a preview whose repository read failed must not cost them a second click.
 */
export function shownTerms(input: StartTermsInput, item: WorkItemRef | undefined, seen?: string): StartTermsResult {
  const referred = startTerms({ ...input, ...(item && { item }) });
  if (!item || seen === undefined || !referred.ok || referred.view.termsHash === seen) return referred;
  const plain = startTerms(input);
  return plain.ok && plain.view.termsHash === seen ? plain : referred;
}
