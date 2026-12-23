import { GitHubUnavailable } from "@/presence/unavailable.ts";
import type { Fetch } from "@/core/fetch.ts";
import type { SpendCode } from "@/hosted/codes.ts";
import { clearCookie, readCookie, setCookie, withCookies } from "@/hosted/cookies.ts";
import { seal, unseal } from "@/hosted/crypto.ts";
import { type McpRequest, mcpReturn } from "@/hosted/mcp-tokens.ts";
import { notice, redirect } from "@/hosted/notice.ts";
import { authorizeUrl, exchangeCode, githubUserId, type OAuthApp } from "@/hosted/oauth.ts";
import { SESSION_COOKIE, sessionCookie } from "@/hosted/session.ts";
import type { Verify } from "@/presence/auth.ts";

/** AuthDeps is what the sign-in routes need. */
export interface AuthDeps {
  app: OAuthApp;
  orgs: Set<string>;
  /** verifier returns the org-membership check for an org. */
  verifier: (org: string) => Verify;
  fetch: Fetch;
  now: () => number;
  /** spendCode marks an MCP authorization code spent, so each one is redeemed at most once. */
  spendCode: SpendCode;
  /** waitUntil keeps a sign-in renewal running after its request has ended. */
  waitUntil?: (work: Promise<unknown>) => void;
}

/** OAuthState is what the short-lived sign-in cookie holds between /auth/login and /auth/callback. */
export interface OAuthState {
  state: string;
  org: string;
  next: string;
  /** mcp is set when the sign-in is for an MCP client, which gets an authorization code instead of a cookie. */
  mcp?: McpRequest;
}

/** STATE_COOKIE names the sealed cookie that carries OAuthState through GitHub. */
export const STATE_COOKIE = "wboard_oauth";

/** safeNext returns `next` when it is a path on this host, or the org's dashboard otherwise. */
export function safeNext(next: string | null, org: string): string {
  if (next && /^\/(?![/\\])/.test(next) && !/[\\\s]/.test(next)) return next;
  return `/${org}/`;
}

async function login(request: Request, url: URL, deps: AuthDeps): Promise<Response> {
  const org = (url.searchParams.get("org") ?? "").toLowerCase();
  if (!deps.orgs.has(org)) return notice(404, "Unknown org", "This wboard does not serve that org.");
  const state: OAuthState = { state: crypto.randomUUID(), org, next: safeNext(url.searchParams.get("next"), org) };
  const cookie = setCookie(request, STATE_COOKIE, await seal(deps.app.key, state), { maxAge: 600 });
  const target = authorizeUrl(deps.app, `${url.origin}/auth/callback`, state.state);
  return withCookies(redirect(target), [cookie]);
}

async function callback(request: Request, url: URL, deps: AuthDeps): Promise<Response> {
  const raw = readCookie(request, STATE_COOKIE);
  const saved = (raw ? await unseal(deps.app.key, raw) : undefined) as Partial<OAuthState> | undefined;
  const code = url.searchParams.get("code");
  const again = (org: string) => [{ href: `/auth/login?org=${encodeURIComponent(org)}`, label: "Try again" }];
  if (!saved?.state || !saved.org || !saved.next || saved.state !== url.searchParams.get("state") || !code) {
    return notice(
      400,
      "Sign-in expired",
      "The sign-in did not match this browser. Start it again.",
      again(saved?.org ?? ""),
    );
  }
  const redirectUri = `${url.origin}/auth/callback`;
  // No answer here is as good as no token: the code is for one try, so signing in starts again.
  const grant = await exchangeCode(deps.app, code, redirectUri, deps.fetch, deps.now()).catch(() => undefined);
  if (!grant) return notice(502, "Sign-in failed", "GitHub did not return a token.", again(saved.org));
  const clearState = clearCookie(request, STATE_COOKIE);
  let member: string | undefined;
  try {
    member = await deps.verifier(saved.org)(grant.accessToken);
  } catch (error) {
    if (!(error instanceof GitHubUnavailable)) throw error;
    const title = error.status === 403 ? "GitHub refused the check" : "GitHub did not answer";
    return withCookies(notice(error.status, title, error.message, again(saved.org)), [clearState]);
  }
  if (!member) {
    const message = `Only members of the ${saved.org} GitHub org can open this board.`;
    return withCookies(notice(403, "Not a member", message), [clearState]);
  }
  const userId = await githubUserId(grant.accessToken, deps.fetch);
  if (userId === undefined) {
    return withCookies(notice(502, "Sign-in failed", "GitHub did not say who you are.", again(saved.org)), [
      clearState,
    ]);
  }
  if (saved.mcp) {
    const mcp = { ...grant, login: member, userId, org: saved.org };
    const back = await mcpReturn(url.origin, saved.mcp, mcp, deps.app.mcpKey, deps.now());
    return withCookies(redirect(back), [clearState]);
  }
  const session = { ...grant, login: member, userId, csrf: crypto.randomUUID() };
  const cookie = await sessionCookie(request, deps, session);
  return withCookies(redirect(saved.next), [clearState, cookie]);
}

// A page, not a redirect: `/` leads back through GitHub, which signs an authorized person straight back in.
function signedOut(orgs: Set<string>): Response {
  const [org] = orgs;
  const css = org ? `/${org}/tokens.css` : "";
  return notice(200, "Signed out", "You are signed out of wboard.", [{ href: "/", label: "Sign in again" }], css);
}

/** handleAuth answers `/auth/login`, `/auth/callback`, and `/auth/logout`. */
export function handleAuth(request: Request, deps: AuthDeps): Promise<Response> | Response {
  const url = new URL(request.url);
  if (request.method !== "GET") return new Response("Method not allowed", { status: 405 });
  if (url.pathname === "/auth/login") return login(request, url, deps);
  if (url.pathname === "/auth/callback") return callback(request, url, deps);
  if (url.pathname === "/auth/logout") return withCookies(signedOut(deps.orgs), [clearCookie(request, SESSION_COOKIE)]);
  return notice(404, "Not found", "There is nothing here.");
}
