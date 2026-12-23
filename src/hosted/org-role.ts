import type { Fetch } from "@/core/fetch.ts";
import { githubGet } from "@/presence/auth.ts";
import { failedCheck, GitHubUnavailable } from "@/presence/unavailable.ts";
import type { Internal } from "@/worker/internal.ts";

/**
 * isOrgOwner asks GitHub whether the token's user is an active owner (`admin`) of `org`. When GitHub gives no answer
 * it throws GitHubUnavailable, so nobody is allowed and nobody is told they are not an owner.
 */
export async function isOrgOwner(org: string, token: string, fetcher: Fetch): Promise<boolean> {
  const unanswered = () => {
    throw new GitHubUnavailable();
  };
  const path = `/user/memberships/orgs/${encodeURIComponent(org)}`;
  const response = await githubGet(token, path, fetcher).catch(unanswered);
  if (response.status === 401 || response.status === 404) return false;
  if (!response.ok) throw await failedCheck(org, response);
  const membership = (await response.json().catch(unanswered)) as { role?: unknown; state?: unknown };
  return membership.role === "admin" && membership.state === "active";
}

/**
 * askingOwner is `internal` with each superseding Start saying whether the person is an org owner (#335). It asks only
 * then, and always overwrites the flag, so it never comes from the caller.
 */
export function askingOwner(internal: Internal, isOwner: () => Promise<boolean>): Internal {
  return {
    ...internal,
    start: async (request) => internal.start({ ...request, owner: request.supersedes ? await isOwner() : false }),
  };
}
