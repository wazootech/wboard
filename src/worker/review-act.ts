import type { GitHubAccess } from "@/backend/contract.ts";
import { parseTask } from "@/backend/managed-agents-map.ts";
import { startFixer } from "@/backend/review-policy/fixer.ts";
import type { GateResult } from "@/backend/review-policy/gate.ts";
import { pullIn } from "@/backend/review-policy/pull.ts";
import type { ReviewAction } from "@/backend/review-policy/record.ts";
import type { ReviewSettings } from "@/backend/review-policy/reviewer.ts";
import type { Verdict } from "@/backend/review-policy/verdict.ts";
import type { RunRecord } from "@/core/run.ts";
import { isTransient, Said } from "@/core/scm/transient.ts";
import { type Reading, readFor, withSeals } from "@/worker/review-seals.ts";
import type { SyncDeps } from "@/worker/cloud-sync.ts";
import { decide } from "@/worker/review-decide.ts";
import { claimReview } from "@/worker/merge-grant.ts";
import { checksState, noteWaiting } from "@/worker/review-waiting.ts";
import { named } from "@/worker/verdict-gate.ts";
import { writeFinal } from "@/worker/review-write.ts";
import { ungrantedMerge, withGaps } from "@/worker/review-gaps.ts";
import { settleRecord } from "@/worker/verdict-retry.ts";
import { INSIDE, ourWords } from "@/backend/our-words.ts";
import { githubWords } from "@/core/scm/note.ts";

/**
 * Acting on a reviewer's verdict (#158). wboard reads the pull request's facts fresh from GitHub, asks the gate, and
 * claims the review before it acts, so racing crons act on it once. Any doubt goes to a person.
 */

/**
 * CI_WAIT_MS is how long after a review ends wboard keeps waiting: for CI and for GitHub's mergeability before a
 * merge, and for a GitHub failure worth retrying before any outcome. Past it, a person decides.
 */
export const CI_WAIT_MS = 30 * 60_000;

/** ActResult is what acting changed: the outcome, its reason, and what a merge or a fix left behind. */
type ActResult = Pick<ReviewAction, "outcome" | "reason" | "mergeSha" | "mergeAttempted" | "deploy" | "fixer" | "ask">;

/** FixAccess is the credential a fixer would push with, none for a task outside the org, or why it could not be had. */
type FixAccess = { access?: GitHubAccess } | { error: unknown };

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
const human = (reason: string): GateResult => ({ outcome: "human", reason: reason.slice(0, 200) });

/** unmerged is a merge claim that ends with a person, GitHub known not to have merged for it. */
const unmerged = (reason: string): ActResult => ({ ...human(reason), mergeAttempted: false });

async function merge(
  settings: ReviewSettings,
  reviewer: RunRecord,
  decision: GateResult,
  head: string,
): Promise<ActResult> {
  // Only the gate's merge gets here: it read this pull request's facts, and checked that `head` is a full SHA.
  const pull = pullIn(reviewer.task, reviewer.review!.pullRequest)!;
  const repo = await repoOf(settings, reviewer.task);
  const ungranted = "the policy allows the merge, but wboard has no merge credential for this org";
  const refused = () => ({ ...unmerged(ungranted), ask: ungrantedMerge(settings.provider.profile) });
  if (!repo) return refused();
  const result = await settings.provider.write.merge({
    change: { repo, id: String(pull) },
    expect: { repo, id: head },
  });
  if (result.ok) return { ...decision, mergeSha: result.value.id, deploy: "pending" };
  if (result.refusal === "not_granted") return refused();
  if (result.refusal === "refused") return unmerged(`acting on the review failed: ${result.detail}`);
  throw new Said(result.detail);
}

/** repoOf is the task's repository as the provider names it, or undefined for a task that is no repository issue. */
function repoOf(settings: ReviewSettings, task: string) {
  const ref = parseTask(task);
  return ref ? settings.directory.resolve(`${ref.owner}/${ref.repo}`) : Promise.resolve(undefined);
}

/** iterate starts a fixer with the findings read again from the reviewer's last message, never from storage. */
async function iterate(deps: SyncDeps, reviewer: RunRecord, decision: GateResult, fix: FixAccess): Promise<ActResult> {
  if ("error" in fix) return human(`wboard could not get a fix credential: ${githubWords(fix.error)}`);
  const access = fix.access;
  if (!access) return human("the reviewer asked for changes, but wboard has no fix credential for this org");
  let kind = "no findings";
  const findings = await deps.adapter.findings?.(reviewer.nativeId).catch((error: unknown) => {
    // Only a short class name is logged: a message could carry request details, and findings text never goes in a log.
    const name = error instanceof Error ? error.name : typeof error;
    kind = /^[A-Za-z]{1,40}$/.test(name) ? name : "error";
    return undefined;
  });
  // A backend without `findings`, such as a person's host, keeps them itself and is sent only the summary (#256).
  if (!findings?.trim() && deps.adapter.findings) {
    const pull = reviewer.review?.pullRequest;
    console.warn(`wboard: reading findings failed for ${reviewer.task} ${pull} (${kind}); the fixer gets the summary`);
  }
  const given = findings?.trim() || reviewer.review?.summary?.trim();
  if (!given) return human("the reviewer asked for changes, but its findings are gone");
  const fixer = await startFixer(deps, reviewer, given, access);
  if (typeof fixer === "string") return human(fixer);
  return { ...decision, fixer: fixer.id };
}

function carryOut(
  deps: SyncDeps,
  reviewer: RunRecord,
  decision: GateResult,
  fix: FixAccess,
  head: string,
): Promise<ActResult> {
  if (decision.outcome === "merge")
    return deps.review ? merge(deps.review, reviewer, decision, head) : Promise.resolve(human("review is off"));
  if (decision.outcome === "iterate") return iterate(deps, reviewer, decision, fix);
  return Promise.resolve(decision);
}

/**
 * mustWait is true while there is still reason to wait: a GitHub failure worth retrying, or, before a merge only, CI
 * still running, a required check not created yet, checks cancelled or not started (a re-run may follow), or GitHub
 * still working out whether it can merge. Past the window, such checks are checks_unavailable and go to a person.
 */
function mustWait(verdict: Verdict, reading: Reading): boolean {
  if ("error" in reading) return isTransient(reading.error);
  const { ci, mergeKnown, reviewedCi } = reading.facts;
  const unfinished = [ci, reviewedCi].some((state) => state === "pending" || state === "unavailable");
  return verdict === "merge" && (unfinished || !mergeKnown);
}

/** fixAccess gets the org's fix credential for a task, or why it could not. */
async function fixAccess(settings: ReviewSettings, task: string): Promise<FixAccess> {
  try {
    const repo = await repoOf(settings, task);
    const result = repo && (await settings.provider.write.access(repo, ["push_branch", "open_change"]));
    if (!result) return {};
    if (result.ok)
      return {
        access: { token: result.value.token, ...(result.value.expiresAt && { expiresAt: result.value.expiresAt }) },
      };
    return result.refusal === "unavailable" ? { error: new Said(result.detail) } : {};
  } catch (error) {
    return { error };
  }
}

/**
 * actOnReview acts once on a completed reviewer's verdict: merge at the head the gate checked, start a fixer, or hand
 * it to a person. Within CI_WAIT_MS of the review's end it waits when mustWait says so, or while its record is still
 * due; it acts on a review at most once a tick, however many paths reach it.
 */
export async function actOnReview(deps: SyncDeps, reviewer: RunRecord): Promise<void> {
  const settings = deps.review;
  const review = reviewer.review;
  if (!settings || !review?.verdict || review.action || reviewer.state !== "completed") return;
  if (deps.acted?.has(reviewer.id)) return;
  deps.acted?.add(reviewer.id);
  const reading = await withSeals(deps, reviewer, await readFor(settings, reviewer));
  const young = deps.now() - (reviewer.endedAt ?? reviewer.startedAt) < CI_WAIT_MS;
  if (young && mustWait(review.verdict, reading)) return noteWaiting(deps, reviewer, reading);
  // A failure to record is logged and retried; a stamped review without its record never merges or iterates.
  await settleRecord(deps, reviewer, "facts" in reading ? reading.facts : undefined).catch((error: unknown) =>
    console.error("wboard verdict:", errorText(error)),
  );
  const decided = await decide(deps, settings, reviewer, reading, young);
  if (!decided) return;
  const { decision: judged, head, ...relied } = decided;
  const decision = withGaps(settings.provider.profile, review.verdict, reading, judged);
  // A fixer's token is had before the claim, so a transient failure to mint it waits for a later tick, as a read does.
  const fix = decision.outcome === "iterate" ? await fixAccess(settings, reviewer.task) : {};
  if (young && "error" in fix && isTransient(fix.error)) return;
  // A decision after a wait names the verdict it waited to act on, even when this read could not.
  const waited = review.waiting && { checks: checksState(reading), found: await named(deps, reviewer) };
  const verdictId = relied.verdictId ?? waited?.found.record?.id;
  const action: ReviewAction = {
    stage: "acting",
    claim: crypto.randomUUID(),
    ...decision,
    failureReason: decision.failureReason ?? null,
    ...relied,
    ...(waited && { ...(verdictId && { verdictId }), checks: waited.checks }),
    at: deps.now(),
  };
  // The registry may store a merge claim as a person's call, when the writer's delegation refuses it (#438).
  const won = await claimReview(deps.internal, reviewer.id, action);
  if (!won) return;
  const result = await carryOut(deps, won.claimed, won.decision, fix, head).catch((error: unknown) =>
    human(`acting on the review failed: ${ourWords(error, INSIDE)}`),
  );
  // The waiver ID names the waiver a merge relied on: a refused merge ends as `human` and drops it.
  const { waiverId: used, ...rest } = won.held;
  const final = { ...rest, stage: "done" as const, ...result };
  await writeFinal(deps.internal, reviewer.id, final, used);
}
