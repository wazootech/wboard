import type { Fetch } from "@/core/fetch.ts";
import { rememberFailures } from "@/presence/failures.ts";
import { failedCheck, GitHubUnavailable } from "@/presence/unavailable.ts";
import { keyedCache } from "@/web/cache.ts";

/** Verify turns a bearer token into a GitHub login, or undefined when the token is not accepted. */
export type Verify = (token: string) => Promise<string | undefined>;

const CACHE_MS = 5 * 60_000;
const TIMEOUT_MS = 10_000;

/** digest is the hex SHA-256 of a secret, for cache keys that must never hold the secret itself. */
export async function digest(token: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Identity is a verified org member: their login, and their numeric GitHub account ID, which a rename never changes. */
export interface Identity {
  login: string;
  userId: number;
}

/** Identify turns a bearer token into the org member it belongs to, or undefined when the token is not accepted. */
export type Identify = (token: string) => Promise<Identity | undefined>;

/** StillMember says whether an account is in an org now, for callers that hold no GitHub token of that account. */
export type StillMember = (org: string, who: Identity) => Promise<boolean>;

/** Member is what GitHub said about a token: the member's login and ID, or neither when it is not a member. */
type Member = Partial<Identity>;

function githubMember(org: string, fetcher: Fetch, now: () => number): (token: string) => Promise<Member> {
  // Only real answers are kept: a failed check throws, so it is asked again.
  const cache = keyedCache<Member>(CACHE_MS, now);
  const ask = async (token: string, path: string) => {
    try {
      return await githubGet(token, path, fetcher);
    } catch {
      throw new GitHubUnavailable();
    }
  };
  const check = async (token: string): Promise<Member> => {
    const user = await ask(token, "/user");
    // 401 is GitHub saying the token is no good.
    if (user.status === 401) return {};
    if (!user.ok) throw await failedCheck(org, user);
    const body = (await user.json().catch(() => null)) as { login?: unknown; id?: unknown } | null;
    const { login: name, id } = body ?? {};
    if (typeof name !== "string") throw new GitHubUnavailable();
    const found = await ask(token, `/orgs/${encodeURIComponent(org)}/members/${encodeURIComponent(name)}`);
    if (found.status === 204) return { login: name, ...(typeof id === "number" && { userId: id }) };
    // 404: not a member. 302: the token's own user is not one. 401: the token is no good.
    if ([302, 401, 404].includes(found.status)) return {};
    throw await failedCheck(org, found);
  };
  const failed = rememberFailures(now);
  return async (token) => {
    const key = await digest(token);
    return cache(key, () => failed(key, () => check(token)));
  };
}

/**
 * githubIdentifier accepts a GitHub token whose user belongs to `org`, and returns its login and account ID. It asks
 * GitHub who the token is, then whether that login is a member of the org, and remembers the answer for five minutes
 * under a hash of the token, never the token. When GitHub gives no answer it throws GitHubUnavailable, and throws it
 * again without asking for a short pause: it never remembers a failure as an answer.
 */
export function githubIdentifier(org: string, fetcher: Fetch = fetch, now: () => number = Date.now): Identify {
  const member = githubMember(org, fetcher, now);
  return async (token) => {
    const { login, userId } = await member(token);
    return login !== undefined && userId !== undefined ? { login, userId } : undefined;
  };
}

/** githubVerifier is githubIdentifier for callers that need only the login. */
export function githubVerifier(org: string, fetcher: Fetch = fetch, now: () => number = Date.now): Verify {
  const member = githubMember(org, fetcher, now);
  return async (token) => (await member(token)).login;
}

/** bearer reads the token from an Authorization header. Tokens in URLs are refused, since URLs end up in logs. */
export function bearer(request: Request): string | undefined {
  const header = request.headers.get("authorization") ?? "";
  const match = /^bearer\s+(\S+)$/i.exec(header);
  return match?.[1];
}

/** githubGet reads a GitHub REST path as the token's owner. */
export function githubGet(token: string, path: string, fetcher: Fetch): Promise<Response> {
  return fetcher(`https://api.github.com${path}`, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { authorization: `bearer ${token}`, accept: "application/vnd.github+json", "user-agent": "wboard" },
  });
}
