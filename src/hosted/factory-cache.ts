import { sha256Hex } from "@/core/log/hash.ts";
import type { FactoryReader } from "@/hosted/factory-stamp.ts";

/** FACTORY_TTL_MS is how long a factory read is reused. */
export const FACTORY_TTL_MS = 60_000;

const MAX_ENTRIES = 500;
const entries = new Map<string, { at: number; read: ReturnType<FactoryReader> }>();

/**
 * cachedFactory reuses a factory read for 60 seconds, per person and repository. The key holds a hash of the person's
 * token, so a read made with one person's access is never served to another. A failed read is not kept.
 */
export function cachedFactory(token: string, read: FactoryReader, now: () => number = Date.now): FactoryReader {
  const who = sha256Hex(new TextEncoder().encode(token));
  return (repo) => {
    const key = `${who}\n${repo}`;
    const hit = entries.get(key);
    if (hit && now() - hit.at < FACTORY_TTL_MS) return hit.read;
    if (entries.size >= MAX_ENTRIES) {
      for (const [k, v] of entries) if (now() - v.at >= FACTORY_TTL_MS) entries.delete(k);
      if (entries.size >= MAX_ENTRIES) entries.clear();
    }
    const fresh = read(repo);
    entries.set(key, { at: now(), read: fresh });
    fresh.catch(() => {
      if (entries.get(key)?.read === fresh) entries.delete(key);
    });
    return fresh;
  };
}
