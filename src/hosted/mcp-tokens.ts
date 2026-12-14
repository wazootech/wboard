import { seal, unseal } from "@/hosted/crypto.ts";
import type { Grant } from "@/hosted/oauth.ts";

/**
 * McpGrant is who a connector token acts for: one GitHub account in one org, and the GitHub grant it acts through.
 * It lives only inside sealed tokens the client holds, as the session cookie does; the Worker stores none of it.
 */
export interface McpGrant extends Grant {
  login: string;
  /** The numeric GitHub account ID, which, unlike a login, is never reused by someone else. */
  userId: number;
  /** The org whose `/<org>/mcp` the token is for. A token for one org is refused by every other. */
  org: string;
}

/** TokenKind tells codes, access tokens, and refresh tokens apart, so one is never accepted as another. */
export type TokenKind = "code" | "access" | "refresh";

/** CodeBinding ties an authorization code to the client, redirect URI, and PKCE challenge it was issued for. */
export interface CodeBinding {
  client: string;
  redirect: string;
  /** The S256 code challenge the token request's verifier must match. */
  challenge: string;
}

/** McpRequest is an MCP client's authorization request, kept in the sign-in cookie while the person signs in. */
export interface McpRequest extends CodeBinding {
  /** The client's own state value, echoed back with the code. */
  state?: string;
}

/** Opened is a token that unsealed, is of the kind asked for, and has not expired. */
export interface Opened {
  grant: McpGrant;
  code?: CodeBinding;
}

interface Sealed extends Opened {
  kind: TokenKind;
  /** When the token stops working, in ms since the epoch. */
  exp: number;
}

/** TokenResponse is the OAuth token endpoint's answer. */
export interface TokenResponse {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
}

const PREFIX = "wbm_";
const CODE_MS = 60_000;
/** ACCESS_MS is an access token's longest life. Membership is checked on every use besides. */
export const ACCESS_MS = 60 * 60_000;
const REFRESH_MS = 30 * 24 * 60 * 60_000;

function expiry(kind: TokenKind, grant: McpGrant, now: number): number {
  if (kind === "code") return now + CODE_MS;
  if (kind === "access") return Math.min(now + ACCESS_MS, grant.expiresAt ?? Infinity);
  return grant.refreshExpiresAt ?? now + REFRESH_MS;
}

/** mintToken seals a code, access token, or refresh token. Only a refresh token or a code carries the GitHub refresh token. */
export async function mintToken(key: CryptoKey, kind: TokenKind, grant: McpGrant, now: number, code?: CodeBinding) {
  const kept: McpGrant = kind === "access" ? { ...grant, refreshToken: undefined, refreshExpiresAt: undefined } : grant;
  const sealed: Sealed = { kind, exp: expiry(kind, grant, now), grant: kept, code };
  return { token: PREFIX + (await seal(key, sealed)), exp: sealed.exp };
}

/** openToken unseals a token of `kind`, or returns undefined when it is another kind, altered, or expired. */
export async function openToken(
  key: CryptoKey,
  kind: TokenKind,
  token: string,
  now: number,
): Promise<Opened | undefined> {
  if (!token.startsWith(PREFIX)) return undefined;
  const sealed = (await unseal(key, token.slice(PREFIX.length))) as Partial<Sealed> | undefined;
  if (sealed?.kind !== kind || typeof sealed.exp !== "number" || sealed.exp <= now || !sealed.grant) return undefined;
  return { grant: sealed.grant, code: sealed.code };
}

/** issueTokens answers a token request with a fresh access token and refresh token for `grant`. */
export async function issueTokens(key: CryptoKey, grant: McpGrant, now: number): Promise<TokenResponse> {
  const access = await mintToken(key, "access", grant, now);
  const refresh = await mintToken(key, "refresh", grant, now);
  const expiresIn = Math.max(1, Math.floor((access.exp - now) / 1000));
  return { access_token: access.token, token_type: "Bearer", expires_in: expiresIn, refresh_token: refresh.token };
}

/** mcpReturn mints an authorization code for `grant` and returns where to send the browser: the client's redirect URI. */
export async function mcpReturn(issuer: string, request: McpRequest, grant: McpGrant, key: CryptoKey, now: number) {
  const { client, redirect, challenge } = request;
  const { token } = await mintToken(key, "code", grant, now, { client, redirect, challenge });
  const url = new URL(redirect);
  url.searchParams.set("code", token);
  if (request.state !== undefined) url.searchParams.set("state", request.state);
  url.searchParams.set("iss", issuer);
  return url.toString();
}
