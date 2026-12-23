import { Said } from "@/core/scm/transient.ts";
import { githubWords } from "@/core/scm/note.ts";
import { parseTask } from "@/backend/managed-agents-map.ts";
import { binaryShasOf } from "@/backend/review-policy/binary-shas.ts";
import { MAX_PATHS } from "@/backend/review-policy/gate.ts";
import { pullIn } from "@/backend/review-policy/pull.ts";
import type { MergedPull } from "@/core/log/override.ts";
import type { RunRecord } from "@/core/run.ts";
import { ownChange } from "@/core/scm/own-change.ts";
import { headModesOf, known, repoIn, type RepoReader } from "@/core/scm/repo-reader.ts";
import { patchIdentityOf } from "@/core/verdict/diff-hash.ts";
import { movedTo } from "@/core/verdict/modes.ts";
import { Refused } from "@/web/delegation-routes.ts";

/** LivePatch is the run's pull request as it stands now: its head, and the patch identity a waiver binds to. */
export interface LivePatch {
  pullRequest: string;
  headSha: string;
  patchIdentity: string;
  merged?: MergedPull;
}

const noIdentity = (why: string) => new Refused(422, `no live patch identity: ${why}`);

/**
 * livePatch reads the run's own open pull request (a merged one too, with `mergedToo`) through `read`, the person's
 * reader, and computes its patch identity with the same reads the merge gate uses (`readFacts`), without the checks.
 * Anything it cannot read in full is a 422.
 */
export async function livePatch(
  run: Pick<RunRecord, "task" | "done" | "fixes">,
  read: RepoReader,
  mergedToo = false,
): Promise<LivePatch> {
  const pullRequest = run.done ?? run.fixes?.pullRequest;
  const ref = parseTask(run.task);
  const pull = pullRequest && pullIn(run.task, pullRequest);
  if (!ref || !pullRequest || !pull) throw noIdentity("the run reported no pull request in its repository");
  try {
    const change = { repo: await repoIn(read, `${ref.owner}/${ref.repo}`), id: String(pull) };
    const view = await read.reader.readChange(change);
    ownChange(view, run.task, mergedToo);
    const { merge } = view;
    if (view.status === "merged" && !merge) throw new Said("GitHub named no merge commit");
    const head = view.pin.head.id;
    const count = view.changedCount.state === "present" ? view.changedCount.value : undefined;
    if (count === undefined || count < 1 || count > MAX_PATHS) throw new Said("its changed files cannot be listed");
    const [{ files }, diff] = await Promise.all([
      read.reader.readChangedFiles(view.pin, count).then(known),
      read.reader.readDiff(view.pin),
    ]);
    const modes = await headModesOf(read, view.pin.head, movedTo(diff));
    const input = { diff, changedFiles: count, maxFiles: MAX_PATHS, binaryShas: binaryShasOf(files), modes };
    const patchIdentity = patchIdentityOf(input);
    if (!patchIdentity) throw new Said("its diff cannot be hashed");
    return { pullRequest, headSha: head, patchIdentity, ...(merge && { merged: merge }) };
  } catch (error) {
    throw noIdentity(githubWords(error));
  }
}
