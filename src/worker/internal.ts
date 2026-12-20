import type { DelegationSpend } from "@/core/delegation/types.ts";
import type { RunRecord } from "@/core/run.ts";
import type { SessionSpend } from "@/core/spend.ts";
import type { CheckpointSeal } from "@/core/seal/types.ts";
import { FACTORY_REFUSAL_PATH, type FactoryRefusalRecord } from "@/worker/factory-refusal.ts";
import type { VerdictRecord } from "@/core/verdict/record.ts";
import type { ValidationContext } from "@/core/verdict/validate.ts";
import { Refused } from "@/web/delegation-routes.ts";
import type { SettlementWaiver } from "@/core/seal/waiver.ts";
import { WAIVERS_PATH } from "@/worker/waiver-route.ts";
import { SEALS_PATH } from "@/worker/seal-route.ts";
import { verdictCalls } from "@/worker/internal-verdicts.ts";
import { DELEGATIONS_PATH } from "@/worker/delegations-route.ts";
import { LEASES_PATH, type LeaseRequest } from "@/worker/leases.ts";
import type { Reservation } from "@/worker/reserve.ts";
import { ORG_HEADER, type PresenceStub } from "@/worker/route.ts";
import type { RunUpdate } from "@/worker/run-update.ts";
import { START_GRANT_PATH, type StartGrantRequest, type StartResult } from "@/worker/start-grant.ts";
import { RUNS_PATH } from "@/worker/runs-route.ts";
import { SPEND_PATH } from "@/worker/spend.ts";

const BASE = "https://presence.internal";

/** Internal is the Worker's typed access to one org's run registry, leases, and spend. */
export interface Internal {
  reserve(record: RunRecord): Promise<Reservation>;
  /**
   * start grants a Start's delegation and reserves its run in one step (#266), so a refused run leaves no orphan grant.
   * With `preview` it only returns the terms to show.
   */
  start(request: StartGrantRequest): Promise<StartResult>;
  update(id: string, change: RunUpdate): Promise<RunRecord | undefined>;
  live(): Promise<RunRecord[]>;
  /** get reads one run by wboard's ID. */
  get(id: string): Promise<RunRecord | undefined>;
  /** forTask lists every run that worked on a task, oldest first. */
  forTask(task: string): Promise<RunRecord[]>;
  /** unreviewed lists an adapter's recent writers that reported a pull request done but have no review (#150). */
  unreviewed(adapter: string): Promise<RunRecord[]>;
  /** unacted lists an adapter's reviewers with a verdict wboard has yet to act on, or whose deploy is pending (#158). */
  unacted(adapter: string): Promise<RunRecord[]>;
  /** delegationSpend is what a delegation has settled, reserved, and left (#268), or undefined for an unknown one. */
  delegationSpend(id: string): Promise<DelegationSpend | undefined>;
  /** delegationStatus reads a delegation's status, or undefined for an unknown one (#269). Sync stops runs under a retracted one. */
  delegationStatus?(id: string): Promise<string | undefined>;
  /** lease renews or releases a lease a session holds, and says whether it held it. */
  lease(action: "renew" | "release", request: LeaseRequest): Promise<boolean>;
  recordSpend(spend: SessionSpend): Promise<void>;
  /** factoryRefused records a refused factory Start as a `decision_recorded` event. */
  factoryRefused?(record: FactoryRefusalRecord): Promise<void>;
  /** seal stores a checkpoint seal (#310); a repeat that learns nothing returns the latest. */
  seal?(seal: CheckpointSeal, options?: { force?: boolean }): Promise<CheckpointSeal>;
  /** org is the org this access reaches, which a seal names. */
  org?: string;
  /** sealsSince is when the org's seals table was created; a run that ended before it gets no seal. */
  sealsSince?(): Promise<number>;
  /** unsettled lists an adapter's ended write runs, from `from`, with no seal or a missing one. */
  unsettled?(adapter: string, from: number): Promise<RunRecord[]>;
  /** sealsFor lists a run's seals, oldest first. */
  sealsFor?(runId: string): Promise<CheckpointSeal[]>;
  /** waiversFor lists a run's waivers whose signature verifies, oldest first. */
  waiversFor?(runId: string): Promise<SettlementWaiver[]>;
  /** verdicts lists a work item's verdicts, oldest first (#322). */
  verdicts?(workItem: string): Promise<VerdictRecord[]>;
  /** appendVerdict stores a verdict; the context is what its delegation resolved. */
  appendVerdict?(record: VerdictRecord, context: ValidationContext): Promise<VerdictRecord>;
  /** recaptures lists the runs a person asked to recapture (#313). */
  recaptures?(): Promise<RunRecord[]>;
  /** requestRecapture records the person's request; it refuses unless the run's settlement failed. */
  requestRecapture?(runId: string, by: string): Promise<void>;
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
    org,
    async start(request) {
      const response = await call("POST", START_GRANT_PATH, request);
      const body = (await response.json()) as StartResult & { error?: string };
      if (body.error) throw new Error(`not started: ${body.error}`);
      return body;
    },
    async reserve(record) {
      const response = await call("POST", `${RUNS_PATH}reserve`, record);
      if (response.status === 400) throw new Error("the session record was refused");
      const body = (await response.json()) as Reservation & { run?: RunRecord };
      // Read `run`, then `session`, for one release. TODO(#329): remove after one release
      if (body.kind === "new" || body.kind === "existing") return { ...body, session: body.run ?? body.session };
      return body;
    },
    async update(id, change) {
      const response = await call("PATCH", `${RUNS_PATH}${encodeURIComponent(id)}`, change);
      return response.ok ? ((await response.json()) as RunRecord) : undefined;
    },
    live: async () => (await (await call("GET", `${RUNS_PATH}?live`)).json()) as RunRecord[],
    async get(id) {
      const response = await call("GET", `${RUNS_PATH}${encodeURIComponent(id)}`);
      return response.ok ? ((await response.json()) as RunRecord) : undefined;
    },
    async forTask(task) {
      const response = await call("GET", `${RUNS_PATH}?task=${encodeURIComponent(task)}`);
      if (!response.ok) throw new Error(`GET ${RUNS_PATH}?task: HTTP ${response.status}`);
      return (await response.json()) as RunRecord[];
    },
    unreviewed: async (adapter) =>
      (await (await call("GET", `${RUNS_PATH}?unreviewed=${encodeURIComponent(adapter)}`)).json()) as RunRecord[],
    unacted: async (adapter) =>
      (await (await call("GET", `${RUNS_PATH}?unacted=${encodeURIComponent(adapter)}`)).json()) as RunRecord[],
    async delegationSpend(id) {
      const response = await call("GET", `${RUNS_PATH}?spend=${encodeURIComponent(id)}`);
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
    async factoryRefused(record) {
      const response = await call("POST", FACTORY_REFUSAL_PATH, record);
      if (!response.ok) throw new Error(`the refusal was not recorded: HTTP ${response.status}`);
    },
    async seal(seal, options) {
      const response = await call("POST", options?.force ? `${SEALS_PATH}?force` : SEALS_PATH, seal);
      const body = (await response.json()) as CheckpointSeal & { error?: string };
      if (body.error) throw new Error(`seal refused: ${body.error}`);
      return body;
    },
    async sealsSince() {
      const response = await call("GET", `${SEALS_PATH}?since`);
      if (!response.ok) throw new Error(`seals since failed: ${response.status}`);
      return ((await response.json()) as { since: number }).since;
    },
    async unsettled(adapter, from) {
      const response = await call("GET", `${SEALS_PATH}?unsettled=${encodeURIComponent(adapter)}&from=${from}`);
      if (!response.ok) throw new Error(`unsettled seals failed: ${response.status}`);
      return (await response.json()) as RunRecord[];
    },
    async recaptures() {
      const response = await call("GET", `${SEALS_PATH}?recaptures`);
      if (!response.ok) throw new Error(`recaptures failed: ${response.status}`);
      return (await response.json()) as RunRecord[];
    },
    async requestRecapture(runId, by) {
      const response = await call("POST", `${SEALS_PATH}${encodeURIComponent(runId)}/recapture`, { by });
      if (response.status === 409)
        throw new Refused(409, ((await response.json()) as { error?: string }).error ?? "refused");
      if (!response.ok) throw new Error(`recapture failed: HTTP ${response.status}`);
    },
    async sealsFor(runId) {
      const response = await call("GET", `${SEALS_PATH}?run=${encodeURIComponent(runId)}`);
      if (!response.ok) throw new Error(`seals for ${runId} failed: ${response.status}`);
      return (await response.json()) as CheckpointSeal[];
    },
    async waiversFor(runId) {
      const response = await call("GET", `${WAIVERS_PATH}?run=${encodeURIComponent(runId)}`);
      if (!response.ok) throw new Error(`waivers for ${runId} failed: ${response.status}`);
      return (await response.json()) as SettlementWaiver[];
    },
    ...verdictCalls(call),
  };
}
