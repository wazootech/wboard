import { parseOrgs, routeToOrg } from "@/worker/route.ts";

export { PresenceObject } from "@/worker/durable-object.ts";

/** PresenceStub is the part of a Durable Object stub the Worker uses. */
export interface PresenceStub {
  fetch(request: Request): Promise<Response>;
}

/** Env is the Worker's bindings, as `wrangler.jsonc` declares them. */
export interface Env {
  /** One PresenceObject per org, named by the org. */
  PRESENCE: { getByName(name: string): PresenceStub };
  /** The orgs this Worker serves, comma-separated. */
  ORGS?: string;
}

/** worker is the Worker entry: it routes `/<org>/...` to that org's PresenceObject. */
const worker = {
  fetch: (request: Request, env: Env): Promise<Response> | Response =>
    routeToOrg(request, parseOrgs(env.ORGS), (org, inner) => env.PRESENCE.getByName(org).fetch(inner)),
};

export default worker;
