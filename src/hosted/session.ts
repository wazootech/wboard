import type { Fetch } from "@/core/fetch.ts";
import { readCookie, setCookie } from "@/hosted/cookies.ts";
import { seal, unseal } from "@/hosted/crypto.ts";
import { type Grant, type OAuthApp, refreshGrant } from "@/hosted/oauth.ts";
import { GitHubUnavailable } from "@/presence/unavailable.ts";

/** Session is what the sealed session cookie holds. It never reaches page scripts or URLs. */
export interface Session extends Grant {
  login: string;
  /** The GitHub account ID, which keys stored credentials. Sessions from before it was kept have none. */
  userId?: number;
  /** A random value the page echoes on POSTs, so other sites cannot act for the signed-in person. */
  csrf: string;
}

/** Current is the request's session and, when it was just refreshed, the cookie that saves the new token. */
export interface Current {
  session: Session;
  setCookie?: string;
}

/** SessionDeps is what reading a session needs: GitHub, for refreshing, and a clock. */
export interface SessionDeps {
  app: OAuthApp;
  fetch: Fetch;
  now: () => number;
}

/** SESSION_COOKIE names the sealed session cookie. */
export const SESSION_COOKIE = "wboard_session";

const REFRESH_EARLY_MS = 5 * 60_000;
const DEFAULT_AGE_S = 30 * 24 * 60 * 60;

// Refresh tokens are single-use, and a page load sends several requests at once, so they share one refresh.
const refreshing = new Map<string, { until: number; grant: Promise<Grant | undefined> }>();

function isSession(value: unknown): value is Session {
  const record = value as Partial<Session> | null;
  return typeof record?.login === "string" && typeof record.accessToken === "string" && typeof record.csrf === "string";
}

/** sessionCookie seals a session into a cookie that lasts as long as its refresh token, or 30 days. */
export async function sessionCookie(request: Request, deps: SessionDeps, session: Session): Promise<string> {
  const left = session.refreshExpiresAt ? Math.floor((session.refreshExpiresAt - deps.now()) / 1000) : DEFAULT_AGE_S;
  const value = await seal(deps.app.key, session);
  return setCookie(request, SESSION_COOKIE, value, { maxAge: Math.max(left, 60) });
}

/** sharedRefresh renews a GitHub grant once per refresh token, however many requests in this isolate ask at once. */
export function sharedRefresh(deps: SessionDeps, refreshToken: string): Promise<Grant | undefined> {
  const now = deps.now();
  for (const [key, entry] of refreshing) if (now >= entry.until) refreshing.delete(key);
  const hit = refreshing.get(refreshToken);
  if (hit) return hit.grant;
  const entry = { until: now + 60_000, grant: refreshGrant(deps.app, refreshToken, deps.fetch, now) };
  refreshing.set(refreshToken, entry);
  // A call GitHub did not answer spent nothing that we know of: after a short pause the next request tries again.
  entry.grant.catch((error: unknown) => {
    entry.until = deps.now() + (error instanceof GitHubUnavailable ? error.retryAfter * 1000 : 0);
  });
  return entry.grant;
}

/**
 * currentSession reads the request's session, refreshing a token that expires within five minutes. It returns
 * undefined when there is no valid session or GitHub refused the refresh, so callers fail closed. When the token has
 * expired and GitHub gave no answer, it throws GitHubUnavailable.
 */
export async function currentSession(request: Request, deps: SessionDeps): Promise<Current | undefined> {
  const raw = readCookie(request, SESSION_COOKIE);
  const session = raw ? await unseal(deps.app.key, raw) : undefined;
  if (!isSession(session)) return undefined;
  if (session.expiresAt === undefined || session.expiresAt - deps.now() > REFRESH_EARLY_MS) return { session };
  const grant = session.refreshToken
    ? await sharedRefresh(deps, session.refreshToken).catch((error: unknown) => {
        if (session.expiresAt! > deps.now()) return undefined;
        throw error;
      })
    : undefined;
  // Another isolate may have spent the single-use refresh token for a parallel request. Its response carries the
  // new cookie, so keep using this token while it still works rather than refusing the request.
  if (!grant) return session.expiresAt > deps.now() ? { session } : undefined;
  const fresh: Session = { ...grant, login: session.login, userId: session.userId, csrf: session.csrf };
  return { session: fresh, setCookie: await sessionCookie(request, deps, fresh) };
}
