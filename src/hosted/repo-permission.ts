import type { Fetch } from "@/github/client.ts";
import { githubGet } from "@/presence/auth.ts";

/** REPO_ROLES are GitHub's built-in repository roles, lowest first. */
export const REPO_ROLES = ["read", "triage", "write", "maintain", "admin"] as const;

/** RepoRole is one of GitHub's built-in repository roles. */
export type RepoRole = (typeof REPO_ROLES)[number];

const roleOf = (value: unknown): RepoRole | undefined => REPO_ROLES.find((role) => role === value);

/**
 * repoPermission asks GitHub, with the person's own token, what role `login` has on `repo` (`owner/name`). The
 * built-in `role_name` counts; a custom role counts as the `permission` value of the same answer. Any error, or no
 * permission, answers false, so a failed check refuses rather than allows.
 */
export async function repoPermission(
  login: string,
  repo: string,
  token: string,
  fetcher: Fetch,
): Promise<RepoRole | false> {
  try {
    const [owner, name, ...rest] = repo.split("/");
    if (!owner || !name || rest.length > 0) return false;
    const path = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/collaborators/${encodeURIComponent(login)}/permission`;
    const response = await githubGet(token, path, fetcher);
    if (!response.ok) return false;
    const body = (await response.json()) as { permission?: unknown; role_name?: unknown };
    return roleOf(body.role_name) ?? roleOf(body.permission) ?? false;
  } catch {
    return false;
  }
}

/** roleAtLeast says whether a role is `minimum` or above. */
export const roleAtLeast = (role: RepoRole | false, minimum: RepoRole): boolean =>
  role !== false && REPO_ROLES.indexOf(role) >= REPO_ROLES.indexOf(minimum);
