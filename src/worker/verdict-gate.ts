import type { ReviewFacts } from "@/backend/review-policy/facts.ts";
import type { ReviewAction } from "@/backend/review-policy/record.ts";
import { gate, type GateResult } from "@/backend/review-policy/gate.ts";
import type { ReviewSettings } from "@/backend/review-policy/reviewer.ts";
import type { RunRecord } from "@/core/run.ts";
import { verdictPull } from "@/core/verdict/card-record.ts";
import { carryOf } from "@/core/verdict/carry.ts";
import { gateVerdict } from "@/core/verdict/gate.ts";
import { forWait } from "@/core/verdict/reviewer-status.ts";
import { verdictContentHash } from "@/core/verdict/hash.ts";
import { statusOutcome } from "@/core/verdict/status-outcome.ts";
import type { VerdictId } from "@/core/verdict/ids.ts";
import type { VerdictRecord } from "@/core/verdict/record.ts";
import type { ValidationContext } from "@/core/verdict/validate.ts";
import type { SyncDeps } from "@/worker/cloud-sync.ts";
import { liveState } from "@/backend/review-policy/verdict-live.ts";
import { evidenceFor } from "@/worker/verdict-evidence.ts";
import { sealAt } from "@/worker/verdict-record.ts";

/**
 * The merge gate on the stored verdict record (#326). It carries a verdict over a rebase that keeps the patch, stores
 * that receipt before anything acts on it, and asks gateVerdict. Any doubt goes to a person.
 */

/** Judged is the decision, the record it was made from, and the waiver a merge would rely on. */
export interface Judged extends Pick<ReviewAction, "verdictId" | "sameFamily" | "definition"> {
  decision: GateResult;
  waiverId?: string;
}

const human = (reason: string): Judged => ({ decision: { outcome: "human", reason: reason.slice(0, 200) } });

const from = (record: VerdictRecord) => ({ verdictId: record.id, sameFamily: record.sameFamily });

/** standing is the pull request's record nothing supersedes, when it is this review's, or why there is none to use. */
function standing(all: readonly VerdictRecord[], pullRequest: string | undefined, reviewer: string) {
  const ofPull = all.filter((v) => v.pullRequest === pullRequest);
  if (!ofPull.some((v) => v.verifier.runId === reviewer)) return "missing" as const;
  const replaced = new Set(ofPull.map((v) => v.supersedes));
  const current = ofPull.filter((v) => !replaced.has(v.id));
  return current.length === 1 && current[0]!.verifier.runId === reviewer ? current[0]! : ("superseded" as const);
}

/** altered is true when a stored record no longer says what was stored under its ID, or is not about this run. */
function altered(deps: SyncDeps, record: VerdictRecord, reviewer: RunRecord): boolean {
  const { org } = deps.internal;
  const same = record.id === `vrd_${verdictContentHash(record)}` && record.workItem === reviewer.task;
  return !same || (org !== undefined && record.org !== org) || record.authorRunId !== reviewer.review!.writer;
}

/** carry stores the receipt that moves a verdict to the live head, and returns it; else the record unchanged. */
async function carry(
  deps: SyncDeps,
  record: VerdictRecord,
  live: Parameters<typeof carryOf>[1],
  context: ValidationContext,
): Promise<VerdictRecord> {
  const draft = carryOf(record, live, deps.now(), "vrd_" as VerdictId);
  if (!draft) return record;
  const carried = { ...draft, id: `vrd_${verdictContentHash(draft)}` as VerdictId };
  await deps.internal.appendVerdict!(carried, context);
  return carried;
}

/** recorded reads the work item's verdicts for naming one, or none when they cannot be read. */
async function recorded(deps: SyncDeps, reviewer: RunRecord): Promise<readonly VerdictRecord[]> {
  try {
    return (await deps.internal.verdicts?.(reviewer.task)) ?? [];
  } catch (error) {
    console.error("wboard verdict gate:", reviewer.id, error instanceof Error ? error.message : String(error));
    return [];
  }
}

/**
 * named is the record a decision taken without the record still names (#140): this review's current one of this pull
 * request, unaltered. It changes nothing else about the decision.
 */
export async function named(deps: SyncDeps, reviewer: RunRecord): Promise<{ record?: VerdictRecord }> {
  const all = await recorded(deps, reviewer);
  const found = standing(all, verdictPull(reviewer.task, reviewer.review!.pullRequest), reviewer.id);
  return typeof found === "string" || altered(deps, found, reviewer) ? {} : { record: found };
}

/**
 * judgeVerdict decides from the review's stored record. It answers undefined while `stored.due` says the record may still
 * be saved; with no record, only findings about the reviewed commit itself still go to a fixer. It throws when it cannot read what it needs or cannot store a carry.
 */
export async function judgeVerdict(
  deps: SyncDeps,
  settings: ReviewSettings,
  reviewer: RunRecord,
  facts: ReviewFacts,
  stored: { due: boolean; refusal?: string },
): Promise<Judged | undefined> {
  const review = reviewer.review!;
  // Today's gate comes first, with the evidence left to the record and the org's permissions to the end: the record can
  // only narrow it, so the always-human list, the paths' modes and CI win, with their own reasons.
  const settled = { state: "evidence_settled" as const, unsettled: [], bound: true };
  const permitted = { ...settings.policy, autoMerge: true, deploys: true, publishes: true };
  const basic = gate(review.verdict, { ...facts, settlement: settled }, permitted);
  if (basic.outcome === "human") {
    const { record } = await named(deps, reviewer);
    return { decision: basic, ...(record && { verdictId: record.id }) };
  }
  const pullRequest = verdictPull(reviewer.task, review.pullRequest);
  const all = (await deps.internal.verdicts?.(reviewer.task)) ?? [];
  const current = standing(all, pullRequest, reviewer.id);
  // A record saved for a wait (#140) is never judged: until it is made again, the review has none.
  const found = typeof current !== "string" && forWait(current) ? "missing" : current;
  if (found === "missing") {
    if (stored.due) return undefined;
    // The reviewer's findings are about this very commit, so the fixer needs no record to judge them against.
    if (review.verdict === "iterate" && facts.head === review.head) return { decision: basic };
    return human(`there is no saved verdict record: ${stored.refusal ?? "none was saved for this review"}`);
  }
  if (found === "superseded") return human("a newer verdict superseded this review's");
  if (altered(deps, found, reviewer)) {
    console.error("wboard verdict gate:", reviewer.id, `the stored record ${found.id} is not the one saved`);
    return human("the stored verdict record does not match what was saved for this run");
  }
  const writer = await deps.internal.get(review.writer);
  if (!writer) return { ...human("the run that wrote the pull request is unknown"), ...from(found) };
  const context = {
    definitionHash: writer.definition?.hash ?? null,
    sourceHashes: [],
    envelopeHashes: writer.definition ? [writer.definition.envelope] : [],
  };
  const identity = facts.patchIdentity ?? null;
  // Only a merge needs the base branch, and only a merge takes a carry: a fixer works from the findings.
  const merging = review.verdict === "merge";
  const live = await liveState(settings, reviewer.task, facts, merging ? found : undefined);
  const seals = (await deps.internal.sealsFor?.(writer.id)) ?? [];
  const checkpointId = sealAt(seals, facts.head) ?? found.checkpointId;
  const next = { ...live, headSha: facts.head, baseSha: facts.baseSha, checkpointId };
  const record = merging ? await carry(deps, found, next, context) : found;
  // The record may only narrow what the reviewer said: a MERGE with notes above nit is not a request for a fixer.
  if (merging && statusOutcome(record).verdict === "iterate")
    return {
      ...human("the reviewer passed it, but with notes above nit, or notes wboard did not get"),
      ...from(record),
    };
  const waivers = (await deps.internal.waiversFor?.(writer.id)) ?? [];
  const now = deps.now();
  const evidence = evidenceFor({ seals, waivers, record, head: facts.head, identity, now });
  const { waiverId, ...proof } = evidence;
  const result = gateVerdict(
    record,
    { ...facts, ...proof, patchIdentity: identity, definitionHash: context.definitionHash, live, context, now },
    settings.policy,
  );
  // After a rebase the record still states the reviewed commit's CI, not the head's.
  const ofChecks = result.reason.startsWith("checks_")
    ? ` (CI of the reviewed commit ${review.head?.slice(0, 7)})`
    : "";
  const reason = `${result.reason}${ofChecks}`;
  const { definition, failureReason, stale, noObjection } = result;
  const why = {
    ...(failureReason && { failureReason }),
    ...(stale && { stale }),
    ...(noObjection !== undefined && { noObjection }),
  };
  const decision = { outcome: result.outcome, reason, ...why };
  return { decision, ...from(record), ...(definition && { definition }), ...(waiverId && { waiverId }) };
}
