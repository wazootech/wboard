/** VAULT_PATH is where the Worker keeps sealed per-person values in an org's PresenceObject. It is never routed from outside. */
export const VAULT_PATH = "/internal/vault/";

/** VaultStorage is the part of a Durable Object's synchronous key-value storage the vault uses. */
export interface VaultStorage {
  get<T>(key: string): T | undefined;
  put<T>(key: string, value: T): void;
  delete(key: string): boolean;
}

const NAME = /^[a-z0-9-]{1,40}\/[0-9]{1,20}$/;

/**
 * handleVault answers `/internal/vault/<kind>/<GitHub account ID>`: GET returns the sealed value, PUT stores the request body, and
 * DELETE removes it. The object stores only what the Worker sealed; it cannot read it.
 */
export async function handleVault(request: Request, storage: VaultStorage): Promise<Response> {
  const name = new URL(request.url).pathname.slice(VAULT_PATH.length).toLowerCase();
  if (!NAME.test(name)) return Response.json({ error: "bad vault name" }, { status: 400 });
  const key = `vault:${name}`;
  if (request.method === "GET") {
    const sealed = storage.get<string>(key);
    return sealed === undefined ? new Response(null, { status: 404 }) : Response.json({ sealed });
  }
  if (request.method === "PUT") {
    storage.put(key, await request.text());
    return new Response(null, { status: 204 });
  }
  if (request.method === "DELETE") {
    storage.delete(key);
    return new Response(null, { status: 204 });
  }
  return new Response("Method not allowed", { status: 405 });
}
