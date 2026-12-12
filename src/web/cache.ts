/** KeyedCache returns a key's value, fetching it with `source` when it is missing or older than the cache's lifetime. */
export type KeyedCache<T> = (key: string, source: () => Promise<T>) => Promise<T>;

/** keyedCache keeps each key's result for `ms`. A failed fetch is not kept, so the next call tries again. */
export function keyedCache<T>(ms: number, now: () => number = Date.now): KeyedCache<T> {
  const entries = new Map<string, { at: number; value: Promise<T> }>();
  return (key, source) => {
    const hit = entries.get(key);
    if (hit && now() - hit.at <= ms) return hit.value;
    for (const [old, entry] of entries) if (now() - entry.at > ms) entries.delete(old);
    const value = source();
    entries.set(key, { at: now(), value });
    value.catch(() => entries.get(key)?.value === value && entries.delete(key));
    return value;
  };
}
