import type { SettlementWaiver } from "@/core/seal/waiver.ts";
import { Refused } from "@/web/delegation-routes.ts";
import { SEALS_PATH } from "@/worker/seal-route.ts";
import type { WaiverRequest } from "@/worker/waiver-sign.ts";
import { WAIVERS_PATH } from "@/worker/waiver-route.ts";

/** InternalCall sends one request to the org's PresenceObject. */
type InternalCall = (method: string, path: string, body?: unknown) => Promise<Response>;

/** WaiverAccess is the Worker's reads and signing of a run's waivers. */
export interface WaiverAccess {
  /** waiversFor lists a run's waivers whose signature verifies, oldest first. */
  waiversFor?(runId: string): Promise<SettlementWaiver[]>;
  /** signWaiver asks the object to sign and record a waiver for a person it has checked. */
  signWaiver?(runId: string, request: WaiverRequest): Promise<SettlementWaiver>;
}

/** waiverCalls is the waiver half of the Worker's internal access. */
export function waiverCalls(call: InternalCall) {
  return {
    async waiversFor(runId: string): Promise<SettlementWaiver[]> {
      const response = await call("GET", `${WAIVERS_PATH}?run=${encodeURIComponent(runId)}`);
      if (!response.ok) throw new Error(`waivers for ${runId} failed: ${response.status}`);
      return (await response.json()) as SettlementWaiver[];
    },
    async signWaiver(runId: string, request: WaiverRequest): Promise<SettlementWaiver> {
      const response = await call("POST", `${SEALS_PATH}${encodeURIComponent(runId)}/waiver`, request);
      if (response.status === 409)
        throw new Refused(409, ((await response.json()) as { error?: string }).error ?? "refused");
      if (!response.ok) throw new Error(`waiver failed: HTTP ${response.status}`);
      return (await response.json()) as SettlementWaiver;
    },
  };
}
