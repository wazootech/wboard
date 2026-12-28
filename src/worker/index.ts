import { type ReviewEnv, reviewSettingsFor } from "@/github/review-settings.ts";
import { memberCheckFor } from "@/github/org-member.ts";
import type { Fetch } from "@/core/fetch.ts";
import { cloudAdapter, createHosted, type HostedEnv } from "@/hosted/index.ts";
import { type SyncDeps, syncOrg } from "@/worker/cloud-sync.ts";
import { HOST_ADAPTER } from "@/backend/host-adapter.ts";
import { syncHosts } from "@/worker/host-sync.ts";
import { sweepOrphans } from "@/worker/orphan-sweep.ts";
import { internalFor } from "@/worker/internal.ts";
import { messagesFor } from "@/worker/message-access.ts";
import { parseOrgs, type PresenceStub, routeToOrg, freshStub } from "@/worker/route.ts";

export { BoardObject } from "@/worker/board-object.ts";
export { PresenceObject } from "@/worker/durable-object.ts";

/** Env is the Worker's bindings and secrets, as `wrangler.jsonc` and README.md describe them. */
export interface Env extends HostedEnv, ReviewEnv {
  /** One PresenceObject per org, named by the org. */
  PRESENCE: { getByName(name: string): PresenceStub };
  /** One BoardObject per person and org, named `<org>/<login>`, caching their tasks. */
  BOARDS: { getByName(name: string): PresenceStub };
  /** The orgs this Worker serves, comma-separated. */
  ORGS?: string;
}

/**
 * worker is the Worker entry: it routes `/<org>/v1/...` to that org's PresenceObject, and serves sign-in and the
 * hosted dashboard when the GitHub App's secrets are set.
 */
const worker = {
  async fetch(request: Request, env: Env, ctx?: { waitUntil(work: Promise<unknown>): void }): Promise<Response> {
    const orgs = parseOrgs(env.ORGS);
    const presence = (org: string) => env.PRESENCE.getByName(org);
    const boards = (org: string, login: string) => env.BOARDS.getByName(`${org}/${login}`);
    const waitUntil = ctx && ((work: Promise<unknown>) => ctx.waitUntil(work));
    const stillMember = memberCheckFor(env, (input, init) => fetch(input, init));
    const hosted = await createHosted(env, orgs, presence, boards, waitUntil, stillMember);
    return routeToOrg(request, orgs, (org, inner) => presence(org).fetch(inner), hosted);
  },

  /**
   * scheduled syncs every org's sessions: its runs on people's hosts (#256), and its cloud sessions when cloud
   * sessions are configured.
   */
  async scheduled(_controller: unknown, env: Env, ctx: { waitUntil(promise: Promise<unknown>): void }): Promise<void> {
    const adapter = cloudAdapter(env);
    const orgs = [...parseOrgs(env.ORGS)];
    const github: Fetch = (input, init) => fetch(input, init);
    const sync = (org: string) => {
      // A fresh stub for each request: the final write of a review is retried, and a stub that threw may stay broken.
      const presence = freshStub(env.PRESENCE, org);
      const internal = internalFor(org, presence);
      const review = reviewSettingsFor(env, github, org);
      const hosts = syncHosts(org, presence, internal, review);
      const orphans = sweepOrphans(internal, [HOST_ADAPTER, ...(adapter ? [adapter.id] : [])], Date.now());
      if (!adapter) return [hosts, orphans];
      const deps: SyncDeps = { adapter, internal, messages: messagesFor(org, presence), now: Date.now, review };
      return [syncOrg(deps), hosts, orphans];
    };
    ctx.waitUntil(Promise.allSettled(orgs.flatMap(sync)));
  },
};

export default worker;
