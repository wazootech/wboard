import type { Fetch } from "@/core/fetch.ts";
import type { RepoReader } from "@/core/scm/repo-reader.ts";
import { boardMayWaive } from "@/hosted/waiver-rules.ts";
import { Refused } from "@/web/delegation-routes.ts";
import { internalFor } from "@/worker/internal.ts";
import { PROFILE_PATH } from "@/worker/profile.ts";
import { ORG_HEADER, type PresenceStub } from "@/worker/route.ts";

/** WaiverActionDeps is what a signed-in person's waiver needs. */
export interface WaiverActionDeps {
  org: string;
  presence: PresenceStub;
  session: { login: string; userId?: number; accessToken: string };
  fetch: Fetch;
  /** read reads repositories as the signed-in person. */
  read: RepoReader;
}

/** signer is the signed-in person's account ID and profile ID, once they have a profile on this board. */
export async function signer(
  deps: WaiverActionDeps,
  doing = "waive evidence",
): Promise<{ userId: number; profile: string }> {
  const { userId } = deps.session;
  if (userId === undefined) throw new Refused(403, `sign out and in again to ${doing}`);
  const request = new Request(`https://presence.internal${PROFILE_PATH}${userId}`);
  request.headers.set(ORG_HEADER, deps.org);
  const found = await deps.presence.fetch(request);
  if (!found.ok) throw new Refused(403, "no profile for you on this board yet");
  return { userId, profile: ((await found.json()) as { id: string }).id };
}

/** withdrawnWaivers lists the ids of a run's waivers that a withdrawal stops, for the preview. */
export async function withdrawnWaivers(deps: WaiverActionDeps, runId: string): Promise<string[]> {
  const internal = internalFor(deps.org, deps.presence);
  // All first: a waiver signed between the two reads must not look withdrawn.
  const signed = (await internal.signedWaivers?.(runId)) ?? [];
  const counted = new Set(((await internal.waiversFor?.(runId)) ?? []).map((w) => w.id));
  return signed.flatMap((w) => (counted.has(w.id) ? [] : [w.id])).sort();
}

/**
 * withdraw withdraws one waiver of a run. Its signer may; anyone else needs the role `waivers.minimumRole` names on
 * every waived repository. `ownRuns` does not apply: withdrawing only closes the gate.
 */
export async function withdraw(deps: WaiverActionDeps, runId: string, body: unknown): Promise<object> {
  const { userId, profile } = await signer(deps);
  const { waiverId } = (body ?? {}) as { waiverId?: unknown };
  if (typeof waiverId !== "string") throw new Refused(400, "send the waiverId to withdraw");
  const internal = internalFor(deps.org, deps.presence);
  if (!internal.signedWaivers || !internal.withdrawWaiver) throw new Refused(409, "this board cannot sign waivers");
  const waiver = (await internal.signedWaivers(runId)).find((w) => w.id === waiverId);
  if (!waiver) throw new Refused(404, "the run has no such waiver");
  if (waiver.waivedBy !== profile) await boardMayWaive(deps, waiver.scopes, false);
  const { withdrawnBy, signedAt } = await internal.withdrawWaiver(runId, { userId, waiverId });
  return { waiverId, withdrawn: true, withdrawnBy, withdrawnAt: signedAt };
}
