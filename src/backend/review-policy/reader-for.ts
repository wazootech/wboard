import type { ReviewSettings } from "@/backend/review-policy/reviewer.ts";

/**
 * readerFor is how a review reads one of the org's repositories: with an App token when the App is set, else with the
 * merge credential when `mergeOwner` is the org, else with the read-only token, else anonymously.
 */
export const readerFor = (
  settings: ReviewSettings,
  repo: string,
  mergeOwner?: string,
): ReturnType<ReviewSettings["reader"]> => settings.reader(repo, mergeOwner);
