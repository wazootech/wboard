import type { WaiverRevocation } from "@/core/seal/revocation.ts";
import type { SettlementWaiver } from "@/core/seal/waiver.ts";
import { Refused } from "@/web/delegation-routes.ts";
import { SEALS_PATH } from "@/worker/seal-route.ts";
import type { WaiverRequest, WithdrawRequest } from "@/worker/waiver-sign.ts";
import { WAIVERS_PATH } from "@/worker/waiver-route.ts";

/** InternalCall sends one request to the org's PresenceObject. */
type InternalCall = (method: string, path: string, body?: unknown) => Promise<Response>;

/** WaiverAccess is the Worker's reads and signing of a run's waivers. */
export interface WaiverAccess {
  /** waiversFor lists a run's waivers that count: verified and not withdrawn, oldest first. */
  waiversFor?(runId: string): Promise<SettlementWaiver[]>;
  /** signWaiver asks the object to sign and record a waiver for a person it has checked. */
  signWaiver?(runId: string, request: WaiverRequest): Promise<SettlementWaiver>;
  /** signedWaivers lists a run's verified waivers, withdrawn ones included. */
  signedWaivers?(runId: string): Promise<SettlementWaiver[]>;
  /** withdrawWaiver asks the object to sign and record a withdrawal for a person it has checked. */
  withdrawWaiver?(runId: string, request: WithdrawRequest): Promise<WaiverRevocation>;
}

/** waiverCalls is the waiver half of the Worker's internal access. */
export function waiverCalls(call: InternalCall) {
  const list = async (runId: string, more = ""): Promise<SettlementWaiver[]> => {
    const response = await call("GET", `${WAIVERS_PATH}?run=${encodeURIComponent(runId)}${more}`);
    if (!response.ok) throw new Error(`waivers for ${runId} failed: ${response.status}`);
    return (await response.json()) as SettlementWaiver[];
  };
  const write = async <T>(runId: string, verb: string, request: object): Promise<T> => {
    const response = await call("POST", `${SEALS_PATH}${encodeURIComponent(runId)}/${verb}`, request);
    if (response.status === 409)
      throw new Refused(409, ((await response.json()) as { error?: string }).error ?? "refused");
    if (!response.ok) throw new Error(`${verb} failed: HTTP ${response.status}`);
    return (await response.json()) as T;
  };
  return {
    waiversFor: (runId: string) => list(runId),
    signedWaivers: (runId: string) => list(runId, "&withdrawn"),
    signWaiver: (runId: string, request: WaiverRequest) => write<SettlementWaiver>(runId, "waiver", request),
    withdrawWaiver: (runId: string, request: WithdrawRequest) =>
      write<WaiverRevocation>(runId, "withdraw-waiver", request),
  };
}
