import type { Fetch } from "@/github/client.ts";
import { boardConfig, hostedBoard } from "@/hosted/board.ts";
import { clearCookie, withCookies } from "@/hosted/cookies.ts";
import { notice, redirect } from "@/hosted/notice.ts";
import type { OAuthApp } from "@/hosted/oauth.ts";
import { currentSession, type Session, SESSION_COOKIE } from "@/hosted/session.ts";
import { handleSettings } from "@/hosted/settings.ts";
import { personVault } from "@/hosted/vault.ts";
import type { Verify } from "@/presence/auth.ts";
import { handle } from "@/web/server.ts";
import type { PresenceStub } from "@/worker/route.ts";

/** DashboardDeps is what the hosted dashboard needs. `app` is a string saying what is missing when not configured. */
export interface DashboardDeps {
  app: OAuthApp | string;
  verifier: (org: string) => Verify;
  presence: (org: string) => PresenceStub;
  fetch: Fetch;
  now: () => number;
  /** anthropicKey is the org's Anthropic key, for people who have not connected their own. */
  anthropicKey?: string;
  /** anthropic replaces the fetch the Anthropic SDK uses, for tests. */
  anthropic?: Fetch;
}

/** settings answers the key and model routes for one signed-in member, or returns undefined for other paths. */
function settings(org: string, request: Request, path: string, session: Session, deps: DashboardDeps, app: OAuthApp) {
  const presence = deps.presence(org);
  const login = session.login;
  const vault = app.vaultKey && personVault({ org, login, presence, key: app.vaultKey });
  const config = () => boardConfig(org, session.accessToken, deps.fetch);
  const { anthropicKey: orgKey, anthropic } = deps;
  return handleSettings(request, path, { login, vault, orgKey, config, anthropic, csrf: session.csrf });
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
  const inner = new Request(`${url.origin}${path}${url.search}`, request);
  if (path === "/tokens.css") return handle(inner, { board: async () => [] });
  if (typeof deps.app === "string") {
    return notice(503, "Not set up", `The hosted dashboard is not configured: ${deps.app}`, [], `/${org}/tokens.css`);
  }
  const current = await currentSession(request, { app: deps.app, fetch: deps.fetch, now: deps.now });
  if (!current) return refuse(request, path, 401, "sign in with GitHub first", org);
  const login = await deps.verifier(org)(current.session.accessToken);
  if (!login || login.toLowerCase() !== current.session.login.toLowerCase()) {
    return refuse(request, path, 403, `Only members of the ${org} GitHub org can open this board.`, org);
  }
  const answer = await settings(org, inner, path, current.session, deps, deps.app);
  if (answer) return withCookies(answer, [current.setCookie]);
  const web = hostedBoard({ org, session: current.session, presence: deps.presence(org), fetch: deps.fetch });
  return withCookies(await handle(inner, web), [current.setCookie]);
}
