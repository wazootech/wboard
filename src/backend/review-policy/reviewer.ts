import type { BackendAdapter, RunRole, StartSpec } from "@/backend/contract.ts";
import { parseTask } from "@/backend/managed-agents-map.ts";
import { newRecord } from "@/backend/records.ts";
import { bindMaterial } from "@/backend/review-policy/bind.ts";
import { materialText, readMaterial } from "@/backend/review-policy/material.ts";
import { allowlistRefusal, reviewRead } from "@/backend/review-policy/retry.ts";
import { delegationLeft } from "@/backend/review-policy/remaining.ts";
import { reviewerFor } from "@/core/definition/pairing.ts";
import { recordOpened } from "@/backend/review-policy/retract.ts";
import { evidenceStart } from "@/backend/review-policy/reviewer-evidence.ts";
import { stopSession } from "@/backend/review-policy/stop.ts";
import { MIN_REVIEW_CENTS, refusal } from "@/backend/review-policy/refusal.ts";
import type { ReviewPolicy } from "@/core/definition/policy.ts";
import { againKey, pullIn, reviewKey } from "@/backend/review-policy/pull.ts";
import { placedAfter } from "@/backend/review-policy/placement.ts";
import type { ReviewRecord } from "@/backend/review-policy/record.ts";
import { doubtAfter, roundAfter } from "@/backend/review-policy/rounds.ts";
import { reserveReview } from "@/backend/review-policy/reserve-review.ts";
import { reviewGoalFor } from "@/backend/review-policy/verdict.ts";
import { stateFromNative } from "@/core/lifecycle.ts";
import type { RunRecord } from "@/core/run.ts";
import type { Payer } from "@/core/spend.ts";
import type { RepoDirectory } from "@/core/scm/directory.ts";
import type { RepoReader } from "@/core/scm/repo-reader.ts";
import type { SourceProvider } from "@/core/scm/provider.ts";
import type { Internal } from "@/worker/internal.ts";

/** ReviewProvider is the part of a SourceProvider the review loop uses: its profile, and its merge and credential writes. */
export type ReviewProvider = Pick<SourceProvider, "profile" | "write">;

/**
 * ReviewSettings is how a Worker reviews its orgs' cloud pull requests (#140). Without it, review is off. Its provider
 * merges what the gate passes and mints what a fixer pushes with (#158); without a credential it answers `not_granted`,
 * and a person merges or fixes.
 */
export interface ReviewSettings {
  policy: ReviewPolicy;
  /** payer is who the adapter's key bills. A writer billed to anyone else gets no reviewer from that adapter. */
  payer: Payer;
  provider: ReviewProvider;
  /** directory names the org's repositories for the provider's writes. */
  directory: RepoDirectory;
  /** reader is how a review reads one of the org's repositories; `mergeOwner` lets the merge credential read for its org. */
  reader: (repo: string, mergeOwner?: string) => Promise<RepoReader>;
  /** allowedModels lists the models the org allows; empty allows any. A reviewer on any other model fails (#150). */
  allowedModels: () => Promise<readonly string[]>;
}

/** ReviewDeps is what starting a reviewer session needs. */
export interface ReviewDeps {
  adapter: BackendAdapter;
  internal: Internal;
  now: () => number;
  review?: ReviewSettings;
}

export { MIN_REVIEW_CENTS };

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * startReview starts one reviewer session for a pull request a cloud session reported done, for the round after the
 * pull request's last ended review, unless a reviewer started after the writer ended. Past the policy's last round it
 * records a failed review instead, so the card sends it to a person. Unsettled evidence (#312) reserves nothing, and
 * failed evidence reserves a failed review for a person; restarting one after a recapture is slice F's work. It reads the org's model allowlist, then reserves
 * the review by pull request and round, so a repeated or racing sync starts nothing new. If
 * GitHub could not be asked yet (a rate limit, a server error, a timeout), it reserves nothing, so the sweep tries
 * again until REVIEW_RETRY_MS after the writer ended. When it cannot start one for good, it leaves the reservation
 * failed with the reason, so the card can say a person reviews. The reviewer bills the writer's
 * payer, gets what is left of the delegation's budget, runs on the paired model if the org allows it, and has no GitHub
 * credential. A failure after the paid session started stops that session; if the stop fails too, the record stays
 * live with the session's ID, so nothing runs unrecorded.
 */
export async function startReview(
  deps: ReviewDeps,
  writer: RunRecord,
  pullRequest: string,
  again?: RunRecord,
): Promise<RunRecord | undefined> {
  const settings = deps.review;
  if (!settings || settings.policy.mechanism !== "wboard") return undefined;
  // A run from before delegations (#265) has none to share, so it spawns no reviewer.
  if (!writer.delegation) return void console.warn("wboard review:", writer.task, "predates delegations; no reviewer");
  const { adapter, internal } = deps;
  const evidence = await evidenceStart(internal, writer, deps.now());
  // A restart of a review its host never took (#374) has the same round, and its own key and link to that review.
  const known = await internal.forTask(writer.task, writer.id);
  const round = again?.review?.round ?? roundAfter(writer, pullRequest, known);
  if (round === undefined || evidence.wait) return undefined;
  const model = reviewerFor(writer.model, settings.policy);
  const intent = {
    pilot: { userId: writer.userId, login: writer.pilot },
    task: writer.task,
    model: model ?? "none",
    payer: writer.payer,
    delegation: writer.delegation,
  };
  const doubt = again ? undefined : doubtAfter(writer, pullRequest, known, settings.policy.maxRounds);
  const review: ReviewRecord = { pullRequest, round, writer: writer.id, ...(doubt && { unused: true }) };
  // The cap is what the delegation has left, not what the writer left (#268).
  const budgetCents = (await delegationLeft(internal, writer)) ?? 0;
  const usual = again ? againKey(writer.task, pullRequest, round) : reviewKey(writer.task, pullRequest, round);
  // A held review takes a key of its own, so it never stands where a later review of the round would.
  const intentKey = doubt ? `${usual}|held|${writer.id}` : usual;
  const pull = pullIn(writer.task, pullRequest);
  const refused = evidence.failed || doubt || refusal(settings, writer, round, model, pull, budgetCents);
  // Read the allowlist and get a read token before reserving: a transient failure then leaves nothing reserved, and the
  // sweep tries again.
  const now = deps.now();
  // A restart counts its GitHub retry window from now, not from the writer's end: the host may be back much later.
  const window = again ? { ...writer, endedAt: now } : writer;
  const allowed = refused || !model ? undefined : await allowlistRefusal(model, settings, window, now);
  const repo = parseTask(writer.task)?.repo ?? "";
  const read = refused || !model || allowed ? undefined : await reviewRead(settings, repo, window, now);
  const allow = allowed ?? (read && "reason" in read ? read : undefined);
  if (allow?.retry)
    return void console.warn("wboard review:", writer.task, pullRequest, "will retry:", allow.reason.slice(0, 200));
  const wanted = { ...newRecord(intent, adapter, deps.now()), ...(again && { retryOf: again.id }) };
  const reservation = await reserveReview(internal, { ...wanted, budgetCents, intentKey, review }, writer, known);
  if (reservation.kind === "existing") return reservation.session;
  if (reservation.kind === "refused") return void console.warn("wboard review:", writer.task, reservation.reason);
  if (reservation.kind === "conflict") return void console.warn("wboard review:", writer.task, "has a live run");
  const record = reservation.session;
  const fail = (reason: string) => {
    // The card does not show the reason yet, so log it where the Worker's logs keep it.
    console.warn("wboard review:", writer.task, pullRequest, "not started:", reason.slice(0, 200));
    return internal.update(record.id, { move: { state: "failed", endedBy: "adapter", reason: reason.slice(0, 200) } });
  };
  if (allow) return fail(allow.reason);
  if (refused || !model || pull === undefined || !read || "reason" in read)
    return fail(refused ?? "the review cannot start");
  let nativeId: string | undefined;
  let bound: ReviewRecord = review;
  try {
    const material = await readMaterial(writer.task, pull, read);
    bound = bindMaterial(review, material);
    const input = { task: writer.task, pullRequest, round, maxRounds: settings.policy.maxRounds };
    const goal = `${reviewGoalFor(input)}\n\n${materialText(writer.task, material)}`;
    // The role and placement let a person's host build the same goal itself and run it where the writer ran (#256).
    const role: RunRole = { kind: "reviewer", pullRequest, round, maxRounds: input.maxRounds, head: material.headSha };
    const spec: StartSpec = { ...placedAfter(writer, role), goal, model, budgetCents, idempotencyKey: intentKey };
    const started = await adapter.start(spec);
    nativeId = started.nativeId;
    const { url, meta } = started;
    const move = { state: stateFromNative(started.status) };
    const updated = await internal.update(record.id, { nativeId, url, meta, move, review: bound });
    // A retraction that landed while the review was starting already ended the record: stop the session.
    await recordOpened(adapter, internal, record, updated, nativeId);
    return updated;
  } catch (error) {
    const reason = `the review did not start: ${errorText(error)}`;
    if (!nativeId || !(await stopSession(adapter, nativeId))) return fail(reason);
    // The paid session may still run, so the record stays live with its ID: sync reads it, or stops it once stale.
    console.warn("wboard review:", record.id, reason, "and stopping it failed; sync will retry");
    return internal.update(record.id, { nativeId, review: bound }).catch(() => undefined);
  }
}
