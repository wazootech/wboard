import { type AuthDeps, type OAuthState, STATE_COOKIE } from "@/hosted/auth-routes.ts";
import { readCookie, setCookie, withCookies } from "@/hosted/cookies.ts";
import { seal, unseal } from "@/hosted/crypto.ts";
import { readClient, redirectMatches, registerClient } from "@/hosted/mcp-clients.ts";
import { exchangeToken } from "@/hosted/mcp-token-endpoint.ts";
import { notice } from "@/hosted/notice.ts";
import { authorizeUrl } from "@/hosted/oauth.ts";
import { escapeHtml } from "@/web/html.ts";

const CHALLENGE = /^[A-Za-z0-9_-]{43,128}$/;

/** orgOf reads which org's connector an authorization is for, from its RFC 8707 resource parameter. */
export function orgOf(resource: string | null, origin: string, orgs: Set<string>): string | undefined {
  if (!resource) return orgs.size === 1 ? [...orgs][0] : undefined;
  const url = URL.parse(resource);
  const org = url?.origin === origin ? /^\/([A-Za-z0-9-]+)\/mcp\/?$/.exec(url.pathname)?.[1]?.toLowerCase() : undefined;
  return org && orgs.has(org) ? org : undefined;
}

function backWithError(redirect: string, origin: string, state: string | null, error: string): Response {
  const url = new URL(redirect);
  url.searchParams.set("error", error);
  if (state !== null) url.searchParams.set("state", state);
  url.searchParams.set("iss", origin);
  return new Response(null, { status: 302, headers: { location: url.toString(), "cache-control": "no-store" } });
}

// A consent page, so a link someone else crafted cannot send a code to their app without the person agreeing. The
// form posts back here: a cross-site post carries no SameSite=Lax cookie, and the state must match the cookie's.
function consent(name: string, redirect: string, org: string, state: string): Response {
  const where = new URL(redirect).host;
  const html = `<!doctype html><html lang="en" data-wz-density="compact"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" /><title>wboard · Connect an app</title>
<link rel="stylesheet" href="/${escapeHtml(org)}/tokens.css" /><style>body{margin:0;padding:var(--wz-space-6) var(--wz-space-3);
background:var(--wz-bg);color:var(--wz-text);font:var(--wz-text-body)/var(--wz-leading-body) var(--wz-font-body)}</style>
</head><body><h1>Connect ${escapeHtml(name)} to wboard</h1>
<p>${escapeHtml(name)} at ${escapeHtml(where)} asks to use the ${escapeHtml(org)} board as you: to suggest, claim, update
and release tasks in your name. Continue only if you just started this from that app.</p>
<form method="post" action="/auth/mcp/allow"><input type="hidden" name="state" value="${escapeHtml(state)}" />
<button type="submit">Continue with GitHub</button></form></body></html>`;
  const headers = {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "content-security-policy": "frame-ancestors 'none'",
    "x-frame-options": "DENY",
  };
  return new Response(html, { headers });
}

async function authorize(request: Request, url: URL, deps: AuthDeps): Promise<Response> {
  const query = url.searchParams;
  const clientId = query.get("client_id") ?? "";
  const redirect = query.get("redirect_uri") ?? "";
  const client = await readClient(deps.app.mcpKey, clientId);
  if (!client || !redirectMatches(client.redirects, redirect)) {
    return notice(400, "Unknown app", "This sign-in link names an app or return address wboard does not know.");
  }
  const org = orgOf(query.get("resource"), url.origin, deps.orgs);
  const challenge = query.get("code_challenge") ?? "";
  const valid = query.get("response_type") === "code" && query.get("code_challenge_method") === "S256";
  if (!org || !valid || !CHALLENGE.test(challenge)) {
    return backWithError(redirect, url.origin, query.get("state"), "invalid_request");
  }
  const mcp = { client: clientId, redirect, challenge, state: query.get("state") ?? undefined };
  const state: OAuthState = { state: crypto.randomUUID(), org, next: `/${org}/`, mcp };
  const cookie = setCookie(request, STATE_COOKIE, await seal(deps.app.key, state), { maxAge: 600, path: "/auth" });
  return withCookies(consent(client.name, redirect, org, state.state), [cookie]);
}

async function allow(request: Request, url: URL, deps: AuthDeps): Promise<Response> {
  const raw = readCookie(request, STATE_COOKIE);
  const saved = (raw ? await unseal(deps.app.key, raw) : undefined) as Partial<OAuthState> | undefined;
  const form = new URLSearchParams(await request.text());
  if (!saved?.mcp || !saved.state || form.get("state") !== saved.state) {
    return notice(400, "Sign-in expired", "Start connecting again from your app.");
  }
  const target = authorizeUrl(deps.app, `${url.origin}/auth/callback`, saved.state);
  return new Response(null, { status: 303, headers: { location: target, "cache-control": "no-store" } });
}

/**
 * handleMcpAuth is the authorization server MCP clients sign in through: `/auth/mcp/register` (dynamic client
 * registration), `/auth/mcp/authorize` (consent, then GitHub), `/auth/mcp/allow`, and `/auth/mcp/token`. The GitHub
 * sign-in itself returns through `/auth/callback`, the App's one callback URL.
 */
export function handleMcpAuth(request: Request, deps: AuthDeps): Promise<Response> | Response {
  const url = new URL(request.url);
  const route = `${request.method} ${url.pathname}`;
  if (route === "POST /auth/mcp/register") return registerClient(request, deps.app.mcpKey, deps.now());
  if (route === "GET /auth/mcp/authorize") return authorize(request, url, deps);
  if (route === "POST /auth/mcp/allow") return allow(request, url, deps);
  if (route === "POST /auth/mcp/token") return exchangeToken(request, url, deps);
  return Response.json({ error: "not found" }, { status: 404 });
}
