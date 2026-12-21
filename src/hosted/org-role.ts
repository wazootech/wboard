import type { Fetch } from "@/github/client.ts";
import { githubGet } from "@/presence/auth.ts";
import type { Internal } from "@/worker/internal.ts";

/**
 * isOrgOwner asks GitHub whether the token's user is an active owner (`admin`) of `org`. Any error answers false, so
 * a failed check refuses rather than allows.
 */
export async function isOrgOwner(org: string, token: string, fetcher: Fetch): Promise<boolean> {
  try {
    const response = await githubGet(token, `/user/memberships/orgs/${encodeURIComponent(org)}`, fetcher);
    if (!response.ok) return false;
    const membership = (await response.json()) as { role?: unknown; state?: unknown };
    return membership.role === "admin" && membership.state === "active";
  } catch {
    return false;
  }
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
