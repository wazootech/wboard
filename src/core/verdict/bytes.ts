const TEXT = new TextEncoder();

/** compareBytes orders strings bytewise in UTF-8. */
export function compareBytes(a: string, b: string): number {
  const x = TEXT.encode(a);
  const y = TEXT.encode(b);
  const n = Math.min(x.length, y.length);
  for (let i = 0; i < n; i++) {
    const d = (x[i] as number) - (y[i] as number);
    if (d !== 0) return d;
  }
  return x.length - y.length;
}

/** ownValue reads a map entry only if the map itself has it, never an inherited property such as `constructor`. */
export function ownValue<T = string>(map: Record<string, T> | undefined, key: string): T | undefined {
  return map !== undefined && Object.hasOwn(map, key) ? map[key] : undefined;
}
