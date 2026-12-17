/** A JSON value the envelope can hold: no floats, no undefined. */
export type Canonical = string | number | boolean | null | Canonical[] | { [key: string]: Canonical };

/**
 * canonicalize writes a value as RFC 8785 JSON: keys sorted by UTF-16 code unit, no whitespace. The envelope holds
 * only strings, integers, booleans, null, arrays, and objects, so a number that is not a safe integer throws
 * rather than being written in a form two runtimes could disagree on. An ill-formed string, an array hole, and a value
 * that is not a plain object also throw.
 */
export function canonicalize(value: Canonical): string {
  if (value === null || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "string") {
    if (!value.isWellFormed()) throw new Error("canonical form cannot hold an ill-formed string");
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) throw new Error(`canonical form holds integers only, got ${value}`);
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    const items = Array.from(value, (item, i) => {
      if (!(i in value)) throw new Error("canonical form cannot hold an array hole");
      return canonicalize(item);
    });
    return `[${items.join(",")}]`;
  }
  if (typeof value === "object") {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) throw new Error("canonical form holds plain objects only");
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${canonicalize(key)}:${canonicalize(value[key])}`).join(",")}}`;
  }
  throw new Error(`canonical form cannot hold a ${typeof value}`);
}

/** canonicalBytes is the UTF-8 form that gets hashed. */
export function canonicalBytes(value: Canonical): Uint8Array {
  return new TextEncoder().encode(canonicalize(value));
}
