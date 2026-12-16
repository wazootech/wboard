import type { Fetch } from "@/github/client.ts";

/** Verify turns a bearer token into a GitHub login, or undefined when the token is not accepted. */
export type Verify = (token: string) => Promise<string | undefined>;

const CACHE_MS = 5 * 60_000;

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

/** Member is what GitHub said about a token: the member's login and ID, or neither when it is not a member. */
type Member = Partial<Identity>;

function githubMember(org: string, fetcher: Fetch, now: () => number): (token: string) => Promise<Member> {
  const cache = new Map<string, { member: Member; until: number }>();
  const get = (token: string, path: string) => githubGet(token, path, fetcher);
  return async (token) => {
    const key = await digest(token);
    const hit = cache.get(key);
    if (hit && hit.until > now()) return hit.member;
    let member: Member = {};
    const user = await get(token, "/user");
    if (user.ok) {
      const { login: name, id } = (await user.json()) as { login?: unknown; id?: unknown };
      if (typeof name === "string") {
        const found = await get(token, `/orgs/${encodeURIComponent(org)}/members/${encodeURIComponent(name)}`);
        if (found.status === 204) member = { login: name, ...(typeof id === "number" && { userId: id }) };
      }
    }
    cache.set(key, { member, until: now() + CACHE_MS });
    return member;
  };
}

/**
 * githubIdentifier accepts a GitHub token whose user belongs to `org`, and returns its login and account ID. It asks
 * GitHub who the token is, then whether that login is a member of the org, and remembers the answer for five minutes
 * under a hash of the token, never the token.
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
    headers: { authorization: `bearer ${token}`, accept: "application/vnd.github+json", "user-agent": "wboard" },
  });
}
