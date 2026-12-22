import { type MergeMark, OVERRIDE_CATEGORIES, STOPPED_ACTING, UNCONFIRMED_MERGE } from "@/core/log/override.ts";
import { MAX_WHY } from "@/core/seal/waiver.ts";
import { PATCH_PREFIX } from "@/core/verdict/diff-hash.ts";
import type { EventLog } from "@/worker/event-log.ts";
import type { Signing } from "@/worker/override-store.ts";

/** MergeSeen is the merged pull request a person would record on, as the Worker read it. */
export interface MergeSeen {
  headSha: string;
  patchIdentity: string;
  mergeSha: string;
}

/** Decided is what of a decision says whether its merge may be recorded on. */
export interface Decided {
  /** verdict is the verdict record the gate decided from, when it named one. */
  verdict?: { headSha: string; patchIdentity: string | null };
  /** reason is the gate's line. */
  reason: string;
  /** mergeAttempted is the action's: undefined on one stored before the flag, whose reason then has to tell. */
  mergeAttempted?: boolean;
}

/** mayHaveMerged is true when wboard tried to merge for this decision and nothing shows it did not. */
const mayHaveMerged = ({ mergeAttempted, reason }: Decided): boolean =>
  mergeAttempted ?? [UNCONFIRMED_MERGE, STOPPED_ACTING].some((text) => reason.includes(text));

/** recordedAfterMerge lists the runs whose own pilot has recorded an override after the merge, in one query. */
export const recordedAfterMerge = (log: EventLog): Set<string> =>
  new Set(
    log.sql
      .exec(
        `SELECT run_id FROM events WHERE kind = ? AND json_extract(envelope, '$.detail.after_merge') = 1
         AND json_extract(envelope, '$.detail.own_run') = 1`,
        "gate_overridden",
      )
      .toArray()
      .map((row) => String(row.run_id)),
  );

/** wboardMerged is true when a run's log says wboard merged at this commit. */
const wboardMerged = (log: EventLog, mergeSha: string): boolean =>
  log.sql
    .exec(
      "SELECT 1 FROM events WHERE kind = ? AND json_extract(envelope, '$.detail.merge_sha') = ?",
      "merge_recorded",
      mergeSha,
    )
    .toArray().length > 0;

/**
 * mergeRefusal says why a merged pull request may not be recorded on: wboard made the merge, or may have, or what merged
 * is not what the decision's verdict record is about.
 */
export function mergeRefusal(log: EventLog, decided: Decided, seen: MergeSeen): string | undefined {
  if (wboardMerged(log, seen.mergeSha)) return "wboard made this merge itself; it cannot be overridden";
  if (mayHaveMerged(decided))
    return "wboard may have made this merge itself: it tried to, and nothing shows it did not";
  const { verdict } = decided;
  if (!verdict) return "no verdict record for this decision, so a merged pull request cannot be recorded on";
  if (verdict.headSha !== seen.headSha) return "the merged head is not the one the decision's verdict record is about";
  if (verdict.patchIdentity !== seen.patchIdentity)
    return "the merged patch is not the one the decision's verdict record is about";
  return undefined;
}

/** markDetail is what a record made after a merge adds to its event. */
export const markDetail = (merge: MergeMark | undefined) =>
  merge && { after_merge: true, merge_sha: merge.sha, merged_by_self: merge.bySelf };

/**
 * problemWith says why the words or the patch may not be recorded. The object checks them itself: an event's detail can
 * never be redacted, so nothing else may get into it.
 */
export function problemWith({ reasonCategory, headSha, patchIdentity, why, merge }: Signing): string | undefined {
  if (!(OVERRIDE_CATEGORIES as readonly unknown[]).includes(reasonCategory)) return "not a reason category";
  const shas: unknown[] = merge ? [headSha, merge.sha] : [headSha];
  if (!shas.every((sha) => typeof sha === "string" && /^[0-9a-f]{40}$/.test(sha))) return "not a commit SHA";
  const hex = typeof patchIdentity === "string" && patchIdentity.startsWith(PATCH_PREFIX);
  if (!hex || !/^[0-9a-f]{64}$/.test(patchIdentity.slice(PATCH_PREFIX.length))) return "not a patch identity";
  if (typeof why !== "string" || !why.trim() || why.length > MAX_WHY) return `why is 1 to ${MAX_WHY} characters`;
  return undefined;
}
