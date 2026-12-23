/** KeyedCache returns a key's value, fetching it with `source` when it is missing or older than the cache's lifetime. */
export type KeyedCache<T> = (key: string, source: () => Promise<T>, fresh?: boolean) => Promise<T>;

/**
 * keyedCache keeps each key's result for `ms`. It keeps only settled values, never a fetch in flight: on Workers a
 * promise made in one request can't settle in another, so a shared in-flight fetch fails the second request. A failed
 * fetch is not kept, so the next call tries again.
 */
export function keyedCache<T>(ms: number, now: () => number = Date.now): KeyedCache<T> {
  const entries = new Map<string, { at: number; value: T }>();
  return async (key, source, fresh) => {
    // `fresh` passes a cached value by, and keeps what it reads in its place.
    const hit = fresh ? undefined : entries.get(key);
    if (hit && now() - hit.at <= ms) return hit.value;
    for (const [old, entry] of entries) if (now() - entry.at > ms) entries.delete(old);
    const value = await source();
    entries.set(key, { at: now(), value });
    return value;
  };
}
