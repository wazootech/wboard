import { readFacts } from "@/backend/review-policy/facts.ts";
import { startFixer } from "@/backend/review-policy/fixer.ts";
import { gate, type GateResult } from "@/backend/review-policy/gate.ts";
import { mergePull } from "@/backend/review-policy/merge.ts";
import { pullIn } from "@/backend/review-policy/pull.ts";
import type { ReviewAction } from "@/backend/review-policy/record.ts";
import type { ReviewSettings } from "@/backend/review-policy/reviewer.ts";
import type { SessionRecord } from "@/core/session.ts";
import type { SyncDeps } from "@/worker/cloud-sync.ts";

/**
 * Acting on a reviewer's verdict (#158). wboard reads the pull request's facts fresh from GitHub, asks the gate, and
 * claims the review before it acts, so racing crons act on it once. Any doubt goes to a person.
 */

/** CI_WAIT_MS is how long wboard waits for CI on the reviewed head to finish before it decides anyway. */
export const CI_WAIT_MS = 30 * 60_000;

/** ActResult is what acting changed: the outcome, its reason, and what a merge or a fix left behind. */
type ActResult = Pick<ReviewAction, "outcome" | "reason" | "mergeSha" | "deploy" | "fixer">;

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
const human = (reason: string): GateResult => ({ outcome: "human", reason: reason.slice(0, 200) });

async function merge(settings: ReviewSettings, reviewer: SessionRecord, decision: GateResult): Promise<ActResult> {
  const access = await settings.write?.access(reviewer.task);
  if (!access) return human("the policy allows the merge, but wboard has no merge credential");
  const { pullRequest, head } = reviewer.review ?? {};
  const pull = pullRequest === undefined ? undefined : pullIn(reviewer.task, pullRequest);
  if (pull === undefined || !head) return human("the reviewed pull request or head is unknown");
  const mergeSha = await mergePull(settings.fetch, access, { task: reviewer.task, pull, sha: head });
  return { ...decision, mergeSha, deploy: "pending" };
}

async function iterate(deps: SyncDeps, reviewer: SessionRecord, decision: GateResult, findings?: string) {
  const access = await deps.review?.write?.access(reviewer.task);
  if (!access) return human("the reviewer asked for changes, but wboard has no GitHub credential for a fixer");
  const given = findings?.trim() || reviewer.review?.summary?.trim();
  if (!given) return human("the reviewer asked for changes, but its findings are gone");
  const fixer = await startFixer(deps, reviewer, given, access);
  if (typeof fixer === "string") return human(fixer);
  return { ...decision, fixer: fixer.id };
}

function carryOut(deps: SyncDeps, reviewer: SessionRecord, decision: GateResult, findings?: string) {
  if (decision.outcome === "merge")
    return deps.review ? merge(deps.review, reviewer, decision) : Promise.resolve(human("review is off"));
  if (decision.outcome === "iterate") return iterate(deps, reviewer, decision, findings);
  return Promise.resolve(decision);
}

/**
 * actOnReview acts once on a completed reviewer's verdict: merge at the reviewed head, start a fixer, or hand it to a
 * person. It waits while CI on the head is still running, up to CI_WAIT_MS. `findings` is the review's text above its
 * verdict, read this tick and never stored; without it a fixer gets the one-line summary.
 */
export async function actOnReview(deps: SyncDeps, reviewer: SessionRecord, findings?: string): Promise<void> {
  const settings = deps.review;
  const review = reviewer.review;
  if (!settings || !review?.verdict || review.action || reviewer.state !== "completed") return;
  const facts = await readFacts(settings, reviewer.task, review).catch((error: unknown) => errorText(error));
  const waited = deps.now() - (reviewer.endedAt ?? reviewer.startedAt);
  if (typeof facts !== "string" && facts.ci === "pending" && waited < CI_WAIT_MS) return;
  const decision =
    typeof facts === "string"
      ? human(`wboard could not read the pull request: ${facts}`)
      : gate(review.verdict, facts, settings.policy);
  const action: ReviewAction = { stage: "acting", claim: crypto.randomUUID(), ...decision, at: deps.now() };
  const claimed = await deps.internal.update(reviewer.id, { act: action });
  if (claimed?.review?.action?.claim !== action.claim) return;
  const result = await carryOut(deps, claimed, decision, findings).catch((error: unknown) =>
    human(`acting on the review failed: ${errorText(error)}`),
  );
  await deps.internal.update(reviewer.id, { act: { ...action, stage: "done", ...result } });
}
