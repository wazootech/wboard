import { startedRun } from "@/core/scm/person.ts";
import { MAX_WHY } from "@/core/seal/waiver.ts";
import {
  OVERRIDE_CATEGORIES,
  overrideApplies,
  unreviewedOf,
  mergeMarkOf,
  type GateOverride,
} from "@/core/log/override.ts";
import { repoPermission, roleAtLeast } from "@/hosted/repo-permission.ts";
import { livePatch } from "@/hosted/waiver-live.ts";
import { signer, type WaiverActionDeps } from "@/hosted/waiver-signer.ts";
import { Refused } from "@/web/delegation-routes.ts";
import type { OverrideActions } from "@/web/run-routes.ts";
import { internalFor } from "@/worker/internal.ts";
import { OVERRIDES_PATH, type OverrideState } from "@/worker/override-route.ts";
import { ORG_HEADER } from "@/worker/route.ts";

/** call sends one request about a review to the org's PresenceObject, and turns its refusal into a 409. */
async function call<T>(deps: WaiverActionDeps, runId: string, body?: object, query = ""): Promise<T> {
  const url = `https://presence.internal${OVERRIDES_PATH}${encodeURIComponent(runId)}${query}`;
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
 * about the decision is read, so a refusal says nothing about it. A merged pull request is refused unless the object
 * allows that merge to be recorded on.
 */
async function prepare(deps: WaiverActionDeps, runId: string) {
  const { userId, profile } = await signer(deps, "record an override");
  const run = await internalFor(deps.org, deps.presence).get(runId);
  if (!run) throw new Refused(409, "nothing to override: no such review");
  const repository = run.task.split("#")[0] as string;
  await mayRecord(deps, repository, userId);
  const { overrides, task, ...decision } = await call<OverrideState>(deps, runId);
  const own = { task, done: decision.pullRequest };
  const { merged, ...live } = await livePatch(own, deps.read, true);
  if (merged) {
    const { headSha, patchIdentity } = live;
    await call(deps, runId, undefined, `?${new URLSearchParams({ mergeSha: merged.sha, headSha, patchIdentity })}`);
  }
  const shown = overrides.map((o) => ({ ...o, applies: overrideApplies(o, live), yours: o.by === profile }));
  const marks = { ownRun: startedRun(run, userId), unreviewedHead: unreviewedOf(live.headSha, decision.reviewedHeads) };
  const merge = merged ? mergeMarkOf(merged, userId) : null;
  const terms = { runId, ...decision, ...live, ...marks, merge, overrides: shown };
  return { userId, repository, merged, terms };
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
 * preview's `decisionSeq`, `headSha`, `patchIdentity` and, for a merged pull request, `mergeSha`, which are only
 * compared with what the server reads again.
 */
export function overrideActions(deps: WaiverActionDeps): OverrideActions {
  return {
    preview: async (runId) => (await prepare(deps, runId)).terms,
    async record(runId, body) {
      const said = reasonOf(body);
      const { userId, repository, merged, terms } = await prepare(deps, runId);
      const seen = (body ?? {}) as Record<string, unknown>;
      const again = "; read the preview again";
      if (seen.headSha !== terms.headSha) throw new Refused(409, `the head changed since the preview${again}`);
      if (seen.patchIdentity !== terms.patchIdentity)
        throw new Refused(409, `the patch changed since the preview${again}`);
      if ((seen.mergeSha ?? undefined) !== merged?.sha)
        throw new Refused(409, `the pull request was merged since the preview${again}`);
      // The object compares the decision, in the transaction of the write.
      const { headSha, patchIdentity } = terms;
      const decisionSeq = seen.decisionSeq as number;
      // Again just before the write: the role may have been taken away during the reads above.
      await mayRecord(deps, repository, userId);
      return call<GateOverride>(deps, runId, { ...said, userId, decisionSeq, headSha, patchIdentity, merged });
    },
  };
}
