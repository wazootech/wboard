import type { Fetch } from "@/github/client.ts";

/** Verify turns a bearer token into a GitHub login, or undefined when the token is not accepted. */
export type Verify = (token: string) => Promise<string | undefined>;

const CACHE_MS = 5 * 60_000;

/** digest is the hex SHA-256 of a secret, for cache keys that must never hold the secret itself. */
export async function digest(token: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * githubVerifier accepts a GitHub token whose user belongs to `org`. It asks GitHub who the token is, then whether that
 * login is a member of the org, and remembers the answer for five minutes under a hash of the token, never the token.
 */
export function githubVerifier(org: string, fetcher: Fetch = fetch, now: () => number = Date.now): Verify {
  const cache = new Map<string, { login: string | undefined; until: number }>();
  const get = (token: string, path: string) => githubGet(token, path, fetcher);
  return async (token) => {
    const key = await digest(token);
    const hit = cache.get(key);
    if (hit && hit.until > now()) return hit.login;
    let login: string | undefined;
    const user = await get(token, "/user");
    if (user.ok) {
      const name = ((await user.json()) as { login?: unknown }).login;
      if (typeof name === "string") {
        const member = await get(token, `/orgs/${encodeURIComponent(org)}/members/${encodeURIComponent(name)}`);
        if (member.status === 204) login = name;
      }
    }
    cache.set(key, { login, until: now() + CACHE_MS });
    return login;
  };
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
