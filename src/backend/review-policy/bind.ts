import type { Material } from "@/backend/review-policy/material.ts";
import type { ReviewRecord } from "@/backend/review-policy/record.ts";
import { coveredFiles } from "@/core/verdict/staleness.ts";
import { syncHashOf } from "@/core/verdict/sync-hash.ts";

/**
 * bindMaterial binds a review record to what its reviewer was given: the head, whether anything was cut, and the
 * patch identity (#321). The identity fields stay off when the material had none. Nothing here fails a review.
 */
export function bindMaterial(review: ReviewRecord, material: Material): ReviewRecord {
  const { issueCut, diffCut } = material;
  const bound: ReviewRecord = { ...review, head: material.headSha, truncated: issueCut || diffCut, issueCut, diffCut };
  try {
    // Over every changed path, as staleness reads it: a rename's old path counts, with no blob.
    const { files, paths } = material;
    const syncHash = files && paths ? syncHashOf(coveredFiles(paths, files)) : undefined;
    if (material.patchIdentity) bound.patchIdentity = material.patchIdentity;
    if (material.baseSha) bound.baseSha = material.baseSha;
    if (material.syncBase) bound.syncBase = material.syncBase;
    if (syncHash) bound.syncHash = syncHash;
    // An uncut diff covers every path. Kept now, so a later failed read never records that nothing was covered (#326).
    const covered = material.covered ?? (diffCut ? undefined : material.paths);
    if (covered) bound.covered = covered;
  } catch (error) {
    console.warn("wboard identity:", review.pullRequest, error instanceof Error ? error.name : "failed");
  }
  return bound;
}
