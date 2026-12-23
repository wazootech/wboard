import type { Fetch } from "@/core/fetch.ts";
import type { RepoReader } from "@/core/scm/repo-reader.ts";
import { startedRun } from "@/core/scm/person.ts";
import { overrideActions } from "@/hosted/override-action.ts";
import { isOrgOwner } from "@/hosted/org-role.ts";
import { waiverActions } from "@/hosted/waiver-action.ts";
import { Refused } from "@/web/delegation-routes.ts";
import type { RunActions } from "@/web/run-routes.ts";
import { internalFor } from "@/worker/internal.ts";
import { PROFILE_PATH } from "@/worker/profile.ts";
import { ORG_HEADER, type PresenceStub } from "@/worker/route.ts";

/** RunActionDeps is what a signed-in person's run actions need. */
export interface RunActionDeps {
  org: string;
  presence: PresenceStub;
  session: { login: string; userId?: number; accessToken: string };
  fetch: Fetch;
  /** read reads repositories as the signed-in person. */
  read: RepoReader;
}

/** runActions are the web view's run changes for one signed-in person: asking to recapture a failed seal, and waiving one. */
export function runActions(deps: RunActionDeps): RunActions {
  const internal = internalFor(deps.org, deps.presence);
  return {
    waivers: waiverActions(deps),
    overrides: overrideActions(deps),
    async recapture(runId) {
      const { userId } = deps.session;
      if (userId === undefined) throw new Refused(403, "sign out and in again to recapture evidence");
      const run = await internal.get(runId);
      if (!run) throw new Refused(404, "no such run");
      // By account, never by login: a login can be renamed, and then taken by someone else (#250).
      if (!startedRun(run, userId) && !(await isOrgOwner(deps.org, deps.session.accessToken, deps.fetch)))
        throw new Refused(403, "only the run's pilot or an org owner may recapture its evidence");
      const request = new Request(`https://presence.internal${PROFILE_PATH}${userId}`);
      request.headers.set(ORG_HEADER, deps.org);
      const profile = await deps.presence.fetch(request);
      if (!profile.ok) throw new Refused(403, "no profile for you on this board yet");
      const { id } = (await profile.json()) as { id: string };
      await internal.requestRecapture?.(runId, id);
    },
  };
}
