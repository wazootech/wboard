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
  /** waitUntil keeps a renewal running after its request has ended, as a Worker's `ctx.waitUntil` does. */
  waitUntil?: (work: Promise<unknown>) => void;
  /** pause waits between looks for another request's renewal. */
  pause?: (ms: number) => Promise<unknown>;
}

/** SESSION_COOKIE names the sealed session cookie. */
export const SESSION_COOKIE = "wboard_session";

const REFRESH_EARLY_MS = 5 * 60_000;
const DEFAULT_AGE_S = 30 * 24 * 60 * 60;

/** POLL_MS is how often a request looks for the grant another request is fetching. */
const POLL_MS = 50;
/** WAIT_MS is how long it looks before giving up: just past the token call's own time limit. */
const WAIT_MS = 11_000;
/** SHORT_WAIT_MS is how long a request whose token still works looks, before it goes on with that token. */
const SHORT_WAIT_MS = 500;
const KEEP_MS = 60_000;

/** Renewal is one spend of a refresh token: in flight until `done` says how it ended. */
interface Renewal {
  at: number;
  until: number;
  done?: { grant?: Grant; error?: unknown };
}

// Refresh tokens are single-use, and a page load sends several requests at once, so they share one refresh. What is
// shared is how it ended, never its promise: on Workers a request can't wait on another request's promise.
const renewals = new Map<string, Renewal>();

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

/** renew spends the refresh token for this request and notes how it ended, for the others to read. */
async function renew(deps: SessionDeps, refreshToken: string, renewal: Renewal): Promise<Grant | undefined> {
  try {
    const grant = await refreshGrant(deps.app, refreshToken, deps.fetch, renewal.at);
    renewal.done = { grant };
    return grant;
  } catch (error) {
    renewal.done = { error };
    // A call GitHub did not answer spent nothing that we know of: after a short pause the next request tries again.
    renewal.until = deps.now() + (error instanceof GitHubUnavailable ? error.retryAfter * 1000 : 0);
    throw error;
  }
}

/**
 * sharedRefresh renews a GitHub grant once per refresh token, however many requests in this isolate ask at once. One
 * makes the call; the others look for its outcome on their own timers. It throws GitHubUnavailable when the outcome
 * does not come, as when the request making the call has ended.
 */
export async function sharedRefresh(
  deps: SessionDeps,
  refreshToken: string,
  waitMs = WAIT_MS,
): Promise<Grant | undefined> {
  const now = deps.now();
  for (const [key, entry] of renewals) if (now >= entry.until) renewals.delete(key);
  let renewal = renewals.get(refreshToken);
  if (!renewal) {
    renewals.set(refreshToken, (renewal = { at: now, until: now + KEEP_MS }));
    const renewed = renew(deps, refreshToken, renewal);
    // The token is spent once, so the call outlives its request: the next one finds how it ended.
    deps.waitUntil?.(renewed.catch(() => {}));
    return renewed;
  }
  // A call older than the limit is not coming back, so a later request does not wait for it again.
  const pause = deps.pause ?? ((ms: number) => new Promise((next) => setTimeout(next, ms)));
  while (!renewal.done && deps.now() - renewal.at < waitMs) await pause(POLL_MS);
  if (!renewal.done) throw new GitHubUnavailable("GitHub did not answer the sign-in. Try again in a minute.");
  if (renewal.done.error) throw renewal.done.error;
  return renewal.done.grant;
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
    ? await sharedRefresh(deps, session.refreshToken, session.expiresAt > deps.now() ? SHORT_WAIT_MS : WAIT_MS).catch(
        (error: unknown) => {
          if (session.expiresAt! > deps.now()) return undefined;
          throw error;
        },
      )
    : undefined;
  // Another isolate may have spent the single-use refresh token for a parallel request. Its response carries the
  // new cookie, so keep using this token while it still works rather than refusing the request.
  if (!grant) return session.expiresAt > deps.now() ? { session } : undefined;
  const fresh: Session = { ...grant, login: session.login, userId: session.userId, csrf: session.csrf };
  return { session: fresh, setCookie: await sessionCookie(request, deps, fresh) };
}
