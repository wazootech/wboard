import type { Fetch } from "@/github/client.ts";
import { githubGet } from "@/presence/auth.ts";

/** REPO_ROLES are GitHub's built-in repository roles, lowest first. */
export const REPO_ROLES = ["read", "triage", "write", "maintain", "admin"] as const;

/** RepoRole is one of GitHub's built-in repository roles. */
export type RepoRole = (typeof REPO_ROLES)[number];

const roleOf = (value: unknown): RepoRole | undefined => REPO_ROLES.find((role) => role === value);

/** CEILING is the highest role each of GitHub's `permission` values allows: maintain reads as write. */
const CEILING: Record<string, RepoRole> = { admin: "admin", write: "maintain", read: "triage" };

const rank = (role: RepoRole) => REPO_ROLES.indexOf(role);

/**
 * repoPermission asks GitHub, with the person's own token, what role `login` has on `repo` (`owner/name`). The
 * built-in `role_name` counts, but never above what the answer's `permission` allows; a custom role counts as that
 * `permission`. Any error, no permission, or an answer about another account than `userId` answers false.
 */
export async function repoPermission(
  login: string,
  repo: string,
  token: string,
  fetcher: Fetch,
  userId: number | undefined,
): Promise<RepoRole | false> {
  try {
    const [owner, name, ...rest] = repo.split("/");
    if (!owner || !name || rest.length > 0) return false;
    const path = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/collaborators/${encodeURIComponent(login)}/permission`;
    const response = await githubGet(token, path, fetcher);
    if (!response.ok) return false;
    const body = (await response.json()) as { permission?: unknown; role_name?: unknown; user?: { id?: unknown } };
    // A login can be renamed and taken by another account, so the answer must name this one.
    if (userId === undefined || body.user?.id !== userId) return false;
    const base = roleOf(body.permission);
    const ceiling = base && CEILING[base];
    if (!base || !ceiling) return false;
    const named = roleOf(body.role_name) ?? base;
    return rank(named) > rank(ceiling) ? base : named;
  } catch {
    return false;
  }
}

/** roleAtLeast says whether a role is `minimum` or above. */
export const roleAtLeast = (role: RepoRole | false, minimum: RepoRole): boolean =>
  role !== false && rank(role) >= rank(minimum);
