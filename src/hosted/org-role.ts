import type { Fetch } from "@/github/client.ts";
import { githubGet } from "@/presence/auth.ts";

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
