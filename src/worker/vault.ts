import { profileFor } from "@/worker/profile.ts";

/** VAULT_PATH is where the Worker keeps sealed per-person values in an org's PresenceObject. It is never routed from outside. */
export const VAULT_PATH = "/internal/vault/";

/** LOGIN_HEADER carries the signed-in login the Worker verified, so a first vault request can mint the person's profile. */
export const LOGIN_HEADER = "x-wboard-login";

/** VaultStorage is the part of a Durable Object's synchronous key-value storage the vault uses. */
export interface VaultStorage {
  get<T>(key: string): T | undefined;
  put<T>(key: string, value: T): void;
  delete(key: string): boolean;
}

const NAME = /^[a-z0-9-]{1,40}\/[0-9]{1,20}$/;

/**
 * handleVault answers `/internal/vault/<kind>/<GitHub account ID>`: GET returns the sealed value, PUT stores the request body, and
 * DELETE removes it. The object stores only what the Worker sealed; it cannot read it. The value is kept under the
 * account's profile ID. One kept under the account ID before profiles is read once, moved to the profile key, and
 * deleted (#222).
 */
export async function handleVault(request: Request, storage: VaultStorage): Promise<Response> {
  const name = new URL(request.url).pathname.slice(VAULT_PATH.length).toLowerCase();
  const login = request.headers.get(LOGIN_HEADER);
  const userId = Number(name.split("/")[1]);
  if (!NAME.test(name) || !Number.isSafeInteger(userId))
    return Response.json({ error: "bad vault name" }, { status: 400 });
  if (!login) return Response.json({ error: "send the signed-in login" }, { status: 400 });
  const [kind] = name.split("/");
  const profile = profileFor(storage, { login, userId }, Date.now, { refreshLogin: false });
  const key = `vault:${kind}/${profile.id}`;
  const legacy = `vault:${name}`;
  if (request.method === "GET") {
    let sealed = storage.get<string>(key);
    if (sealed === undefined) {
      sealed = storage.get<string>(legacy);
      if (sealed !== undefined) {
        storage.put(key, sealed);
        storage.delete(legacy);
      }
    }
    return sealed === undefined ? new Response(null, { status: 404 }) : Response.json({ sealed });
  }
  if (request.method === "PUT") {
    storage.put(key, await request.text());
    storage.delete(legacy);
    return new Response(null, { status: 204 });
  }
  if (request.method === "DELETE") {
    storage.delete(key);
    storage.delete(legacy);
    return new Response(null, { status: 204 });
  }
  return new Response("Method not allowed", { status: 405 });
}
