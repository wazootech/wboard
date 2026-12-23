import type { NativeStatus } from "@/backend/contract.ts";
import type { GateOutcome } from "@/backend/review-policy/gate.ts";
import { REFUSED, type Verdict } from "@/backend/review-policy/verdict.ts";
import type { FirstRead } from "@/backend/review-policy/recording.ts";
import type { CheckState } from "@/core/scm/check-state.ts";
import type { VerdictStatus } from "@/core/verdict/types.ts";
import type { MergeRefusal } from "@/core/delegation/types.ts";
import type { FailureReason } from "@/core/log/enums.ts";
import type { FindingsReport } from "@/core/verdict/finding-meta.ts";
import { causeOf, type Transition, transitionFor } from "@/core/lifecycle.ts";

/**
 * What wboard records about a reviewer session (#140). It keeps the verdict and its one-line summary, never the
 * findings above them, and what it did with the verdict (#158).
 */

/**
 * DeployCheck is how the checks on a merge commit went: still running, all passed, one failed, or unavailable: none,
 * cancelled, or not finished in time, which is neither passed nor failed (#170).
 */
export type DeployCheck = "pending" | "passed" | "failed" | "unavailable";

/**
 * ReviewAction is what wboard did with a verdict (#158). `acting` is a claim: the one sync whose claim is stored acts,
 * and every later change must carry the same claim, so racing crons act on a review once.
 */
export interface ReviewAction {
  /** stage is `acting` while one sync holds the claim, and `done` once it acted. */
  stage: "acting" | "done";
  /** claim is a random ID of the sync that acts. */
  claim: string;
  /** outcome is what the gate decided, or `human` when acting on it failed. */
  outcome: GateOutcome;
  /** reason says why, in a line a person can read on the card. */
  reason: string;
  /** at is when the claim was taken, in ms since the epoch. */
  at: number;
  /**
   * mergeAttempted is true once a merge is claimed, until GitHub is known not to have merged for it: such a pull request
   * found merged may be wboard's own work (#439). Absent on a claim written before this field.
   */
  mergeAttempted?: boolean;
  /** noObjection is true when the gate passed the review: a switch, or acting on it, left the merge to a person. */
  noObjection?: boolean;
  /** ask is the named decision a capability or fact gap leaves to a person (#251); absent without a gap. */
  ask?: { code: string; question: string };
  /** mergeSha is the merge commit, once wboard merged the pull request. */
  mergeSha?: string;
  /** deploy is how the merge commit's checks went, once merged. */
  deploy?: DeployCheck;
  /** mergeRefused is why the writer's delegation turned the gate's merge into a person's call (#438). */
  mergeRefused?: MergeRefusal;
  /** waiverId is the waiver whose cover let the evidence gate pass, when one did. */
  waiverId?: string;
  /** verdictId is the verdict record the gate decided from; absent when it decided without one. */
  verdictId?: string;
  /** sameFamily is that record's: whether author and verifier are one model family. */
  sameFamily?: boolean | "unknown";
  /** definition is how that record's definition hash compared, when the gate got that far and they agreed. */
  definition?: "matched" | "unstamped";
  /** failureReason is the gate's code for why, null when it gave none; absent on a claim written before this field. */
  failureReason?: FailureReason | null;
  /** stale is why the gate found the verdict record no longer holds, when it did. */
  stale?: string;
  /** fixer is wboard's ID for the fixer session an ITERATE started. */
  fixer?: string;
  /** checks is how the checks stood when a decision that waited for them was taken (#140); absent without a wait. */
  checks?: CheckState;
  /** overridden says a person overrode the gate while it waited: wboard does nothing, and theirs stays the last word. */
  overridden?: true;
}

/** Waiting is a gate decision that waits for checks before it acts on a passed verdict (#140). */
export interface Waiting {
  /** head is the pull request's head it waits at; a new one is a new decision. */
  head: string;
  verdictId: string;
  status: VerdictStatus;
  patchIdentity?: string;
  at: number;
}

/** onlyDeploy is true when two actions differ in nothing but their deploy check, and the first one's is pending. */
function onlyDeploy(done: ReviewAction, next: ReviewAction): boolean {
  if (done.deploy !== "pending") return false;
  const [a, b] = [done, next] as unknown as Record<string, unknown>[];
  const keys = new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})]);
  return [...keys].every((key) => key === "deploy" || a?.[key] === b?.[key]);
}

/**
 * applyAction is a review record with an action applied when the claim allows it: a new claim only when there is no
 * action yet, finishing only from the sync that holds the claim, and once done, only a pending deploy check settling.
 * Otherwise the record is unchanged.
 */
export function applyAction(review: ReviewRecord, action: ReviewAction): ReviewRecord {
  const current = review.action;
  if (!current) return action.stage === "acting" ? { ...review, action } : review;
  if (current.claim !== action.claim) return review;
  const allowed = current.stage === "acting" || (action.stage === "done" && onlyDeploy(current, action));
  return allowed ? { ...review, action } : review;
}

/** ReviewRecord marks a session as a reviewer: what it reviews, which round, and its verdict once it gives one. */
export interface ReviewRecord {
  /** pullRequest is the link of the pull request under review. */
  pullRequest: string;
  /** round is 1 for a pull request's first review. */
  round: number;
  /** writer is wboard's ID for the session that opened the pull request. */
  writer: string;
  /** head is the commit the reviewer was given. A later head is merged only if it keeps the same patch (#326). */
  head?: string;
  /** truncated says the reviewer saw only part of the issue or the diff, so a person should decide. */
  truncated?: boolean;
  /** patchIdentity is the identity of the patch the reviewer saw (#321); absent when it could not be computed. */
  patchIdentity?: string;
  /** baseSha is the pull request's `base.sha` at review start; for display only. */
  baseSha?: string;
  /** syncHash is the hash of the changed files and blob shas at review start. */
  syncHash?: string;
  /** syncBase is the base branch tip at review start. */
  syncBase?: string;
  /**
   * covered lists the paths the reviewer's diff showed: every changed path when it was uncut, and at most MAX_PATHS
   * paths inside the cut otherwise. It is absent when they could not be listed, and on an older uncut review.
   */
  covered?: string[];
  /** unused marks a review sent to a person on a guess (#250). Its round was not used up. */
  unused?: true;
  /** verdict is what the reviewer's last line decided. It is absent until then, and when the reviewer gave none. */
  verdict?: Verdict;
  /** diffCut and issueCut say which part the reviewer saw cut; absent on an older run, which has only `truncated`. */
  diffCut?: boolean;
  issueCut?: boolean;
  /** summary is the verdict line's one-line summary of the findings. */
  summary?: string;
  /** findings counts the findings by severity, with locations and no text (#318); absent on a run from an older host. */
  findings?: FindingsReport;
  /** outputHash is the SHA-256 of the reviewer's last message as read; absent on an older run. */
  outputHash?: string;
  /**
   * verdictRecord is where the review's verdict record (#326) stands. It is stamped `due` with the verdict, so a review
   * without it ended before the stamp existed. `saved` means the record is stored; `never`, that none can be made. The
   * gate judges a stamped review from its record.
   */
  verdictRecord?: "due" | "saved" | "never";
  /** recordRefusal says why none can be made, when wboard knows. */
  recordRefusal?: string;
  /** firstRead is what a due record is built from, and recordTriedAt when the sweep last retried it. */
  firstRead?: FirstRead;
  recordTriedAt?: number;
  /** action is what wboard did with the verdict (#158), once a sync claimed it. */
  action?: ReviewAction;
  /** waiting is the latest decision that waits for checks (#140). It stays once the action supersedes it. */
  waiting?: Waiting;
}

/** applyWaiting keeps one waiting decision per verdict and head, and none once a sync claimed the review. */
export function applyWaiting(review: ReviewRecord, waiting: Waiting): ReviewRecord {
  const held = review.waiting;
  const same = held?.head === waiting.head && held.verdictId === waiting.verdictId;
  return review.action || same ? review : { ...review, waiting };
}

/**
 * awaitsAction is true for a reviewed record wboard still has to act on: no action yet, a claim not yet done, or a
 * merge whose deploy check is still pending.
 */
export function awaitsAction(review: ReviewRecord | undefined): boolean {
  if (!review?.verdict) return false;
  const action = review.action;
  return !action || action.stage === "acting" || action.deploy === "pending";
}

/** FixRecord marks a writer session started to fix a pull request after a review asked for changes (#158). */
export interface FixRecord {
  pullRequest: string;
  /** round is the review round that asked for the fix; the pull request's next round starts after the fixer's done report. */
  round: number;
  /** reviewer is wboard's ID for the reviewer session whose findings the fixer was given. */
  reviewer: string;
}

/**
 * readFixer reads a fixer session's status (#158). Like a reviewer, a fixer never waits for more work: once its turn
 * ends it completed with a done report, or it failed with why, so sync stops it and its credential goes with it. A
 * fixer that blocks or waits before then fails too, except one idle with no stop reason, which has not run its first
 * turn yet.
 */
export function readFixer(status: NativeStatus): Transition {
  const turnEnded = (status.state === "idle" && status.reason !== undefined) || status.state === "ended";
  if (status.report?.kind === "done")
    return { state: "completed", endedBy: "adapter", reason: "the fix reported done" };
  const move = transitionFor(status);
  // Idle with no stop reason is a fixer that has not run its first turn yet, so it stays live, as a reviewer does.
  if (status.state === "idle" && status.reason === undefined && !status.report) return move;
  const live = move.state === "starting" || move.state === "running" || move.state === "failed";
  if (!turnEnded && live) return move;
  const why = status.report?.kind === "blocked" ? `the fix is blocked: ${status.report.detail}` : undefined;
  const spent =
    status.reason === "budget_reached" ? "the fix ran out of budget; raise the budget or take over" : undefined;
  const reason = why ?? spent ?? `the fix ended without a done report${status.reason ? ` (${status.reason})` : ""}`;
  const cause = causeOf(status);
  return { state: "failed", endedBy: "adapter", reason: reason.slice(0, 200), ...(cause && { cause }) };
}

/** ReviewerReading is what one reading of a reviewer session changes: its state, and its record once it has a verdict. */
export interface ReviewerReading {
  move: Transition;
  review?: ReviewRecord;
}

/**
 * readReviewer reads a reviewer session's status. A reviewer never waits for more work: once a turn ends it is done,
 * completed with its verdict, or failed when its last line held none. A session idle with no stop reason yet has not
 * run its first turn, so it reads as usual.
 */
export function readReviewer(review: ReviewRecord, status: NativeStatus): ReviewerReading {
  const turnEnded = (status.state === "idle" && status.reason !== undefined) || status.state === "ended";
  if (!turnEnded) return { move: transitionFor(status) };
  const verdict = status.review;
  if (!verdict) {
    const stopped = status.reason && status.reason !== "end_turn";
    const why = stopped ? `the review stopped: ${status.reason}` : "the review ended without a verdict line";
    // A cloud reading gives the refusal apart; a host sends it as its status reason.
    const reason = status.refused ?? (status.reason?.startsWith(REFUSED) ? status.reason : why);
    const cause = causeOf(status);
    return { move: { state: "failed", endedBy: "adapter", reason, ...(cause && { cause }) } };
  }
  const reason = verdict.summary ? `${verdict.verdict}: ${verdict.summary}` : verdict.verdict;
  return {
    move: { state: "completed", endedBy: "adapter", reason },
    review: {
      ...review,
      verdict: verdict.verdict,
      verdictRecord: "due",
      summary: verdict.summary,
      ...(verdict.findings && { findings: verdict.findings }),
      ...(verdict.outputHash && { outputHash: verdict.outputHash }),
    },
  };
}
