import { BINDINGS_PATH, handleBindings } from "@/worker/bindings.ts";
import type { PresenceStub } from "@/worker/route.ts";
import { handleVault, type VaultStorage } from "@/worker/vault.ts";

/** MemoryKv is a Durable Object's key-value storage kept in a Map, which tests can read. */
export type MemoryKv = VaultStorage & { map: Map<string, unknown> };

/** memoryKv is an empty MemoryKv. */
export function memoryKv(): MemoryKv {
  const map = new Map<string, unknown>();
  return {
    map,
    get: <T>(key: string) => map.get(key) as T | undefined,
    put: (key, value) => void map.set(key, value),
    delete: (key) => map.delete(key),
  };
}

/** kvPresence is an org's PresenceObject as far as the vault and the bindings go. */
export function kvPresence(storage: MemoryKv): PresenceStub {
  return {
    fetch: (request: Request) =>
      new URL(request.url).pathname.startsWith(BINDINGS_PATH)
        ? handleBindings(request, storage)
        : handleVault(request, storage),
  };
}
