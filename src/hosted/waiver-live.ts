import { parseTask } from "@/backend/managed-agents-map.ts";
import { binaryShasOf } from "@/backend/review-policy/binary-shas.ts";
import { headModes, readFiles } from "@/github/files.ts";
import { MAX_PATHS } from "@/backend/review-policy/gate.ts";
import { fixedDirectory } from "@/github/directory.ts";
import { githubGet } from "@/github/rest.ts";
import { pullIn } from "@/backend/review-policy/pull.ts";
import { readPull } from "@/github/pull.ts";
import type { MergedPull } from "@/core/log/override.ts";
import type { RunRecord } from "@/core/run.ts";
import { ownChange } from "@/core/scm/own-change.ts";
import { patchIdentityOf } from "@/core/verdict/diff-hash.ts";
import type { Fetch } from "@/core/fetch.ts";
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
 * livePatch reads the run's own open pull request (a merged one too, with `mergedToo`) with the person's token and
 * computes its patch identity with the same reads the merge gate uses (`readFacts`), without the checks. Anything it
 * cannot read in full is a 422.
 */
export async function livePatch(
  run: Pick<RunRecord, "task" | "done" | "fixes">,
  token: string,
  fetcher: Fetch,
  mergedToo = false,
): Promise<LivePatch> {
  const pullRequest = run.done ?? run.fixes?.pullRequest;
  const ref = parseTask(run.task);
  const pull = pullRequest && pullIn(run.task, pullRequest);
  if (!ref || !pullRequest || !pull) throw noIdentity("the run reported no pull request in its repository");
  const read = { fetch: fetcher, token };
  try {
    const directory = fixedDirectory(`${ref.owner}/${ref.repo}`);
    const view = await readPull(read, directory, { repo: directory.ref, id: String(pull) });
    ownChange(view, run.task, mergedToo);
    const { merge } = view;
    if (view.status === "merged" && !merge) throw new Error("GitHub named no merge commit");
    const [base, head] = [view.pin.base.id, view.pin.head.id];
    const count = view.changedCount.state === "present" ? view.changedCount.value : undefined;
    if (count === undefined || count < 1 || count > MAX_PATHS) throw new Error("its changed files cannot be listed");
    const range = `/compare/${base}...${head}`;
    const [{ files }, diff] = await Promise.all([
      readFiles(read, ref, base, head, count),
      githubGet(read, ref, range, "application/vnd.github.diff").then((r) => r.text()),
    ]);
    const modes = await headModes(read, ref, head, diff);
    const input = { diff, changedFiles: count, maxFiles: MAX_PATHS, binaryShas: binaryShasOf(files), modes };
    const patchIdentity = patchIdentityOf(input);
    if (!patchIdentity) throw new Error("its diff cannot be hashed");
    return { pullRequest, headSha: head, patchIdentity, ...(merge && { merged: merge }) };
  } catch (error) {
    throw noIdentity(error instanceof Error ? error.message : String(error));
  }
}
