import type { SettlementWaiver } from "@/core/seal/waiver.ts";
import { WAIVERS_PATH } from "@/worker/waiver-route.ts";

/** InternalCall sends one request to the org's PresenceObject. */
type InternalCall = (method: string, path: string, body?: unknown) => Promise<Response>;

/** WaiverAccess is the Worker's read of a run's verified waivers. */
export interface WaiverAccess {
  /** waiversFor lists a run's waivers whose signature verifies, oldest first. */
  waiversFor?(runId: string): Promise<SettlementWaiver[]>;
}

/** waiverCalls is the waiver half of the Worker's internal access. */
export function waiverCalls(call: InternalCall) {
  return {
    async waiversFor(runId: string): Promise<SettlementWaiver[]> {
      const response = await call("GET", `${WAIVERS_PATH}?run=${encodeURIComponent(runId)}`);
      if (!response.ok) throw new Error(`waivers for ${runId} failed: ${response.status}`);
      return (await response.json()) as SettlementWaiver[];
    },
  };
}
