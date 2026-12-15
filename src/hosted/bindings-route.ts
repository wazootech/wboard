import type { PersonBindings } from "@/hosted/person-bindings.ts";
import { allowed } from "@/web/actions.ts";

/** BindingsRouteDeps is what the bindings routes need: the person's bindings and the page's CSRF token. */
export interface BindingsRouteDeps {
  /** bindings is undefined for a session from before account IDs were kept. */
  bindings?: PersonBindings;
  csrf: string;
}

const ID = /^[a-z0-9-]{1,40}$/;
const json = (status: number, body: unknown) => Response.json(body, { status });

/**
 * bindingsRoute answers `GET /api/bindings` with the person's and the org's bindings, and `DELETE /api/bindings/<id>`,
 * which removes one of the person's bindings and its vault secret. Bindings only name vault entries, so no answer
 * carries a secret.
 */
export async function bindingsRoute(request: Request, path: string, deps: BindingsRouteDeps): Promise<Response> {
  const { bindings } = deps;
  if (path === "/api/bindings" && request.method === "GET") {
    if (!bindings) return json(409, { error: "sign out and in again to see your backends" });
    const [person, org] = await Promise.all([bindings.list(), bindings.orgBindings()]);
    return Response.json({ person, org });
  }
  const id = path.slice("/api/bindings/".length);
  if (!path.startsWith("/api/bindings/") || !ID.test(id)) return json(404, { error: "no such binding" });
  if (request.method !== "DELETE") return json(405, { error: "method not allowed" });
  if (!allowed(request, deps.csrf)) return json(403, { error: "refused: not from this page" });
  if (!bindings) return json(409, { error: "sign out and in again to remove a backend" });
  return (await bindings.remove(id)) ? json(200, { removed: id }) : json(404, { error: "no such binding" });
}
