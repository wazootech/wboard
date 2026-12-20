import type { VerdictRecord } from "@/core/verdict/record.ts";
import type { ValidationContext } from "@/core/verdict/validate.ts";
import { VERDICTS_PATH } from "@/worker/verdict-route.ts";

/** InternalCall sends one request to the org's PresenceObject. */
type InternalCall = (method: string, path: string, body?: unknown) => Promise<Response>;

/** verdictCalls is the verdict half of the Worker's internal access (#322). */
export function verdictCalls(call: InternalCall) {
  return {
    async verdicts(workItem: string): Promise<VerdictRecord[]> {
      const response = await call("GET", `${VERDICTS_PATH}?work=${encodeURIComponent(workItem)}`);
      if (!response.ok) throw new Error(`verdicts for ${workItem} failed: ${response.status}`);
      return (await response.json()) as VerdictRecord[];
    },
    async appendVerdict(record: VerdictRecord, context: ValidationContext): Promise<VerdictRecord> {
      const response = await call("POST", VERDICTS_PATH, { record, context });
      const body = (await response.json()) as VerdictRecord & { error?: string };
      if (body.error) throw new Error(`verdict refused: ${body.error}`);
      return body;
    },
  };
}
