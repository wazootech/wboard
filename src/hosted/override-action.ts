import { MAX_WHY } from "@/core/seal/waiver.ts";
import { OVERRIDE_CATEGORIES, overrideApplies, type GateOverride } from "@/core/log/override.ts";
import { repoPermission, roleAtLeast } from "@/hosted/repo-permission.ts";
import { livePatch } from "@/hosted/waiver-live.ts";
import type { WaiverActionDeps } from "@/hosted/waiver-signer.ts";
import { Refused } from "@/web/delegation-routes.ts";
import type { OverrideActions } from "@/web/run-routes.ts";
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

/**
 * prepare reads fresh everything an override rests on. The person needs `write` on the work item's repository, what
 * merging on GitHub needs, read last so it is the role held when they record.
 */
async function prepare(deps: WaiverActionDeps, runId: string) {
  const { userId, login, accessToken } = deps.session;
  if (userId === undefined) throw new Refused(403, "sign out and in again to record an override");
  const state = await call<OverrideState>(deps, runId);
  const live = await livePatch({ task: state.task, done: state.pullRequest }, accessToken, deps.fetch);
  const repository = state.task.split("#")[0] as string;
  const role = await repoPermission(login, repository, accessToken, deps.fetch, userId);
  if (!roleAtLeast(role, "write")) throw new Refused(403, `recording an override needs write on ${repository}`);
  const { startedBy, overrides, task: _task, ...decision } = state;
  const shown = overrides.map((o: GateOverride) => ({ ...o, applies: overrideApplies(o, live) }));
  return { userId, terms: { runId, ...decision, ...live, ownRun: startedBy === userId, overrides: shown } };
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
      const { userId, terms } = await prepare(deps, runId);
      const seen = (body ?? {}) as Record<string, unknown>;
      const again = "; read the preview again";
      if (seen.headSha !== terms.headSha) throw new Refused(409, `the head changed since the preview${again}`);
      if (seen.patchIdentity !== terms.patchIdentity)
        throw new Refused(409, `the patch changed since the preview${again}`);
      // The object compares the decision, in the transaction of the write.
      const { headSha, patchIdentity } = terms;
      const decisionSeq = seen.decisionSeq as number;
      return call<GateOverride>(deps, runId, { ...said, userId, decisionSeq, headSha, patchIdentity });
    },
  };
}
