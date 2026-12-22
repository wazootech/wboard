import { parseTask } from "@/backend/managed-agents-map.ts";
import { readerFor } from "@/backend/review-policy/reader-for.ts";
import type { ReviewFacts } from "@/backend/review-policy/facts.ts";
import type { ReviewSettings } from "@/backend/review-policy/reviewer.ts";
import { known, repoIn } from "@/core/scm/repo-reader.ts";
import type { VerdictRecord } from "@/core/verdict/record.ts";
import type { LiveState } from "@/core/verdict/staleness.ts";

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
  const state = { identity: facts.patchIdentity ?? null, paths: facts.paths, files: facts.files };
  if (!record) return { ...state, baseTip: "", baseChanges: undefined };
  // readFacts parsed this task to read the facts.
  const ref = parseTask(task)!;
  const read = await readerFor(settings, ref.repo, ref.owner);
  const repo = await repoIn(read, `${ref.owner}/${ref.repo}`);
  const tip = known(await read.reader.readBranchTip(repo, facts.baseRef));
  const baseChanges = await read.reader.readBaseChanges({ repo, id: record.coverage.syncBase }, tip);
  return { ...state, baseTip: tip.id, baseChanges };
}
