import { GitHubUnavailable, pauseAfter } from "@/presence/unavailable.ts";
import type { Fetch } from "@/core/fetch.ts";
import { githubGet } from "@/presence/auth.ts";

/** OAuthApp is the GitHub App's OAuth credentials and the key that seals cookies, from Worker secrets. */
export interface OAuthApp {
  clientId: string;
  clientSecret: string;
  key: CryptoKey;
  /** vaultKey seals stored credentials. It is derived from the same secret, but is never the cookie key. */
  vaultKey: CryptoKey;
  /** mcpKey seals the hosted connector's codes and tokens. It is derived from the same secret, for that use only. */
  mcpKey: CryptoKey;
  /** sessionKey seals cloud sessions' wboard tokens (#131). It is derived from the same secret, for that use only. */
  sessionKey: CryptoKey;
  /** listKey seals the handle of a backfill list a person was shown (#250), for that use only. */
  listKey: CryptoKey;
}

/** Grant is a GitHub App user token and, when tokens expire, how to renew it. Times are ms since the epoch. */
export interface Grant {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
  /** When the refresh token stops working, so the session cookie can end with it. */
  refreshExpiresAt?: number;
}

const TOKEN_URL = "https://github.com/login/oauth/access_token";

/** authorizeUrl is where a browser goes to sign in with GitHub. A GitHub App takes its permissions from its settings. */
export function authorizeUrl(app: OAuthApp, redirectUri: string, state: string): string {
  const query = new URLSearchParams({ client_id: app.clientId, redirect_uri: redirectUri, state });
  return `https://github.com/login/oauth/authorize?${query}`;
}

const seconds = (value: unknown, now: number) =>
  typeof value === "number" && value > 0 ? now + value * 1000 : undefined;

const unanswered = (response?: Response): never => {
  const message = "GitHub did not answer the sign-in. Try again in a minute.";
  throw new GitHubUnavailable(message, 503, pauseAfter(response));
};

/**
 * tokenCall asks GitHub for a user token. It returns undefined only when GitHub says no, and throws GitHubUnavailable
 * when it gives no answer, so a good refresh token is not taken for a bad one.
 */
async function tokenCall(app: OAuthApp, params: Record<string, string>, fetcher: Fetch, now: number) {
  const body = new URLSearchParams({ client_id: app.clientId, client_secret: app.clientSecret, ...params });
  const response = await fetcher(TOKEN_URL, {
    signal: AbortSignal.timeout(10_000),
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/x-www-form-urlencoded",
      "user-agent": "wboard",
    },
    body: body.toString(),
  }).catch(() => unanswered());
  if (response.status === 403 || response.status === 429 || response.status >= 500) unanswered(response);
  const data = ((await response.json().catch(() => unanswered())) ?? {}) as Record<string, unknown>;
  if (typeof data.access_token !== "string" || data.access_token === "") {
    // GitHub says no with an `error`; anything else is no answer.
    return typeof data.error === "string" ? undefined : unanswered();
  }
  const grant: Grant = {
    accessToken: data.access_token,
    refreshToken: typeof data.refresh_token === "string" ? data.refresh_token : undefined,
    expiresAt: seconds(data.expires_in, now),
    refreshExpiresAt: seconds(data.refresh_token_expires_in, now),
  };
  return grant;
}

/** exchangeCode trades the code GitHub sent to the callback for a user token, or returns undefined. */
export function exchangeCode(app: OAuthApp, code: string, redirectUri: string, fetcher: Fetch, now: number) {
  return tokenCall(app, { code, redirect_uri: redirectUri }, fetcher, now);
}

/** refreshGrant renews an expiring user token with its refresh token, or returns undefined when GitHub refuses. */
export function refreshGrant(app: OAuthApp, refreshToken: string, fetcher: Fetch, now: number) {
  return tokenCall(app, { grant_type: "refresh_token", refresh_token: refreshToken }, fetcher, now);
}

/**
 * githubUserId returns the token's numeric GitHub account ID, which, unlike a login, is never reused by someone else.
 * It costs one request at sign-in, beside the membership check, which caches logins for every API call.
 */
export async function githubUserId(token: string, fetcher: Fetch): Promise<number | undefined> {
  const response = await githubGet(token, "/user", fetcher).catch(() => undefined);
  if (!response?.ok) return undefined;
  const id = ((await response.json()) as { id?: unknown }).id;
  return typeof id === "number" ? id : undefined;
}
