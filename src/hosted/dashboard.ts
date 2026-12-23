import { cloudFor, settingsFor } from "@/hosted/dashboard-parts.ts";
import { busy } from "@/hosted/busy.ts";
import type { BackendAdapter } from "@/backend/contract.ts";
import { factoryFlagOn } from "@/hosted/factory-stamp.ts";
import type { Fetch } from "@/core/fetch.ts";
import { handleBackfill } from "@/hosted/backfill.ts";
import { hostedBoard, repositoryReader } from "@/hosted/board.ts";
import { isOrgOwner } from "@/hosted/org-role.ts";
import { clearCookie, withCookies } from "@/hosted/cookies.ts";
import { notice, redirect } from "@/hosted/notice.ts";
import type { OAuthApp } from "@/hosted/oauth.ts";
import { type Current, currentSession, SESSION_COOKIE } from "@/hosted/session.ts";
import { handleSettings } from "@/hosted/settings.ts";
import type { Verify } from "@/presence/auth.ts";
import { GitHubUnavailable } from "@/presence/unavailable.ts";
import { handle } from "@/web/server.ts";
import type { PresenceStub } from "@/worker/route.ts";

/** DashboardDeps is what the hosted dashboard needs. `app` is a string saying what is missing when not configured. */
export interface DashboardDeps {
  app: OAuthApp | string;
  verifier: (org: string) => Verify;
  presence: (org: string) => PresenceStub;
  /** boards is one person's BoardObject for an org. */
  boards: (org: string, login: string) => PresenceStub;
  fetch: Fetch;
  now: () => number;
  /** waitUntil keeps a sign-in renewal running after its request has ended. */
  waitUntil?: (work: Promise<unknown>) => void;
  /** anthropicKey is the org's Anthropic key, for people who have not connected their own. */
  anthropicKey?: string;
  /** anthropic replaces the fetch the Anthropic SDK uses, for tests. */
  anthropic?: Fetch;
  /** cloudAdapter starts cloud sessions, paid for by anthropicKey. Without both, Start offers only local hosts. */
  cloudAdapter?: BackendAdapter;
  /** factory is `WBOARD_FACTORY`: `on` reads the repository factory at Start (#33). Anything else is off. */
  factory?: string;
}

// A 401 leaves the cookie alone: a parallel request may just have set a refreshed one, and clearing it here could
// arrive later and sign the person out. Sign-in overwrites the cookie anyway. A 403 clears it.
const refuse = (request: Request, path: string, status: 401 | 403, message: string, org: string): Response => {
  if (status === 401) {
    if (path.startsWith("/api/")) return Response.json({ error: message }, { status });
    const next = encodeURIComponent(`/${org}${path}`);
    return redirect(`/auth/login?org=${encodeURIComponent(org)}&next=${next}`);
  }
  const clear = clearCookie(request, SESSION_COOKIE);
  if (path.startsWith("/api/")) return withCookies(Response.json({ error: message }, { status }), [clear]);
  const links = [{ href: "/auth/logout", label: "Sign out" }];
  return withCookies(notice(403, "Not a member", message, links, `/${org}/tokens.css`), [clear]);
};

/**
 * dashboard serves the web view at `/<org>/` to signed-in members of the org. `path` is the request's path below
 * `/<org>`. It fails closed: no session, a failed refresh, or a login no longer in the org is refused.
 */
export async function dashboard(org: string, request: Request, path: string, deps: DashboardDeps): Promise<Response> {
  const url = new URL(request.url);
  // bun-types no longer accepts a Request as the init, so copy the parts a re-routed request keeps.
  const inner = new Request(`${url.origin}${path}${url.search}`, {
    method: request.method,
    headers: request.headers,
    body: request.body,
    redirect: request.redirect,
  });
  if (path === "/tokens.css" || path === "/favicon.svg") return handle(inner, { board: async () => [] });
  if (typeof deps.app === "string") {
    return notice(503, "Not set up", `The hosted dashboard is not configured: ${deps.app}`, [], `/${org}/tokens.css`);
  }
  let current: Current | undefined;
  try {
    const { app, fetch, now, waitUntil } = deps;
    current = await currentSession(request, { app, fetch, now, waitUntil });
  } catch (error) {
    if (!(error instanceof GitHubUnavailable)) throw error;
    return busy(path, org, error);
  }
  if (!current) return refuse(request, path, 401, "sign in with GitHub first", org);
  let login: string | undefined;
  try {
    login = await deps.verifier(org)(current.session.accessToken);
  } catch (error) {
    // The cookie stays, and a refreshed one is still saved: a refresh token works once.
    if (!(error instanceof GitHubUnavailable)) throw error;
    return withCookies(busy(path, org, error), [current.setCookie]);
  }
  if (!login || login.toLowerCase() !== current.session.login.toLowerCase()) {
    return refuse(request, path, 403, `Only members of the ${org} GitHub org can open this board.`, org);
  }
  try {
    return await signedIn(org, login, current, inner, path, { ...deps, app: deps.app });
  } catch (error) {
    // An owner check with no answer.
    if (!(error instanceof GitHubUnavailable)) throw error;
    return withCookies(busy(path, org, error), [current.setCookie]);
  }
}

/** signedIn answers a member's request to their org's board. */
async function signedIn(
  org: string,
  login: string,
  current: Current,
  inner: Request,
  path: string,
  deps: DashboardDeps & { app: OAuthApp },
): Promise<Response> {
  const url = new URL(inner.url);
  const settings = settingsFor(org, current.session, deps, deps.app.vaultKey);
  const answer = await handleSettings(inner, path, settings);
  if (answer) return withCookies(answer, [current.setCookie]);
  const { userId, csrf } = current.session;
  const report = await handleBackfill(inner, path, {
    org,
    login,
    userId,
    csrf,
    listKey: deps.app.listKey,
    presence: deps.presence(org),
    read: repositoryReader(current.session.accessToken, deps.fetch),
    isOwner: () => isOrgOwner(org, current.session.accessToken, deps.fetch),
    now: deps.now,
  });
  if (report) return withCookies(report, [current.setCookie]);
  const board = deps.boards(org, current.session.login.toLowerCase());
  const session = current.session;
  const web = hostedBoard({
    org,
    session,
    presence: deps.presence(org),
    board,
    fetch: deps.fetch,
    cloud: cloudFor(deps, org, url.origin, deps.app.sessionKey),
    bindings: settings.bindings,
    factory: factoryFlagOn(deps.factory),
  });
  return withCookies(await handle(inner, web), [current.setCookie]);
}
