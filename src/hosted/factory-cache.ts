import { sha256Hex } from "@/core/log/hash.ts";
import type { FactoryRead } from "@/factory/types.ts";
import type { FactoryReader } from "@/hosted/factory-stamp.ts";
import { type KeyedCache, keyedCache } from "@/web/cache.ts";

/** FACTORY_TTL_MS is how long a factory read is reused. */
export const FACTORY_TTL_MS = 60_000;

/** FACTORY_FAILED_MS is how long previews reuse a factory read that failed. */
export const FACTORY_FAILED_MS = 30_000;

const shared = keyedCache<FactoryRead>(FACTORY_TTL_MS);
const failed = new Map<string, { at: number; error: unknown }>();

/**
 * cachedFactory reuses a factory read for 60 seconds, per person and repository. The key holds a hash of the person's
 * token, so a read made with one person's access is never served to another. Only settled reads are kept, never one in
 * flight. A failed read is thrown again for FACTORY_FAILED_MS to a `preview` only, so a board of cards does not read a
 * failing factory once per card; a Start always reads.
 */
export function cachedFactory(
  token: string,
  read: FactoryReader,
  cache: KeyedCache<FactoryRead> = shared,
  preview = false,
): FactoryReader {
  const who = sha256Hex(new TextEncoder().encode(token));
  return async (repo, fresh) => {
    const key = `${who}\n${repo}`;
    for (const [old, miss] of failed) if (Date.now() - miss.at >= FACTORY_FAILED_MS) failed.delete(old);
    const miss = preview ? failed.get(key) : undefined;
    if (miss) throw miss.error;
    try {
      const found = await cache(key, () => read(repo), fresh);
      failed.delete(key);
      return found;
    } catch (error) {
      failed.set(key, { at: Date.now(), error });
      throw error;
    }
  };
}
