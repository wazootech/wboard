import type { Identify } from "@/presence/auth.ts";
import { isOrgOwner } from "@/hosted/org-role.ts";
import type { EventLog } from "@/worker/event-log.ts";
import { type ExportDeps, handleExport, VERIFY_PATH } from "@/worker/export-route.ts";
import { handleVerify } from "@/worker/verify-route.ts";
import type { SpendSql } from "@/worker/spend.ts";
import { profileFor, profileHas } from "@/worker/profile.ts";
import type { VaultStorage } from "@/worker/vault.ts";

/** ExportHost is what an org's PresenceObject lends the export and verify routes. */
export interface ExportHost {
  org: () => string;
  log: () => EventLog;
  storage: { sql: SpendSql; kv: VaultStorage };
  SESSION_SECRET?: string;
  identify: Identify;
}

/** ownerCheck asks GitHub whether a token's user owns the org. */
const ownerCheck = (org: () => string) => (token: string) =>
  isOrgOwner(org(), token, (input, init) => fetch(input, init));

/** handleEventsApi sends a request to the verify route or the export route. Verifying writes nothing. */
export function handleEventsApi(request: Request, host: ExportHost): Promise<Response> {
  if (new URL(request.url).pathname !== VERIFY_PATH) return handleExport(request, exportDeps(host));
  const { org, storage, SESSION_SECRET: secret } = host;
  return handleVerify(request, { org, sql: storage.sql, secret, isOwner: ownerCheck(org) });
}

/** exportDeps wires the export route to an org's log, its verified members, and GitHub's owner check. */
function exportDeps({ org, log, storage: { kv }, identify }: ExportHost): ExportDeps {
  return {
    org,
    log,
    profileOf: async (token) => {
      const who = await identify(token);
      return who && profileFor(kv, who, Date.now, { refreshLogin: false }).id;
    },
    isOwner: ownerCheck(org),
    known: (id) => profileHas(kv, id),
    now: Date.now,
  };
}
