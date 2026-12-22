import { MAX_WHY } from "@/core/seal/waiver.ts";
import { OVERRIDE_CATEGORIES, overrideApplies, unreviewedOf, type GateOverride } from "@/core/log/override.ts";
import { repoPermission, roleAtLeast } from "@/hosted/repo-permission.ts";
import { livePatch } from "@/hosted/waiver-live.ts";
import { signer, type WaiverActionDeps } from "@/hosted/waiver-signer.ts";
import { Refused } from "@/web/delegation-routes.ts";
import type { OverrideActions } from "@/web/run-routes.ts";
import { internalFor } from "@/worker/internal.ts";
import { OVERRIDES_PATH, type OverrideState } from "@/worker/override-route.ts";
import { ORG_HEADER } from "@/worker/route.ts";

/** call sends one request about a review to the org's PresenceObject, and turns its refusal into a 409. */
async function call<T>(deps: WaiverActionDeps, runId: string, body?: object): Promise<T> {
  const url = `https://presence.internal${OVERRIDES_PATH}${encodeURIComponent(runId)}`;
  const init = body ? { method: "POST", body: JSON.stringify(body) } : {};
  const request = new Request(url, init);
  request.headers.set(ORG_HEADER, deps.org);
  const response = await deps.presence.fetch(request);
  const answer = (await response.json()) as T & { error?: string };
  if (response.status === 409) throw new Refused(409, answer.error ?? "refused");
  if (!response.ok) throw new Error(`override: HTTP ${response.status}`);
  return answer;
}

/** mayRecord refuses unless the person holds `write` on the repository now. */
async function mayRecord(deps: WaiverActionDeps, repository: string, userId: number): Promise<void> {
  const { login, accessToken } = deps.session;
  const role = await repoPermission(login, repository, accessToken, deps.fetch, userId);
  if (!roleAtLeast(role, "write")) throw new Refused(403, `recording an override needs write on ${repository}`);
}

/**
 * prepare reads fresh everything an override rests on, and refuses unless this person may record one. They need a
 * profile, then `write` on the work item's repository, what merging on GitHub needs: both are checked before anything
 * about the decision is read, so a refusal says nothing about it.
 */
async function prepare(deps: WaiverActionDeps, runId: string) {
  const { userId } = await signer(deps, "record an override");
  const run = await internalFor(deps.org, deps.presence).get(runId);
  if (!run) throw new Refused(409, "nothing to override: no such review");
  const repository = run.task.split("#")[0] as string;
  await mayRecord(deps, repository, userId);
  const { startedBy, overrides, task, ...decision } = await call<OverrideState>(deps, runId);
  const live = await livePatch({ task, done: decision.pullRequest }, deps.session.accessToken, deps.fetch);
  const shown = overrides.map((o: GateOverride) => ({ ...o, applies: overrideApplies(o, live) }));
  const marks = { ownRun: startedBy === userId, unreviewedHead: unreviewedOf(live.headSha, decision.reviewedHeads) };
  return { userId, repository, terms: { runId, ...decision, ...live, ...marks, overrides: shown } };
}

/** reasonOf takes the two things a person says; nothing else in the body is ever recorded. */
function reasonOf(body: unknown) {
  const { reasonCategory, why } = (body ?? {}) as { reasonCategory?: unknown; why?: unknown };
  const category = OVERRIDE_CATEGORIES.find((name) => name === reasonCategory);
  if (!category) throw new Refused(400, `reasonCategory is one of ${OVERRIDE_CATEGORIES.join(", ")}`);
  const text = typeof why === "string" ? why.trim() : "";
  if (!text || text.length > MAX_WHY) throw new Refused(400, `why is 1 to ${MAX_WHY} characters`);
  return { reasonCategory: category, why: text };
}

/**
 * overrideActions are the web view's override preview and record for one signed-in person (#439). The body repeats the
 * preview's `decisionSeq`, `headSha` and `patchIdentity`, which are only compared with what the server reads again.
 */
export function overrideActions(deps: WaiverActionDeps): OverrideActions {
  return {
    preview: async (runId) => (await prepare(deps, runId)).terms,
    async record(runId, body) {
      const said = reasonOf(body);
      const { userId, repository, terms } = await prepare(deps, runId);
      const seen = (body ?? {}) as Record<string, unknown>;
      const again = "; read the preview again";
      if (seen.headSha !== terms.headSha) throw new Refused(409, `the head changed since the preview${again}`);
      if (seen.patchIdentity !== terms.patchIdentity)
        throw new Refused(409, `the patch changed since the preview${again}`);
      // The object compares the decision, in the transaction of the write.
      const { headSha, patchIdentity } = terms;
      const decisionSeq = seen.decisionSeq as number;
      // Again just before the write: the role may have been taken away during the reads above.
      await mayRecord(deps, repository, userId);
      return call<GateOverride>(deps, runId, { ...said, userId, decisionSeq, headSha, patchIdentity });
    },
  };
}
