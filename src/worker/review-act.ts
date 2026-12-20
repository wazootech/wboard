import type { GitHubAccess } from "@/backend/contract.ts";
import { parseTask } from "@/backend/managed-agents-map.ts";
import { readerFor } from "@/backend/review-policy/app-access.ts";
import { readFacts, type ReviewFacts } from "@/backend/review-policy/facts.ts";
import { startFixer } from "@/backend/review-policy/fixer.ts";
import { gate, type GateResult } from "@/backend/review-policy/gate.ts";
import { isTransient, pullIn } from "@/backend/review-policy/pull.ts";
import type { ReviewAction } from "@/backend/review-policy/record.ts";
import type { ReviewSettings } from "@/backend/review-policy/reviewer.ts";
import type { Verdict } from "@/backend/review-policy/verdict.ts";
import type { RunRecord } from "@/core/run.ts";
import { settlementFor } from "@/core/seal/gate-input.ts";
import type { SyncDeps } from "@/worker/cloud-sync.ts";
import { recordVerdict } from "@/worker/verdict-record.ts";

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
type ActResult = Pick<ReviewAction, "outcome" | "reason" | "mergeSha" | "deploy" | "fixer">;

/** Reading is the facts wboard read, or why it could not. */
type Reading = { facts: ReviewFacts } | { error: unknown };

/** FixAccess is the credential a fixer would push with, none for a task outside the org, or why it could not be had. */
type FixAccess = { access?: GitHubAccess } | { error: unknown };

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
const human = (reason: string): GateResult => ({ outcome: "human", reason: reason.slice(0, 200) });

async function merge(settings: ReviewSettings, reviewer: RunRecord, decision: GateResult): Promise<ActResult> {
  const { pullRequest, head } = reviewer.review ?? {};
  const pull = pullRequest === undefined ? undefined : pullIn(reviewer.task, pullRequest);
  const repo = await repoOf(settings, reviewer.task);
  if (!repo) return human("the policy allows the merge, but wboard has no merge credential for this org");
  if (pull === undefined || !head) return human("the reviewed pull request or head is unknown");
  const result = await settings.provider.write.merge({
    change: { repo, id: String(pull) },
    expect: { repo, id: head },
  });
  if (result.ok) return { ...decision, mergeSha: result.value.id, deploy: "pending" };
  if (result.refusal === "not_granted") {
    return human("the policy allows the merge, but wboard has no merge credential for this org");
  }
  throw new Error(result.detail);
}

/** repoOf is the task's repository as the provider names it, or undefined for a task that is no repository issue. */
function repoOf(settings: ReviewSettings, task: string) {
  const ref = parseTask(task);
  return ref ? settings.directory.resolve(`${ref.owner}/${ref.repo}`) : Promise.resolve(undefined);
}

/** iterate starts a fixer with the findings read again from the reviewer's last message, never from storage. */
async function iterate(deps: SyncDeps, reviewer: RunRecord, decision: GateResult, fix: FixAccess): Promise<ActResult> {
  if ("error" in fix) return human(`wboard could not get a fix credential: ${errorText(fix.error)}`);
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

function carryOut(deps: SyncDeps, reviewer: RunRecord, decision: GateResult, fix: FixAccess): Promise<ActResult> {
  if (decision.outcome === "merge")
    return deps.review ? merge(deps.review, reviewer, decision) : Promise.resolve(human("review is off"));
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
  const { ci, mergeKnown } = reading.facts;
  return verdict === "merge" && (ci === "pending" || ci === "unavailable" || !mergeKnown);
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
    return result.refusal === "unavailable" ? { error: new Error(result.detail) } : {};
  } catch (error) {
    return { error };
  }
}

/**
 * readFor reads the facts with a read-only App token when the App is set (#183), else with the org's merge credential
 * when there is one, else the read-only token. A failure to get a token is a failed read, retried when transient.
 */
async function readFor(settings: ReviewSettings, reviewer: RunRecord): Promise<Reading> {
  const review = reviewer.review;
  if (!review) return { error: new Error("not a review") };
  const ref = parseTask(reviewer.task);
  return readerFor(settings, ref?.repo ?? "", ref?.owner)
    .then((read) => readFacts(read, reviewer.task, review))
    .then(
      (facts) => ({ facts }),
      (error: unknown) => ({ error }),
    );
}

/** withSeals adds how the writer's seals stand at the reviewed head (#312). Without them the gate sees none and refuses. */
async function withSeals(deps: SyncDeps, reviewer: RunRecord, reading: Reading): Promise<Reading> {
  const writer = reviewer.review?.writer;
  if ("error" in reading || !writer || !deps.internal.sealsFor) return reading;
  // A failed read of the seals propagates: the review stays unclaimed and a later sweep reads again.
  const seals = await deps.internal.sealsFor(writer);
  const waivers = (await deps.internal.waiversFor?.(writer)) ?? [];
  const input = { waivers, patchIdentity: reading.facts.patchIdentity ?? null };
  return { facts: { ...reading.facts, settlement: settlementFor(seals, reading.facts.head, deps.now(), input) } };
}

/**
 * actOnReview acts once on a completed reviewer's verdict: merge at the reviewed head, start a fixer, or hand it to a
 * person. Within CI_WAIT_MS of the review's end it waits when mustWait says so; it acts on a review at most once a
 * tick, however many paths reach it.
 */
export async function actOnReview(deps: SyncDeps, reviewer: RunRecord): Promise<void> {
  const settings = deps.review;
  const review = reviewer.review;
  if (!settings || !review?.verdict || review.action || reviewer.state !== "completed") return;
  if (deps.acted?.has(reviewer.id)) return;
  deps.acted?.add(reviewer.id);
  const reading = await withSeals(deps, reviewer, await readFor(settings, reviewer));
  const young = deps.now() - (reviewer.endedAt ?? reviewer.startedAt) < CI_WAIT_MS;
  if (young && mustWait(review.verdict, reading)) return;
  // The verdict object is recorded in shadow (#323); a failure is logged and never stops the action.
  await recordVerdict(deps, reviewer, "facts" in reading ? reading.facts : undefined).catch((error: unknown) =>
    console.error("wboard verdict:", errorText(error)),
  );
  const decision =
    "error" in reading
      ? human(`wboard could not read the pull request: ${errorText(reading.error)}`)
      : gate(review.verdict, reading.facts, settings.policy);
  // A fixer's token is had before the claim, so a transient failure to mint it waits for a later tick, as a read does.
  const fix = decision.outcome === "iterate" ? await fixAccess(settings, reviewer.task) : {};
  if (young && "error" in fix && isTransient(fix.error)) return;
  const waiverId = decision.outcome === "merge" && "facts" in reading ? reading.facts.settlement?.waiverId : null;
  const action: ReviewAction = {
    stage: "acting",
    claim: crypto.randomUUID(),
    ...decision,
    ...(waiverId && { waiverId }),
    at: deps.now(),
  };
  const claimed = await deps.internal.update(reviewer.id, { act: action });
  if (claimed?.review?.action?.claim !== action.claim) return;
  const result = await carryOut(deps, claimed, decision, fix).catch((error: unknown) =>
    human(`acting on the review failed: ${errorText(error)}`),
  );
  await deps.internal.update(reviewer.id, { act: { ...action, stage: "done", ...result } });
}
