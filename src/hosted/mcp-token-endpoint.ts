import type { AuthDeps } from "@/hosted/auth-routes.ts";
import { CODE_MS, type McpGrant, issueTokens, openToken } from "@/hosted/mcp-tokens.ts";
import { sharedRefresh } from "@/hosted/session.ts";
import { GitHubUnavailable, unavailable } from "@/presence/unavailable.ts";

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

/** Granted is who a token request acts for and the client its new refresh token is bound to. */
interface Granted {
  grant: McpGrant;
  client: string;
}

async function fromCode(form: URLSearchParams, origin: string, deps: AuthDeps): Promise<Granted | string> {
  const code = form.get("code") ?? "";
  const opened = await openToken(deps.app.mcpKey, "code", code, deps.now());
  const binding = opened?.code;
  if (!opened || !binding) return "the code is unknown or expired";
  if (form.get("client_id") !== binding.client || form.get("redirect_uri") !== binding.redirect) {
    return "the code was issued to another client or redirect_uri";
  }
  if ((await s256(form.get("code_verifier") ?? "")) !== binding.challenge) return "code_verifier does not match";
  if (!sameResource(form.get("resource"), origin, opened.grant.org)) return "the code was issued for another resource";
  // Codes are sealed, not stored, so the org's PresenceObject remembers spent ones for as long as a code can live.
  if (!(await deps.spendCode(opened.grant.org, await s256(code), deps.now() + CODE_MS)))
    return "the code was already used";
  return { grant: opened.grant, client: binding.client };
}

async function fromRefresh(form: URLSearchParams, deps: AuthDeps): Promise<Granted | GitHubUnavailable | string> {
  const now = deps.now();
  const opened = await openToken(deps.app.mcpKey, "refresh", form.get("refresh_token") ?? "", now);
  if (!opened) return "the refresh token is unknown or expired";
  if (!opened.client || form.get("client_id") !== opened.client)
    return "the refresh token was issued to another client";
  let grant = opened.grant;
  if (grant.expiresAt !== undefined && grant.expiresAt - now < REFRESH_EARLY_MS) {
    // GitHub's refresh token is single-use, so parallel refreshes share one call, as the dashboard's do. If another
    // isolate spent it first, keep the GitHub token while it still works rather than refusing the client.
    // No answer is not a refusal: the client keeps its refresh token and asks again.
    let fresh: Awaited<ReturnType<typeof sharedRefresh>>;
    try {
      fresh = grant.refreshToken ? await sharedRefresh(deps, grant.refreshToken) : undefined;
    } catch (error) {
      if (!(error instanceof GitHubUnavailable)) throw error;
      if (grant.expiresAt <= now) return error;
    }
    if (fresh) grant = { ...fresh, login: grant.login, userId: grant.userId, org: grant.org };
    else if (grant.expiresAt <= now) return "GitHub did not renew the sign-in; sign in again";
  }
  // Membership is checked again on every refresh, so a refresh token outlives no one's place in the org.
  let login: string | undefined;
  try {
    login = await deps.verifier(grant.org)(grant.accessToken);
  } catch (error) {
    if (!(error instanceof GitHubUnavailable)) throw error;
    // Once GitHub's single-use refresh token is spent, the new grant is handed over or lost. Every use of the access
    // token checks membership again, so this lets nobody in.
    return grant === opened.grant ? error : { grant, client: opened.client };
  }
  if (login?.toLowerCase() !== grant.login.toLowerCase()) return `only members of ${grant.org} can use this board`;
  return { grant, client: opened.client };
}

/** exchangeToken answers `/auth/mcp/token`: an authorization code with its PKCE verifier, or a refresh token. */
export async function exchangeToken(request: Request, url: URL, deps: AuthDeps): Promise<Response> {
  const form = new URLSearchParams(await request.text());
  const type = form.get("grant_type");
  if (type !== "authorization_code" && type !== "refresh_token") {
    return refuse("unsupported_grant_type", "use authorization_code or refresh_token");
  }
  const got = type === "authorization_code" ? await fromCode(form, url.origin, deps) : await fromRefresh(form, deps);
  if (typeof got === "string") return refuse("invalid_grant", got);
  if (got instanceof GitHubUnavailable) return unavailable(got);
  return Response.json(await issueTokens(deps.app.mcpKey, got.grant, got.client, deps.now()), { headers: NO_STORE });
}
