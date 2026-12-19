const ESCAPES: Record<string, number> = { a: 7, b: 8, f: 12, n: 10, r: 13, t: 9, v: 11, '"': 34, "\\": 92 };

/** Quoted is a decoded C-style quoted token and the text after it. */
interface Quoted {
  value: string;
  rest: string;
}

/** quotedPrefix decodes Git's C-style quoting at the start of `s` (which begins with a quote), or returns undefined. */
export function quotedPrefix(s: string): Quoted | undefined {
  const bytes: number[] = [];
  const enc = new TextEncoder();
  let i = 1;
  while (i < s.length) {
    const ch = s[i] as string;
    if (ch === '"') {
      try {
        const value = new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(bytes));
        return { value, rest: s.slice(i + 1) };
      } catch {
        return undefined;
      }
    }
    if (ch !== "\\") {
      const cp = s.codePointAt(i) as number;
      const text = String.fromCodePoint(cp);
      bytes.push(...enc.encode(text));
      i += text.length;
      continue;
    }
    const octal = /^[0-7]{1,3}/.exec(s.slice(i + 1))?.[0];
    if (octal !== undefined) {
      const n = Number.parseInt(octal, 8);
      if (n > 255) return undefined;
      bytes.push(n);
      i += 1 + octal.length;
    } else {
      const code = ESCAPES[s[i + 1] ?? ""];
      if (code === undefined) return undefined;
      bytes.push(code);
      i += 2;
    }
  }
  return undefined;
}

/** tokenOf is a whole path token, plain or Git-quoted, or undefined when it is malformed. */
export function tokenOf(raw: string): string | undefined {
  if (!raw.startsWith('"')) return raw;
  const q = quotedPrefix(raw);
  return q !== undefined && q.rest === "" ? q.value : undefined;
}

/** unprefixed strips a leading `a/` or `b/`, which the `---`, `+++` and `diff --git` lines carry. */
export function unprefixed(path: string): string {
  return path.replace(/^[ab]\//, "");
}

/** namesOf reads the path from `a/X b/X` (either side may be quoted), which a block with no `---` line only has. */
export function namesOf(names: string): string | undefined {
  let left: string | undefined;
  let right: string | undefined;
  if (names.startsWith('"')) {
    const q = quotedPrefix(names);
    if (!q?.rest.startsWith(" ")) return undefined;
    left = q.value;
    right = tokenOf(q.rest.slice(1));
  } else if (names.endsWith('"')) {
    const at = names.lastIndexOf(' "');
    left = names.slice(0, Math.max(at, 0));
    right = at < 0 ? undefined : tokenOf(names.slice(at + 1));
  } else {
    if (names.length % 2 === 0) return undefined;
    const middle = (names.length - 1) / 2;
    if (names[middle] !== " ") return undefined;
    left = names.slice(0, middle);
    right = names.slice(middle + 1);
  }
  if (left === undefined || right === undefined || !left.startsWith("a/") || !right.startsWith("b/")) return undefined;
  return left.slice(2) === right.slice(2) ? left.slice(2) : undefined;
}
