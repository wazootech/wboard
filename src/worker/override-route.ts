import { type GateOverride, type MergedPull, mergeMarkOf } from "@/core/log/override.ts";
import type { EventLog } from "@/worker/event-log.ts";
import { mergeRefusal } from "@/worker/override-checks.ts";
import { decisionOf, overridesOf, recordOverride, type RunsRead, type Signing } from "@/worker/override-store.ts";
import { profileHas, profileName, profileOfAccount } from "@/worker/profile.ts";
import type { RecaptureKv } from "@/worker/seal-recapture.ts";

/** OVERRIDES_PATH is where the Worker reads and records a review's gate overrides. It is never routed from outside. */
export const OVERRIDES_PATH = "/internal/overrides/";

/** OverrideState is what is stored about a review's decision: the decision, and the overrides of it. */
export interface OverrideState {
  decisionSeq: number;
  outcome: string;
  /** reason is the gate's line, as the card shows it. */
  reason: string;
  /** question is what a gap leaves to decide (#251). */
  question?: string;
  task: string;
  pullRequest: string;
  reviewedHeads: string[];
  /** startedBy is the GitHub account that started the run. */
  startedBy: number | null;
  /** overrides are those recorded, each with the login its profile last linked, when one is stored. */
  overrides: (GateOverride & { byLogin?: string })[];
}

/** OverrideRequest is what the Worker asks the object to record, after it has checked the person. */
export interface OverrideRequest extends Omit<Signing, "person" | "ownRun" | "merge"> {
  /** userId is the signed-in person's GitHub account; the object, never the caller, names their profile. */
  userId: number;
  /** merged is the merge GitHub reports, when the pull request is already merged. */
  merged?: MergedPull;
}

/**
 * handleOverrides answers `GET` and `POST /internal/overrides/<review run>`. The person is the profile stored for the
 * account, so no request can name a profile or an agent. A `GET` naming a `mergeSha`, `headSha` and `patchIdentity` is
 * refused unless that merge may be recorded on. A refusal is a 409 with its reason.
 */
export async function handleOverrides(
  request: Request,
  log: EventLog,
  runs: RunsRead,
  kv: RecaptureKv,
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const runId = decodeURIComponent(url.pathname.slice(OVERRIDES_PATH.length));
    if (request.method === "GET") {
      const decided = decisionOf(log, runs, runId);
      const { run, event, outcome, reviewedHeads, reason, question } = decided;
      const review = run.review!;
      const [mergeSha, headSha, patchIdentity] = ["mergeSha", "headSha", "patchIdentity"].map(
        (name) => url.searchParams.get(name) ?? "",
      ) as [string, string, string];
      const refusal = mergeSha ? mergeRefusal(log, decided, { mergeSha, headSha, patchIdentity }) : undefined;
      if (refusal) throw new Error(`override refused: ${refusal}`);
      const state: OverrideState = {
        decisionSeq: event.seq,
        outcome,
        reason,
        ...(question && { question }),
        task: run.task,
        pullRequest: review.pullRequest,
        reviewedHeads,
        startedBy: run.userId ?? null,
        overrides: overridesOf(log, run.id).map((o) => ({ ...o, byLogin: profileName(kv, o.by) })),
      };
      return Response.json(state);
    }
    if (request.method !== "POST") return Response.json({ error: "method not allowed" }, { status: 405 });
    const { userId, decisionSeq, headSha, patchIdentity, reasonCategory, why, merged } =
      (await request.json()) as OverrideRequest;
    // A string would still find the profile, and then never match the account that started the run.
    if (!Number.isInteger(userId) || userId <= 0) throw new Error("override refused: not a GitHub account ID");
    const person = profileOfAccount(kv, userId);
    if (!person || !profileHas(kv, person)) throw new Error("override refused: no person profile records it");
    const decision = decisionOf(log, runs, runId);
    const ownRun = decision.run.userId === userId;
    const merge = merged && mergeMarkOf(merged, userId);
    const signing = { person, decisionSeq, headSha, patchIdentity, reasonCategory, why, ownRun, merge };
    return Response.json(recordOverride(log, decision, signing));
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 409 });
  }
}
