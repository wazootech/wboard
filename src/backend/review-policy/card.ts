import { mayHaveMerged, objected } from "@/backend/review-policy/objection.ts";
import type { DeployCheck } from "@/backend/review-policy/record.ts";
import type { Verdict } from "@/backend/review-policy/verdict.ts";
import { isFinal } from "@/core/lifecycle.ts";
import type { CardRecord } from "@/core/verdict/card-record.ts";
import type { RunRecord } from "@/core/run.ts";

/**
 * A task's review as its card shows it (#158): where the review stands, and when a person must decide, why. It is read
 * from the latest reviewer or fixer session on the task.
 */

/** ReviewStatus is where a task's review stands. Only `needs-you` asks anything of a person. */
export type ReviewStatus = "reviewing" | "deciding" | "fixing" | "merged" | "needs-you" | "updated";

/** CardReview is a task's latest review or fix, for its card. */
export interface CardReview {
  pullRequest: string;
  round: number;
  status: ReviewStatus;
  verdict?: Verdict;
  /** summary is the reviewer's one-line summary of its findings. */
  summary?: string;
  /** reason says why, in a line a person can read: why they must decide, or what wboard did. */
  reason?: string;
  /** question is what a gap leaves for the person to decide (#251). */
  question?: string;
  /** pilot is the login of the person the task's sessions act for; the card needs them. */
  pilot: string;
  deploy?: DeployCheck;
  /** waiverId is the settlement waiver a merge relied on (#315). */
  waiverId?: string;
  /** stale is why the gate found the verdict record no longer holds; it shows on the record. */
  stale?: string;
  /** head is the commit the reviewer read. A pull request whose head has moved since was updated after the review. */
  head?: string;
  /** runId is the reviewer run the card was built from; a verdict record shows only when it is that run's. */
  runId?: string;
  /** override is the review run whose gate decision a person may record an override of (#439). */
  override?: string;
  /** overrideFor is whom that run acted for and when it started. Server only: the hosted board strips it. */
  overrideFor?: { userId: number; at: number };
  /** record is the pull request's latest verdict record as the card shows it (#323), joined where the board reads reviews. */
  record?: CardRecord;
}

/**
 * current is a card's review as of the task's live pull request: a review that needs a person stops needing one once a
 * new commit lands on the pull request it read, since a person or a fixer already acted on it (#158). Another pull
 * request's head says nothing about this review (#170). A verdict carried over a rebase holds at the head it was carried
 * to, so only a commit after that one is new (#326).
 */
export function current(review: CardReview, live?: { url: string; head?: string }): CardReview {
  const same = live?.url.toLowerCase() === review.pullRequest.toLowerCase();
  const head = review.record?.carriedTo ?? review.head;
  const moved = same && review.status === "needs-you" && head && live?.head && live.head !== head;
  return moved ? { ...review, status: "updated", reason: "new commits since the review" } : review;
}

const needsYou = (base: Omit<CardReview, "status">, reason: string): CardReview => ({
  ...base,
  status: "needs-you",
  reason,
});

function fromFixer(fixer: RunRecord): CardReview | undefined {
  const fixes = fixer.fixes;
  if (!fixes) return undefined;
  const base = { pullRequest: fixes.pullRequest, round: fixes.round, pilot: fixer.pilot };
  if (!isFinal(fixer.state)) return { ...base, status: "fixing" };
  if (fixer.state === "completed" && fixer.done) return { ...base, round: fixes.round + 1, status: "reviewing" };
  return needsYou(base, `the fix ended without a pull request: ${fixer.reason ?? fixer.state}`);
}

/** cardReview is how a reviewer or fixer session shows on its task's card, or undefined for any other session. */
export function cardReview(record: RunRecord): CardReview | undefined {
  const review = record.review;
  if (!review) return fromFixer(record);
  const { pullRequest, round, verdict, summary } = review;
  const said = { ...(verdict && { verdict }), ...(summary && { summary }), ...(review.head && { head: review.head }) };
  const base = { pullRequest, round, pilot: record.pilot, runId: record.id, ...said };
  if (!isFinal(record.state)) return { ...base, status: "reviewing" };
  if (record.state !== "completed") return needsYou(base, record.reason ?? "the review did not finish");
  const action = review.action;
  const waits = review.waiting && { reason: "waiting for checks: they were cancelled or unavailable" };
  if (!action || action.stage === "acting") return { ...base, ...waits, status: "deciding" };
  const waived = action.outcome === "merge" && action.waiverId;
  const shown = {
    ...base,
    reason: action.reason,
    ...(action.ask && { question: action.ask.question }),
    ...(action.stale && { stale: action.stale }),
    ...(waived && { waiverId: waived }),
    ...(action.deploy && { deploy: action.deploy }),
  };
  if (action.outcome === "human") return needsYou(shown, action.reason);
  if (action.outcome === "iterate") return { ...shown, status: "fixing" };
  if (action.deploy === "failed") return needsYou(shown, "merged, but the checks on the merge commit failed");
  if (action.deploy === "unavailable")
    return needsYou(shown, "merged, but checks_unavailable: the merge commit's checks never all ran and passed");
  return { ...shown, status: "merged" };
}

/**
 * overridable is the run whose decision can be overridden: the latest review that is running or gave a verdict, once
 * the gate has decided it against a merge. The override routes check all of it again.
 */
function overridable(records: readonly RunRecord[]): Map<string, RunRecord> {
  const latest = new Map<string, RunRecord>();
  for (const record of records) {
    const { review } = record;
    if (!review || (isFinal(record.state) && !review.verdict)) continue;
    const seen = latest.get(record.task);
    if (!seen || record.startedAt >= seen.startedAt) latest.set(record.task, record);
  }
  const runs = new Map<string, RunRecord>();
  for (const [task, run] of latest) {
    const action = run.review!.action;
    if (action?.stage === "done" && action.outcome !== "merge" && objected(action)) runs.set(task, run);
  }
  return runs;
}

const ownerOf = ({ userId, startedAt }: RunRecord) => ({ userId, at: startedAt });

/** listable is false for a decision whose record after a merge is always refused: off the board it is no use. */
const listable = ({ review }: RunRecord): boolean => {
  const action = review!.action!;
  return !!action.verdictId && !mayHaveMerged(action);
};

/** reviewsByTask maps each task to its latest review or fix, by start time. */
export function reviewsByTask(records: readonly RunRecord[]): Record<string, CardReview> {
  const latest = new Map<string, RunRecord>();
  for (const record of records) {
    const seen = latest.get(record.task);
    if ((record.review || record.fixes) && (!seen || record.startedAt >= seen.startedAt))
      latest.set(record.task, record);
  }
  const reviews: Record<string, CardReview> = {};
  const overrides = overridable(records);
  for (const [task, record] of latest) {
    const card = cardReview(record);
    const run = overrides.get(task);
    const offer = run && { override: run.id, ...(listable(run) && { overrideFor: ownerOf(run) }) };
    if (card) reviews[task] = { ...card, ...offer };
  }
  return reviews;
}
