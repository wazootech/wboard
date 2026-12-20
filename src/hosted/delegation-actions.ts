import type { BackendAdapter } from "@/backend/contract.ts";
import { hostAdapter } from "@/backend/host-adapter.ts";
import { endRetracted } from "@/backend/review-policy/retract.ts";
import type { Delegation } from "@/core/delegation/types.ts";
import { type DelegationView, viewOf } from "@/core/delegation/view.ts";
import { isFinal } from "@/core/lifecycle.ts";
import { evidenceView } from "@/core/seal/view.ts";
import type { RunRecord } from "@/core/run.ts";
import type { Fetch } from "@/github/client.ts";
import { isOrgOwner } from "@/hosted/org-role.ts";
import { type DelegationActions, type DelegationDetail, Refused } from "@/web/delegation-routes.ts";
import { DELEGATIONS_PATH } from "@/worker/delegations-route.ts";
import { type Internal, internalFor } from "@/worker/internal.ts";
import { hostLinkFor } from "@/worker/host-link.ts";
import { PROFILE_PATH } from "@/worker/profile.ts";
import { ORG_HEADER, type PresenceStub } from "@/worker/route.ts";

/** DelegationActionDeps is what a signed-in person's delegation actions need. */
export interface DelegationActionDeps {
  org: string;
  presence: PresenceStub;
  /** login, userId, and accessToken are the signed-in person's; a session without an account ID cannot change anything. */
  session: { login: string; userId?: number; accessToken: string };
  fetch: Fetch;
  /** adapters stop a live run, by the adapter ID its record names. */
  adapters: BackendAdapter[];
}

const BASE = "https://presence.internal";

async function refusal(response: Response): Promise<Refused> {
  const { error } = (await response.json().catch(() => ({}))) as { error?: string };
  const message = error ?? `HTTP ${response.status}`;
  const status = response.status === 404 ? 404 : message.startsWith("only the delegator") ? 403 : 409;
  return new Refused(status, message);
}

/** stopLiveRuns ends each live run under a retracted delegation; one whose stop failed stays live for the next sync. */
async function stopLiveRuns(deps: DelegationActionDeps, internal: Internal, d: Delegation): Promise<void> {
  const runs = (await internal.forTask(d.granted.workItem)).filter((r) => r.delegation === d.id && !isFinal(r.state));
  for (const run of runs) {
    const adapter = deps.adapters.find((a) => a.id === run.adapter);
    if (!(await endRetracted(adapter, internal, run, Date.now())))
      console.warn("wboard retract: could not stop", run.id);
  }
}

const runLine = (r: RunRecord): DelegationDetail["runs"][number] => ({
  id: r.id,
  state: r.state,
  harness: r.harness,
  model: r.model,
  startedAt: r.startedAt,
  ...(r.endedAt !== undefined && { endedAt: r.endedAt }),
  ...(r.reason && { reason: r.reason }),
  ...(r.cause && { cause: r.cause }),
});

/** boardDelegations is a hosted board's delegation actions, stopping a retracted run on its host or in the cloud. */
export function boardDelegations(
  deps: Omit<DelegationActionDeps, "adapters"> & { cloud?: { adapter: BackendAdapter } },
) {
  const { cloud, ...rest } = deps;
  const host = hostAdapter(hostLinkFor(deps.org, deps.presence));
  return delegationActions({ ...rest, adapters: cloud ? [host, cloud.adapter] : [host] });
}

/** delegationActions are the web view's delegation reads and changes for one signed-in person of an org. */
export function delegationActions(deps: DelegationActionDeps): DelegationActions {
  const internal = internalFor(deps.org, deps.presence);
  const call = async (method: string, path: string, body?: unknown) => {
    const request = new Request(`${BASE}${path}`, { method, body: body === undefined ? null : JSON.stringify(body) });
    request.headers.set(ORG_HEADER, deps.org);
    return deps.presence.fetch(request);
  };
  const read = async (id: string): Promise<Delegation | undefined> => {
    const response = await call("GET", `${DELEGATIONS_PATH}${encodeURIComponent(id)}`);
    return response.ok ? ((await response.json()) as Delegation) : undefined;
  };
  const view = async (d: Delegation): Promise<DelegationView> => viewOf(d, await internal.delegationSpend(d.id));
  // Who acts, as the profile minted for their GitHub account, and whether they own the org.
  const actor = async () => {
    const { userId } = deps.session;
    if (userId === undefined) throw new Refused(403, "sign out and in again to change a delegation");
    const response = await call("GET", `${PROFILE_PATH}${userId}`);
    if (!response.ok) throw new Refused(403, "no profile for you on this board yet");
    const { id } = (await response.json()) as { id: string };
    return { by: id, owner: await isOrgOwner(deps.org, deps.session.accessToken, deps.fetch) };
  };
  const change = async (id: string, patch: (who: Awaited<ReturnType<typeof actor>>) => unknown) => {
    const response = await call("PATCH", `${DELEGATIONS_PATH}${encodeURIComponent(id)}`, patch(await actor()));
    if (!response.ok) throw await refusal(response);
    return (await response.json()) as Delegation;
  };
  return {
    async chain(task) {
      const response = await call("GET", `${DELEGATIONS_PATH}?task=${encodeURIComponent(task)}`);
      if (!response.ok) throw await refusal(response);
      return Promise.all(((await response.json()) as Delegation[]).map(view));
    },
    async one(id) {
      const d = await read(id);
      if (!d) return undefined;
      const runs = (await internal.forTask(d.granted.workItem)).filter((r) => r.delegation === id);
      const since = (await internal.sealsSince?.()) ?? Infinity;
      const lines = await Promise.all(
        runs.map(async (r) => {
          const ended = r.endedAt;
          const write = !!r.delegation && !r.legacy && ended !== undefined && ended >= since;
          const evidence =
            ended === undefined && !r.review
              ? undefined
              : evidenceView({
                  seals: write ? ((await internal.sealsFor?.(r.id)) ?? []) : [],
                  endedAt: ended ?? 0,
                  now: Date.now(),
                  role: r.review ? "read" : write ? "write" : "predates",
                });
          return { ...runLine(r), ...(evidence && { settlement: evidence.state, unsettled: evidence.unsettled }) };
        }),
      );
      return { delegation: await view(d), runs: lines };
    },
    // A narrowing from the web never clears a parked delegation's binding: a parked delegation ends by supersession or retraction.
    async narrow(id, term, to) {
      return view(await change(id, (who) => ({ narrow: { term, to, ...who } })));
    },
    async retract(id, reason) {
      const d = await change(id, (who) => ({ retract: { reason, ...who } }));
      await stopLiveRuns(deps, internal, d);
      return view(d);
    },
  };
}
