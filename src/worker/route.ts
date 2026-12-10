/** ORG_HEADER carries the org a request was routed to, from the Worker to that org's Durable Object. */
export const ORG_HEADER = "x-wboard-org";

/** Forward sends a request to one org's presence hub. */
export type Forward = (org: string, request: Request) => Promise<Response>;

const ORG_PATH = /^\/([A-Za-z0-9][A-Za-z0-9-]{0,38})(\/.*)$/;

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
 * Orgs outside `orgs` get a 404 without reaching a hub.
 */
export function routeToOrg(request: Request, orgs: Set<string>, forward: Forward): Promise<Response> | Response {
  const url = new URL(request.url);
  if (url.pathname === "/healthz") return new Response("ok");
  const match = ORG_PATH.exec(url.pathname);
  const org = match?.[1]?.toLowerCase();
  if (!match || !org || !orgs.has(org)) return Response.json({ error: "not found" }, { status: 404 });
  url.pathname = match[2] ?? "/";
  const inner = new Request(url.toString(), request);
  inner.headers.set(ORG_HEADER, org);
  return forward(org, inner);
}
