import { bearer } from "@/presence/auth.ts";
import { isSessionToken } from "@/worker/session-token.ts";

/** ORG_HEADER carries the org a request was routed to, from the Worker to that org's Durable Object. */
export const ORG_HEADER = "x-wboard-org";

/** Forward sends a request to one org's presence hub. */
export type Forward = (org: string, request: Request) => Promise<Response>;

/**
 * freshStub is a stub made anew for each request. One that has thrown may stay broken, so a retry needs another
 * (https://developers.cloudflare.com/durable-objects/best-practices/error-handling/).
 */
export function freshStub(namespace: { getByName(name: string): PresenceStub }, name: string): PresenceStub {
  return { fetch: (request) => namespace.getByName(name).fetch(request) };
}

/** PresenceStub is the part of a Durable Object stub the Worker uses. */
export interface PresenceStub {
  fetch(request: Request): Promise<Response>;
}

/** Hosted is the browser side of the Worker: the root page, sign-in under `/auth/`, and dashboards under `/<org>/`. */
export interface Hosted {
  root(): Response;
  auth(request: Request): Promise<Response> | Response;
  /** dashboard answers `/<org>/`, `/<org>/settings`, `/<org>/tokens.css`, `/<org>/favicon.svg`, and `/<org>/api/...`; `path` is the part below `/<org>`. */
  dashboard(org: string, request: Request, path: string): Promise<Response>;
  /** mcp answers the hosted MCP connector at `/<org>/mcp`. */
  mcp(org: string, request: Request): Promise<Response>;
  /** wellKnown answers `/.well-known/...`: the OAuth metadata MCP clients discover sign-in from. */
  wellKnown(request: Request): Response;
  /** asSession answers a request under `/<org>` that carries a cloud session's token (#131); `path` is below `/<org>`. */
  asSession?(org: string, request: Request, path: string): Promise<Response>;
}

/** ROOT_NOTE is what the Worker says at `/`, so a browser visit explains what this is instead of a bare 404. */
export const ROOT_NOTE = `wboard presence server.
Point a wboard config's server: at https://<this host>/<org>, such as /wazootech. Every API call needs a GitHub token.
See https://github.com/wazootech/wboard#hosting-on-workers
`;

/** rootNote answers `/` with ROOT_NOTE as plain text. */
export const rootNote = (): Response =>
  new Response(ROOT_NOTE, { headers: { "content-type": "text/plain; charset=utf-8" } });

const ORG_PATH = /^\/([A-Za-z0-9][A-Za-z0-9-]{0,38})(\/.*)?$/;
const DASHBOARD_PATH = /^\/(?:tokens\.css$|favicon\.svg$|settings$|backfill$|api\/|$)/;

/** parseOrgs reads the allowed orgs from a comma-separated list, lower-cased. */
export function parseOrgs(list: string | undefined): Set<string> {
  return new Set(
    (list ?? "")
      .split(",")
      .map((org) => org.trim().toLowerCase())
      .filter(Boolean),
  );
}

/**
 * routeToOrg sends `/<org>/v1/...` to that org's hub as `/v1/...`, so a client's `server:` is `https://host/<org>`.
 * Orgs outside `orgs` get a 404 without reaching a hub. With `hosted`, `/`, `/auth/...`, `/.well-known/...`,
 * `/<org>/mcp`, and the dashboard paths under `/<org>/` go to it instead; every other path under `/<org>/` still reaches the hub unchanged.
 */
export function routeToOrg(
  request: Request,
  orgs: Set<string>,
  forward: Forward,
  hosted?: Hosted,
): Promise<Response> | Response {
  const url = new URL(request.url);
  if (url.pathname === "/healthz") return new Response("ok");
  if (url.pathname === "/") return hosted?.root() ?? rootNote();
  if (hosted && url.pathname.startsWith("/auth/")) return hosted.auth(request);
  if (hosted && url.pathname.startsWith("/.well-known/")) return hosted.wellKnown(request);
  const match = ORG_PATH.exec(url.pathname);
  const org = match?.[1]?.toLowerCase();
  if (!match || !org || !orgs.has(org)) return Response.json({ error: "not found" }, { status: 404 });
  const rest = match[2];
  if (rest === undefined) {
    if (!hosted) return Response.json({ error: "not found" }, { status: 404 });
    return new Response(null, { status: 302, headers: { location: `/${org}/${url.search}` } });
  }
  if (hosted && rest === "/mcp") return hosted.mcp(org, request);
  // A session token is never shown to the dashboard or the hub, whose GitHub check would send it to GitHub.
  if (isSessionToken(bearer(request) ?? "")) {
    return hosted?.asSession?.(org, request, rest) ?? Response.json({ error: "not set up" }, { status: 503 });
  }
  if (hosted && DASHBOARD_PATH.test(rest)) return hosted.dashboard(org, request, rest);
  // Only the Worker itself reaches the PresenceObject's internal paths, such as the credential vault.
  if (rest.startsWith("/internal/")) return Response.json({ error: "not found" }, { status: 404 });
  url.pathname = rest;
  // bun-types no longer accepts a Request as the init, so copy the parts a re-routed request keeps.
  const inner = new Request(url.toString(), {
    method: request.method,
    headers: request.headers,
    body: request.body,
    redirect: request.redirect,
  });
  inner.headers.set(ORG_HEADER, org);
  return forward(org, inner);
}
