import { sha256Hex } from "@/core/log/hash.ts";
import type { FactoryRead } from "@/factory/types.ts";
import type { FactoryReader } from "@/hosted/factory-stamp.ts";
import { type KeyedCache, keyedCache } from "@/web/cache.ts";

/** FACTORY_TTL_MS is how long a factory read is reused. */
export const FACTORY_TTL_MS = 60_000;

const shared = keyedCache<FactoryRead>(FACTORY_TTL_MS);

/**
 * cachedFactory reuses a factory read for 60 seconds, per person and repository. The key holds a hash of the person's
 * token, so a read made with one person's access is never served to another. Only settled reads are kept, never one in
 * flight, and a failed read is not kept.
 */
export function cachedFactory(
  token: string,
  read: FactoryReader,
  cache: KeyedCache<FactoryRead> = shared,
): FactoryReader {
  const who = sha256Hex(new TextEncoder().encode(token));
  return (repo, fresh) => cache(`${who}\n${repo}`, () => read(repo), fresh);
}
