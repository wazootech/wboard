import { hostAdapter } from "@/backend/host-adapter.ts";
import type { BoardDeps } from "@/hosted/board.ts";
import { boardConfig } from "@/hosted/board-config.ts";
import { CLOUD_RUNNER, type CloudDeps, cloudRunner } from "@/hosted/cloud-start.ts";
import { cloudStartWithTerms, cloudTerms } from "@/hosted/cloud-terms.ts";
import { type HostStartDeps, startOnHost } from "@/hosted/host-start.ts";
import { hostedRoles, hostedStamp, type StampDeps } from "@/hosted/hosted-stamp.ts";
import type { RepositoryIdReader } from "@/core/scm/repository.ts";
import { repositoryNoter } from "@/hosted/note-repository.ts";
import { previewNoter } from "@/hosted/preview-reads.ts";
import { askingOwner, isOrgOwner } from "@/hosted/org-role.ts";
import type { PresenceClient } from "@/presence/client.ts";
import type { Actions, StartRequest } from "@/web/actions.ts";
import { hostLinkFor } from "@/worker/host-link.ts";
import { internalFor } from "@/worker/internal.ts";

/**
 * cloudActions adds the cloud to Start's hosts, and sends a cloud Start to cloudStart instead of a host, once
 * paidStart has settled who pays (#93). It also lists a repository's factory roles, which only a host Start takes (#382).
 */
export function cloudActions(
  deps: BoardDeps & Pick<StampDeps, "readFactory"> & { readRepositoryId: RepositoryIdReader },
  presence: PresenceClient,
): Pick<Actions, "runners" | "start" | "terms" | "roles"> {
  const { cloud, session, org } = deps;
  const plain = (request: StartRequest) => presence.start(request);
  const owner = () => isOrgOwner(org, session.accessToken, deps.fetch);
  const internal = askingOwner(internalFor(org, deps.presence), owner);
  // A Start on a host that can run headless enters the review loop (#256); otherwise it opens the harness as before.
  const stamp = hostedStamp(deps);
  const found = hostedRoles(deps);
  const note = repositoryNoter(org, deps.readRepositoryId, deps.presence);
  const hosts: HostStartDeps = {
    session,
    adapter: hostAdapter(hostLinkFor(org, deps.presence)),
    internal,
    presence,
    now: Date.now,
    stamp,
    role: found?.role,
    note,
  };
  const local = {
    runners: () => presence.runners(),
    start: (request: StartRequest) => startOnHost(hosts, request, plain),
    ...(found && { roles: found.roles }),
  };
  if (!cloud) return local;
  const models = async () => cloud.models(await boardConfig(org, session.accessToken, deps.fetch));
  const { adapter, tools } = cloud;
  const cloudDeps: CloudDeps = { session, adapter, internal, presence, models, now: Date.now, tools, stamp, note };
  return {
    ...local,
    runners: async () => {
      const [runners, own] = await Promise.all([local.runners(), cloudRunner(cloudDeps).catch(() => undefined)]);
      return own && own.harnesses.length > 0 ? [own, ...runners] : runners;
    },
    start: async (request) =>
      request.runner !== CLOUD_RUNNER ? local.start(request) : cloudStartWithTerms(cloudDeps, deps.bindings, request),
    terms: (request) => {
      // Previews share a read; the click above makes its own.
      const shared = previewNoter(note, JSON.stringify([org, session.userId]));
      return cloudTerms({ ...cloudDeps, note: shared }, deps.bindings, request);
    },
  };
}
