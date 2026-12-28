import { type AppEnv, appFrom } from "@/github/app-access.ts";
import type { GitHubApp, Permissions } from "@/github/app-token.ts";
import type { Fetch } from "@/core/fetch.ts";
import { githubGet, type Identity, type StillMember } from "@/presence/auth.ts";
import { rememberFailures } from "@/presence/failures.ts";
import { failedCheck, GitHubUnavailable } from "@/presence/unavailable.ts";
import { keyedCache } from "@/web/cache.ts";

const CACHE_MS = 5 * 60_000;

/** MEMBER_PERMISSIONS read who is in the org. */
export const MEMBER_PERMISSIONS: Permissions = { members: "read" };

/**
 * appMemberCheck asks GitHub, as the wboard App, whether an account is an active member of an org (#96). It is for a
 * run's token, which carries no GitHub token of its pilot to check with. The answer must name the same account ID,
 * since a login can be renamed and taken by someone else. It is kept for five minutes, as githubVerifier's is, and
 * when GitHub gives no answer this throws GitHubUnavailable.
 */
export function appMemberCheck(app: GitHubApp, fetcher: Fetch, now: () => number = Date.now): StillMember {
  const cache = keyedCache<boolean>(CACHE_MS, now);
  const failed = rememberFailures(now);
  const check = async (org: string, who: Identity): Promise<boolean> => {
    const unanswered = () => {
      throw new GitHubUnavailable();
    };
    const { token } = await app.token({ org, repo: ".github", permissions: MEMBER_PERMISSIONS }).catch(unanswered);
    const path = `/orgs/${encodeURIComponent(org)}/memberships/${encodeURIComponent(who.login)}`;
    const response = await githubGet(token, path, fetcher).catch(unanswered);
    if (response.status === 404) return false;
    if (!response.ok) throw await failedCheck(org, response);
    const body = (await response.json().catch(unanswered)) as { state?: unknown; user?: { id?: unknown } | null };
    return body.state === "active" && body.user?.id === who.userId;
  };
  return (org, who) => {
    const key = `${org.toLowerCase()}|${who.userId}|${who.login.toLowerCase()}`;
    return cache(key, () => failed(key, () => check(org, who)));
  };
}

const checks = new Map<string, StillMember>();

/** memberCheckFor is the Worker's appMemberCheck, kept with its answers for the isolate, or undefined without an App. */
export function memberCheckFor(env: AppEnv, fetcher: Fetch): StillMember | undefined {
  const app = appFrom(env, fetcher);
  if (!app) return undefined;
  const id = env.GITHUB_APP_ID ?? "";
  const check = checks.get(id) ?? appMemberCheck(app, fetcher);
  checks.set(id, check);
  return check;
}
