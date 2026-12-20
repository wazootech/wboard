import type { EventLog } from "@/worker/event-log.ts";
import { handleSealsAt, type SealStorage, SEALS_PATH } from "@/worker/seal-route.ts";
import { handleVerdictsAt, VERDICTS_PATH } from "@/worker/verdict-route.ts";

/** isEvidencePath is true for the internal routes of checkpoint seals and verdicts. */
export function isEvidencePath(path: string): boolean {
  return path.startsWith(SEALS_PATH) || path.startsWith(VERDICTS_PATH);
}

/** handleEvidenceAt answers a seal or verdict request, so the Durable Object keeps one branch for both. */
export function handleEvidenceAt(request: Request, storage: SealStorage, log: EventLog): Promise<Response> {
  const path = new URL(request.url).pathname;
  return path.startsWith(SEALS_PATH)
    ? handleSealsAt(request, storage, log)
    : handleVerdictsAt(request, storage.sql, log);
}
