import type { AuthDeps } from "@/hosted/auth-routes.ts";
import { type McpGrant, issueTokens, openToken } from "@/hosted/mcp-tokens.ts";
import { refreshGrant } from "@/hosted/oauth.ts";

const REFRESH_EARLY_MS = 5 * 60_000;
const NO_STORE = { "cache-control": "no-store" };

const refuse = (error: string, description: string) =>
  Response.json({ error, error_description: description }, { status: 400, headers: NO_STORE });

/** s256 is the PKCE S256 transform: base64url of the SHA-256 of the verifier. */
export async function s256(verifier: string): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  return btoa(String.fromCharCode(...hash))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

const sameResource = (asked: string | null, origin: string, org: string) =>
  asked === null || asked.replace(/\/$/, "").toLowerCase() === `${origin}/${org}/mcp`.toLowerCase();

async function fromCode(form: URLSearchParams, origin: string, deps: AuthDeps): Promise<McpGrant | string> {
  const opened = await openToken(deps.app.mcpKey, "code", form.get("code") ?? "", deps.now());
  const binding = opened?.code;
  if (!opened || !binding) return "the code is unknown or expired";
  if (form.get("client_id") !== binding.client || form.get("redirect_uri") !== binding.redirect) {
    return "the code was issued to another client or redirect_uri";
  }
  if ((await s256(form.get("code_verifier") ?? "")) !== binding.challenge) return "code_verifier does not match";
  if (!sameResource(form.get("resource"), origin, opened.grant.org)) return "the code was issued for another resource";
  return opened.grant;
}

async function fromRefresh(form: URLSearchParams, deps: AuthDeps): Promise<McpGrant | string> {
  const now = deps.now();
  const opened = await openToken(deps.app.mcpKey, "refresh", form.get("refresh_token") ?? "", now);
  if (!opened) return "the refresh token is unknown or expired";
  let grant = opened.grant;
  if (grant.expiresAt !== undefined && grant.expiresAt - now < REFRESH_EARLY_MS) {
    const fresh = grant.refreshToken ? await refreshGrant(deps.app, grant.refreshToken, deps.fetch, now) : undefined;
    if (!fresh) return "GitHub did not renew the sign-in; sign in again";
    grant = { ...fresh, login: grant.login, userId: grant.userId, org: grant.org };
  }
  // Membership is checked again on every refresh, so a refresh token outlives no one's place in the org.
  const login = await deps.verifier(grant.org)(grant.accessToken);
  if (login?.toLowerCase() !== grant.login.toLowerCase()) return `only members of ${grant.org} can use this board`;
  return grant;
}

/** exchangeToken answers `/auth/mcp/token`: an authorization code with its PKCE verifier, or a refresh token. */
export async function exchangeToken(request: Request, url: URL, deps: AuthDeps): Promise<Response> {
  const form = new URLSearchParams(await request.text());
  const type = form.get("grant_type");
  if (type !== "authorization_code" && type !== "refresh_token") {
    return refuse("unsupported_grant_type", "use authorization_code or refresh_token");
  }
  const grant = type === "authorization_code" ? await fromCode(form, url.origin, deps) : await fromRefresh(form, deps);
  if (typeof grant === "string") return refuse("invalid_grant", grant);
  return Response.json(await issueTokens(deps.app.mcpKey, grant, deps.now()), { headers: NO_STORE });
}
