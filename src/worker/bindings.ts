import type { ScopeBindings } from "@/backend/binding.ts";
import type { VaultStorage } from "@/worker/vault.ts";

/** BINDINGS_PATH is where the Worker keeps backend bindings in an org's PresenceObject. It is never routed from outside. */
export const BINDINGS_PATH = "/internal/bindings/";

// A scope is `org`, or a person's GitHub account ID.
const SCOPE = /^(org|[0-9]{1,20})$/;

const valid = (body: unknown): body is ScopeBindings => {
  const doc = body as Partial<ScopeBindings> | null;
  return Boolean(doc) && Array.isArray(doc?.bindings) && (doc?.default === null || typeof doc?.default === "string");
};

/**
 * handleBindings answers `/internal/bindings/<scope>`: GET reads the scope's bindings, POST stores them only if the
 * scope has none yet and answers what is stored, so a repeated migration changes nothing, and PUT replaces them.
 */
export async function handleBindings(request: Request, storage: VaultStorage): Promise<Response> {
  const scope = new URL(request.url).pathname.slice(BINDINGS_PATH.length);
  if (!SCOPE.test(scope)) return Response.json({ error: "bad scope" }, { status: 400 });
  const key = `bindings:${scope}`;
  const stored = storage.get<ScopeBindings>(key);
  if (request.method === "GET") return stored ? Response.json(stored) : new Response(null, { status: 404 });
  if (request.method !== "POST" && request.method !== "PUT") return new Response("Method not allowed", { status: 405 });
  const body: unknown = await request.json().catch(() => null);
  if (!valid(body)) return Response.json({ error: "bad bindings" }, { status: 400 });
  if (request.method === "POST" && stored) return Response.json(stored);
  storage.put(key, body);
  return Response.json(body);
}
