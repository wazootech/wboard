import type { BackendAdapter, RunRole, StartSpec } from "@/backend/contract.ts";
import { parseTask } from "@/backend/managed-agents-map.ts";
import { PAYER_LABEL } from "@/backend/payer.ts";
import { newRecord } from "@/backend/records.ts";
import { orgAllowlist } from "@/backend/review-policy/allowlist.ts";
import { type AppEnv, appAllowlist, appFrom, appReadToken } from "@/backend/review-policy/app-access.ts";
import { materialText, readMaterial } from "@/backend/review-policy/material.ts";
import { credentialsFor, type ReviewCredentials } from "@/backend/review-policy/credentials.ts";
import { allowlistRefusal, reviewRead } from "@/backend/review-policy/retry.ts";
import { delegationLeft } from "@/backend/review-policy/remaining.ts";
import { reviewerFor } from "@/backend/review-policy/pairing.ts";
import { recordOpened } from "@/backend/review-policy/retract.ts";
import { stopSession } from "@/backend/review-policy/stop.ts";
import { MAX_ROUNDS, orgReviewPolicy, type ReviewPolicy } from "@/backend/review-policy/policy.ts";
import { againKey, pullIn, reviewKey } from "@/backend/review-policy/pull.ts";
import { placedAfter } from "@/backend/review-policy/placement.ts";
import { type ReviewRecord, roundAfter } from "@/backend/review-policy/record.ts";
import { reviewGoalFor } from "@/backend/review-policy/verdict.ts";
import { stateFromNative } from "@/core/lifecycle.ts";
import type { RunRecord } from "@/core/run.ts";
import type { Payer } from "@/core/spend.ts";
import type { Fetch } from "@/github/client.ts";
import type { Internal } from "@/worker/internal.ts";

/**
 * ReviewSettings is how a Worker reviews its orgs' cloud pull requests (#140). Without it, review is off. Its `merge`
 * credential merges what the gate passes and `fix` is what a fixer pushes with (#158); without them, a person does.
 */
export interface ReviewSettings extends ReviewCredentials {
  policy: ReviewPolicy;
  /** payer is who the adapter's key bills. A writer billed to anyone else gets no reviewer from that adapter. */
  payer: Payer;
  fetch: Fetch;
  /** token reads GitHub, and should be read-only. Without one, wboard reads public repositories anonymously. */
  token?: string;
  /** readToken mints a read-only App token for one of the org's repositories (#183); with it, `token` is unused. */
  readToken?: (repo: string) => Promise<string>;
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

/**
 * ReviewEnv is the Worker's review switch, `WBOARD_REVIEW=off`, its GitHub App, and its optional read-only GitHub
 * token, used only without the App. The per-org merge secrets are read by name; see credentials.ts.
 */
export interface ReviewEnv extends AppEnv {
  WBOARD_REVIEW?: string;
  GITHUB_REVIEW_TOKEN?: string;
}

/** MIN_REVIEW_CENTS is the least budget a review starts with. A delegation with less left gets none, and a person reviews. */
export const MIN_REVIEW_CENTS = 50;

/**
 * reviewSettingsFor reads the Worker's review settings for one org: review is on, with the default policy, the org's
 * model allowlist, and the org's merge and fix credentials when they are set, unless switched off. With the App set,
 * it reads and fixes with App tokens; without it, it reads with `GITHUB_REVIEW_TOKEN` or anonymously.
 */
export function reviewSettingsFor(env: ReviewEnv, fetcher: Fetch, org: string): ReviewSettings | undefined {
  if (env.WBOARD_REVIEW?.trim().toLowerCase() === "off") return undefined;
  const app = appFrom(env, fetcher);
  const token = app ? undefined : env.GITHUB_REVIEW_TOKEN?.trim() || undefined;
  const allowedModels = app
    ? () => appAllowlist(app, org, fetcher)
    : () => orgAllowlist(org, { fetch: fetcher, token });
  const credentials = credentialsFor(env as unknown as Readonly<Record<string, unknown>>, org, app);
  const base = { policy: orgReviewPolicy(), payer: "org" as const, fetch: fetcher, allowedModels };
  return { ...base, ...(token && { token }), ...(app && { readToken: appReadToken(app, org) }), ...credentials };
}

function refusal(
  settings: ReviewSettings,
  writer: RunRecord,
  round: number,
  model?: string,
  pull?: number,
  left?: number,
): string | undefined {
  const last = Math.min(settings.policy.maxRounds, MAX_ROUNDS);
  if (round > last) return `round ${round} is past the last round, ${last}, so a person reviews`;
  if (writer.payer !== settings.payer) return `reviews cannot bill ${PAYER_LABEL[writer.payer]} yet`;
  if (!model) return `no reviewer model pairs with ${writer.model}`;
  if (pull === undefined) return "the pull request is not in the task's repository";
  // Without the writer's cost, what is left of the budget is unknown, so nothing is paid for.
  if (writer.usage?.cents === undefined) return "writer cost unknown";
  if ((left ?? 0) < MIN_REVIEW_CENTS) return "too little budget is left to review";
  return undefined;
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * startReview starts one reviewer session for a pull request a cloud session reported done, for the round after the
 * pull request's last ended review, unless a reviewer started after the writer ended. Past the policy's last round it
 * records a failed review instead, so the card sends it to a person. It reads the org's model allowlist, then reserves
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
  // A restart of a review its host never took (#374) has the same round, and its own key and link to that review.
  const round = again?.review?.round ?? roundAfter(writer, pullRequest, await internal.forTask(writer.task));
  if (round === undefined) return undefined;
  const model = reviewerFor(writer.model, settings.policy);
  const pilot = { userId: writer.userId, login: writer.pilot };
  const intent = {
    pilot,
    task: writer.task,
    model: model ?? "none",
    payer: writer.payer,
    delegation: writer.delegation,
  };
  const review: ReviewRecord = { pullRequest, round, writer: writer.id };
  // The cap is what the delegation has left, not what the writer left (#268).
  const budgetCents = (await delegationLeft(internal, writer)) ?? 0;
  const intentKey = again ? againKey(writer.task, pullRequest, round) : reviewKey(writer.task, pullRequest, round);
  const pull = pullIn(writer.task, pullRequest);
  const refused = refusal(settings, writer, round, model, pull, budgetCents);
  // Read the allowlist and get a read token before reserving: a transient failure then leaves nothing reserved, and the
  // sweep tries again.
  const now = deps.now();
  const allowed = refused || !model ? undefined : await allowlistRefusal(model, settings, writer, now);
  const repo = parseTask(writer.task)?.repo ?? "";
  const read = refused || !model || allowed ? undefined : await reviewRead(settings, repo, writer, now);
  const allow = allowed ?? (read && "reason" in read ? read : undefined);
  if (allow?.retry)
    return void console.warn("wboard review:", writer.task, pullRequest, "will retry:", allow.reason.slice(0, 200));
  const reservation = await internal.reserve({
    ...newRecord(intent, adapter, deps.now()),
    ...(again && { retryOf: again.id }),
    budgetCents,
    intentKey,
    review,
  });
  if (reservation.kind === "existing") return reservation.session;
  if (reservation.kind === "refused") return void console.warn("wboard review:", writer.task, reservation.reason);
  if (reservation.kind === "conflict") return void console.warn("wboard review:", writer.task, "has a live session");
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
    bound = { ...review, head: material.headSha, truncated: material.issueCut || material.diffCut };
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
