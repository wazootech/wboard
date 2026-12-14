import { seal, unseal } from "@/hosted/crypto.ts";

/** ClientRecord is what a registered client's ID seals: its name and the redirect URIs it may use. */
export interface ClientRecord {
  kind: "client";
  name: string;
  redirects: string[];
}

const PREFIX = "wbc_";
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

const isLoopback = (url: URL) => url.protocol === "http:" && LOOPBACK.has(url.hostname);

function parse(uri: unknown): URL | undefined {
  if (typeof uri !== "string" || uri.length > 500) return undefined;
  try {
    const url = new URL(uri);
    return url.hash || url.username || url.password ? undefined : url;
  } catch {
    return undefined;
  }
}

/** isAllowedRedirect accepts an https URI or a loopback http one, as native and hosted MCP clients use. */
export const isAllowedRedirect = (uri: unknown): boolean => {
  const url = parse(uri);
  return url !== undefined && (url.protocol === "https:" || isLoopback(url));
};

/** redirectMatches says whether `uri` is one a client registered. A loopback URI may use any port (RFC 8252). */
export function redirectMatches(registered: string[], uri: string): boolean {
  const asked = parse(uri);
  if (!asked || !isAllowedRedirect(uri)) return false;
  return registered.some((entry) => {
    const known = parse(entry);
    if (!known) return false;
    if (!isLoopback(asked)) return known.href === asked.href;
    return isLoopback(known) && known.hostname === asked.hostname && known.pathname === asked.pathname;
  });
}

const error = (code: string, description: string) =>
  Response.json({ error: code, error_description: description }, { status: 400 });

/**
 * registerClient answers dynamic client registration (RFC 7591). It stores nothing: the client ID seals the client's
 * name and redirect URIs. Every client is public and proves itself with PKCE, so none gets a secret.
 */
export async function registerClient(request: Request, key: CryptoKey, now: number): Promise<Response> {
  const body = (await request.json().catch(() => undefined)) as Record<string, unknown> | undefined;
  const redirects = body?.redirect_uris;
  if (!Array.isArray(redirects) || redirects.length < 1 || redirects.length > 10) {
    return error("invalid_redirect_uri", "send one to ten redirect_uris");
  }
  if (!redirects.every(isAllowedRedirect)) {
    return error("invalid_redirect_uri", "redirect_uris must be https, or http on localhost");
  }
  const name = typeof body?.client_name === "string" && body.client_name.trim() ? body.client_name.trim() : "An app";
  const record: ClientRecord = { kind: "client", name: name.slice(0, 80), redirects: redirects as string[] };
  const clientId = PREFIX + (await seal(key, record));
  const answer = {
    client_id: clientId,
    client_id_issued_at: Math.floor(now / 1000),
    client_name: record.name,
    redirect_uris: record.redirects,
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
  };
  return Response.json(answer, { status: 201, headers: { "cache-control": "no-store" } });
}

/** readClient opens a client ID this Worker issued, or returns undefined. */
export async function readClient(key: CryptoKey, clientId: string): Promise<ClientRecord | undefined> {
  if (!clientId.startsWith(PREFIX)) return undefined;
  const record = (await unseal(key, clientId.slice(PREFIX.length))) as Partial<ClientRecord> | undefined;
  if (record?.kind !== "client" || typeof record.name !== "string" || !Array.isArray(record.redirects))
    return undefined;
  return { kind: "client", name: record.name, redirects: record.redirects };
}
