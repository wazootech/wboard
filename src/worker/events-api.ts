import { isOrgOwner } from "@/hosted/org-role.ts";
import type { SpendSql } from "@/worker/spend.ts";
import { handleVerify } from "@/worker/verify-route.ts";

/** VERIFY_PATH checks every stored hash, for an org owner (`verify-route.ts`). */
export const VERIFY_PATH = "/v1/events/verify";

/** EventsHost is what an org's PresenceObject lends the verify route. */
export interface EventsHost {
  org: () => string;
  storage: { sql: SpendSql };
  SESSION_SECRET?: string;
}

/** handleEventsApi answers the verify route, asking GitHub whether the token's user owns the org. It writes nothing. */
export function handleEventsApi(request: Request, host: EventsHost): Promise<Response> {
  const { org, storage, SESSION_SECRET: secret } = host;
  const isOwner = (token: string) => isOrgOwner(org(), token, (input, init) => fetch(input, init));
  return handleVerify(request, { org, sql: storage.sql, secret, isOwner });
}
