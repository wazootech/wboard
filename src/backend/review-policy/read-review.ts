import { readVerdict, type ReviewReport } from "@/backend/review-policy/verdict.ts";
import { sha256Hex } from "@/core/log/hash.ts";
import { findingsMeta } from "@/core/verdict/finding-meta.ts";

/**
 * readReview is readVerdict plus what the server may see of the findings: their counts, severities and locations, and
 * the SHA-256 of the message as read. It reads the findings where the text is read, and never keeps the text.
 */
export function readReview(text: string): ReviewReport | undefined {
  const review = readVerdict(text);
  return review && { ...review, findings: findingsMeta(text), outputHash: sha256Hex(text) };
}
