import type { Identify } from "@/presence/auth.ts";
import { isOrgOwner } from "@/hosted/org-role.ts";
import type { EventLog } from "@/worker/event-log.ts";
import type { ExportDeps } from "@/worker/export-route.ts";
import { profileFor, profileHas } from "@/worker/profile.ts";
import type { VaultStorage } from "@/worker/vault.ts";

/** ExportHost is what an org's PresenceObject lends the export route. */
export interface ExportHost {
  org: () => string;
  log: () => EventLog;
  kv: VaultStorage;
  identify: Identify;
}

/** exportDeps wires the export route to an org's log, its verified members, and GitHub's owner check. */
export function exportDeps({ org, log, kv, identify }: ExportHost): ExportDeps {
  return {
    org,
    log,
    profileOf: async (token) => {
      const who = await identify(token);
      return who && profileFor(kv, who, Date.now, { refreshLogin: false }).id;
    },
    isOwner: (token) => isOrgOwner(org(), token, (input, init) => fetch(input, init)),
    known: (id) => profileHas(kv, id),
    now: Date.now,
  };
}
