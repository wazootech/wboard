import { parseTask } from "@/backend/managed-agents-map.ts";
import { readerFor } from "@/backend/review-policy/app-access.ts";
import type { ReviewFacts } from "@/backend/review-policy/facts.ts";
import { JSON_TYPE } from "@/backend/review-policy/files.ts";
import { githubGet } from "@/backend/review-policy/pull.ts";
import type { ReviewSettings } from "@/backend/review-policy/reviewer.ts";
import type { VerdictRecord } from "@/core/verdict/record.ts";
import type { LiveState } from "@/core/verdict/staleness.ts";
import { readBaseChanges } from "@/github/base-changes.ts";

/**
 * liveState is what a verdict's staleness is judged against (#326). With a record to merge it reads the base branch's
 * tip and what changed there since the review; a failed read throws. Without one the base is left unread.
 */
export async function liveState(
  settings: ReviewSettings,
  task: string,
  facts: ReviewFacts,
  record?: VerdictRecord,
): Promise<LiveState> {
  const state = { identity: facts.patchIdentity ?? null, paths: facts.paths, files: facts.files ?? [] };
  if (!record) return { ...state, baseTip: "", baseChanges: undefined };
  const ref = parseTask(task);
  if (!ref || !facts.baseRef) throw new Error("the base branch is unknown");
  const read = await readerFor(settings, ref.repo, ref.owner);
  const branch = await githubGet(read, ref, `/branches/${encodeURIComponent(facts.baseRef)}`, JSON_TYPE);
  const tip = ((await branch.json()) as { commit?: { sha?: unknown } }).commit?.sha;
  if (typeof tip !== "string" || tip === "") throw new Error("GitHub gave no tip for the base branch");
  const baseChanges = await readBaseChanges(read, ref, record.coverage.syncBase, tip);
  return { ...state, baseTip: tip, baseChanges };
}
