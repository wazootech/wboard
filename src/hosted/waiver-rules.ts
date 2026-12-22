import { ConfigError } from "@/config/parse.ts";
import type { Config } from "@/config/types.ts";
import type { Fetch } from "@/github/client.ts";
import { fetchBoardConfig } from "@/hosted/board-config.ts";
import { isOrgOwner } from "@/hosted/org-role.ts";
import { repoPermission, roleAtLeast } from "@/hosted/repo-permission.ts";
import { Refused } from "@/web/delegation-routes.ts";

/** SignerContext is who asks to waive, and on which board. */
export interface SignerContext {
  org: string;
  session: { login: string; userId?: number; accessToken: string };
  fetch: Fetch;
}

/**
 * settingsNow reads the waiver settings from `<org>/.github`'s default branch, never cached and never from the pull
 * request being judged. An unreadable file or an invalid value refuses every waiver.
 */
async function settingsNow(who: SignerContext) {
  let config: Config;
  try {
    config = await fetchBoardConfig(who.org, who.session.accessToken, who.fetch);
  } catch (error) {
    if (error instanceof ConfigError) throw new Refused(403, `no waivers: ${error.message}`);
    throw error;
  }
  const waivers = config.waivers ?? { invalid: "waivers" };
  if ("invalid" in waivers) throw new Refused(403, `no waivers: ${waivers.invalid} in wboard.yml is not valid`);
  return waivers;
}

/**
 * boardMayWaive refuses unless the org's settings let this person waive evidence for every one of the repositories.
 * `owner` means an org owner who is also an admin of the repository.
 */
export async function boardMayWaive(who: SignerContext, repositories: string[], ownRun: boolean): Promise<void> {
  const { minimumRole, ownRuns } = await settingsNow(who);
  if (ownRun && !ownRuns) throw new Refused(403, "waivers.ownRuns is false: someone else must waive a run you started");
  const { login, userId, accessToken } = who.session;
  for (const repository of repositories) {
    const role = await repoPermission(login, repository, accessToken, who.fetch, userId);
    if (!roleAtLeast(role, minimumRole === "owner" ? "admin" : minimumRole))
      throw new Refused(403, `waiving needs ${minimumRole} on ${repository}`);
  }
  if (minimumRole === "owner" && !(await isOrgOwner(who.org, accessToken, who.fetch)))
    throw new Refused(403, `waiving needs an owner of ${who.org}`);
}
