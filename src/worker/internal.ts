import type { DelegationSpend } from "@/core/delegation/types.ts";
import type { SessionRecord } from "@/core/session.ts";
import type { SessionSpend } from "@/core/spend.ts";
import { DELEGATIONS_PATH } from "@/worker/delegations-route.ts";
import { LEASES_PATH, type LeaseRequest } from "@/worker/leases.ts";
import type { Reservation } from "@/worker/reserve.ts";
import { ORG_HEADER, type PresenceStub } from "@/worker/route.ts";
import type { SessionUpdate } from "@/worker/session-update.ts";
import { START_GRANT_PATH, type StartGrantRequest, type StartResult } from "@/worker/start-grant.ts";
import { SESSIONS_PATH } from "@/worker/sessions-route.ts";
import { SPEND_PATH } from "@/worker/spend.ts";

const BASE = "https://presence.internal";

/** Internal is the Worker's typed access to one org's session registry, leases, and spend. */
export interface Internal {
  reserve(record: SessionRecord): Promise<Reservation>;
  /**
   * start grants a Start's delegation and reserves its run in one step (#266), so a refused run leaves no orphan grant.
   * With `preview` it only returns the terms to show.
   */
  start(request: StartGrantRequest): Promise<StartResult>;
  update(id: string, change: SessionUpdate): Promise<SessionRecord | undefined>;
  live(): Promise<SessionRecord[]>;
  /** get reads one session by wboard's ID. */
  get(id: string): Promise<SessionRecord | undefined>;
  /** forTask lists every session that worked on a task, oldest first. */
  forTask(task: string): Promise<SessionRecord[]>;
  /** unreviewed lists an adapter's recent writers that reported a pull request done but have no review (#150). */
  unreviewed(adapter: string): Promise<SessionRecord[]>;
  /** unacted lists an adapter's reviewers with a verdict wboard has yet to act on, or whose deploy is pending (#158). */
  unacted(adapter: string): Promise<SessionRecord[]>;
  /** delegationSpend is what a delegation has settled, reserved, and left (#268), or undefined for an unknown one. */
  delegationSpend(id: string): Promise<DelegationSpend | undefined>;
  /** delegationStatus reads a delegation's status, or undefined for an unknown one (#269). Sync stops runs under a retracted one. */
  delegationStatus?(id: string): Promise<string | undefined>;
  /** lease renews or releases a lease a session holds, and says whether it held it. */
  lease(action: "renew" | "release", request: LeaseRequest): Promise<boolean>;
  recordSpend(spend: SessionSpend): Promise<void>;
}

/** internalFor returns the Worker's access to one org's PresenceObject, which only the Worker can reach. */
export function internalFor(org: string, presence: PresenceStub): Internal {
  const call = async (method: string, path: string, body?: unknown) => {
    const request = new Request(`${BASE}${path}`, { method, body: body === undefined ? null : JSON.stringify(body) });
    request.headers.set(ORG_HEADER, org);
    const response = await presence.fetch(request);
    if (response.status >= 500) throw new Error(`${method} ${path}: HTTP ${response.status}`);
    return response;
  };
  return {
    async start(request) {
      const response = await call("POST", START_GRANT_PATH, request);
      const body = (await response.json()) as StartResult & { error?: string };
      if (body.error) throw new Error(`not started: ${body.error}`);
      return body;
    },
    async reserve(record) {
      const response = await call("POST", `${SESSIONS_PATH}reserve`, record);
      if (response.status === 400) throw new Error("the session record was refused");
      return (await response.json()) as Reservation;
    },
    async update(id, change) {
      const response = await call("PATCH", `${SESSIONS_PATH}${encodeURIComponent(id)}`, change);
      return response.ok ? ((await response.json()) as SessionRecord) : undefined;
    },
    live: async () => (await (await call("GET", `${SESSIONS_PATH}?live`)).json()) as SessionRecord[],
    async get(id) {
      const response = await call("GET", `${SESSIONS_PATH}${encodeURIComponent(id)}`);
      return response.ok ? ((await response.json()) as SessionRecord) : undefined;
    },
    async forTask(task) {
      const response = await call("GET", `${SESSIONS_PATH}?task=${encodeURIComponent(task)}`);
      if (!response.ok) throw new Error(`GET ${SESSIONS_PATH}?task: HTTP ${response.status}`);
      return (await response.json()) as SessionRecord[];
    },
    unreviewed: async (adapter) =>
      (await (
        await call("GET", `${SESSIONS_PATH}?unreviewed=${encodeURIComponent(adapter)}`)
      ).json()) as SessionRecord[],
    unacted: async (adapter) =>
      (await (await call("GET", `${SESSIONS_PATH}?unacted=${encodeURIComponent(adapter)}`)).json()) as SessionRecord[],
    async delegationSpend(id) {
      const response = await call("GET", `${SESSIONS_PATH}?spend=${encodeURIComponent(id)}`);
      return response.ok ? ((await response.json()) as DelegationSpend) : undefined;
    },
    async delegationStatus(id) {
      const response = await call("GET", `${DELEGATIONS_PATH}${encodeURIComponent(id)}`);
      return response.ok ? ((await response.json()) as { status: string }).status : undefined;
    },
    async lease(action, request) {
      return ((await (await call("POST", `${LEASES_PATH}${action}`, request)).json()) as { held: boolean }).held;
    },
    async recordSpend(spend) {
      await call("PUT", `${SPEND_PATH}sessions`, spend);
    },
  };
}
