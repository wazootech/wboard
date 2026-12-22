import { reviewsByTask, type CardReview } from "@/backend/review-policy/card.ts";
import type { RunRecord } from "@/core/run.ts";
import type { CardEvidence } from "@/core/seal/view.ts";
import type { CardRepos } from "@/worker/card-repos.ts";
import type { Part, Placed } from "@/worker/placed.ts";

/** Read is what the runs of one name say, and when the run it is read from started. */
type Read<T> = (runs: RunRecord[]) => { value: T; at: number } | undefined;

/** partsOf reads each name's records whole, and again apart for each repository its runs have a row for (#250). */
function partsOf<T>(runs: readonly RunRecord[], repos: CardRepos, read: Read<T>): Placed<T> {
  const data: Record<string, T> = {};
  const at: Record<string, number> = {};
  const parts: Part<T>[] = [];
  for (const [task, there] of Map.groupBy(runs, (run) => run.task)) {
    const whole = read(there);
    if (whole) [data[task], at[task]] = [whole.value, whole.at];
    for (const [repo, own] of Map.groupBy(there, (run) => repos(run.id)?.repo)) {
      const said = repo === undefined ? undefined : read(own);
      if (repo === undefined || !said) continue;
      const rest = read(there.filter((run) => !own.includes(run)));
      const { keys } = repos(own[0]!.id)!;
      parts.push({ task, repo, keys, ...said, ...(rest && { rest: rest.value, restAt: rest.at }) });
    }
  }
  return { data, at, parts };
}

const latestStart = (runs: readonly RunRecord[]) => Math.max(...runs.map((run) => run.startedAt));

/** reviewParts reads each name's latest review or fix. */
export const reviewParts = (runs: readonly RunRecord[], repos: CardRepos): Placed<CardReview> =>
  partsOf(runs, repos, (there) => {
    const value = Object.values(reviewsByTask(there))[0];
    return value && { value, at: latestStart(there.filter((run) => run.review || run.fixes)) };
  });

/** evidenceParts reads the evidence of each name's latest writer (#313). */
export function evidenceParts(
  writers: readonly RunRecord[],
  repos: CardRepos,
  evidenceFor: (run: RunRecord) => CardEvidence | undefined,
): Placed<CardEvidence> {
  const found = new Map<string, CardEvidence | undefined>();
  return partsOf(writers, repos, (there) => {
    if (there.length === 0) return undefined;
    const latest = there.reduce((held, run) => (run.startedAt > held.startedAt ? run : held));
    if (!found.has(latest.id)) found.set(latest.id, evidenceFor(latest));
    const value = found.get(latest.id);
    return value && { value, at: latest.startedAt };
  });
}
