/**
 * Path globs for review policies (#140). A glob is one path pattern: `**` spans folders, `*` and `?` stay within one,
 * and a glob also covers everything below it, so a bare folder means the whole folder. Matching ignores case. Braces,
 * classes, negation and backslashes are refused, so a glob never silently means something else.
 */

const REFUSED = /[{}[\]!\\]/;
const DOT_SEGMENT = /(^|\/)\.\.?(\/|$)/;

/** normaliseGlob tidies a glob a person wrote, or returns undefined when it is empty or uses a refused form. */
export function normaliseGlob(raw: string): string | undefined {
  const glob = raw
    .trim()
    .replace(/^(?:\.\/|\/)+/, "")
    .replace(/\/+$/, "")
    .replace(/\*\*(?:\/\*\*)+/g, "**");
  if (glob === "" || REFUSED.test(glob) || DOT_SEGMENT.test(glob)) return undefined;
  return glob;
}

/** globToRegExp turns a normalised glob into a case-insensitive pattern that also matches everything below it. */
export function globToRegExp(glob: string): RegExp {
  let pattern = "";
  for (let i = 0; i < glob.length; i++) {
    const char = glob[i] as string;
    if (char === "*" && glob[i + 1] === "*") {
      const slash = glob[i + 2] === "/";
      pattern += slash ? "(?:.*/)?" : ".*";
      i += slash ? 2 : 1;
    } else if (char === "*") pattern += "[^/]*";
    else if (char === "?") pattern += "[^/]";
    else pattern += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${pattern}(?:/.*)?$`, "is");
}

/** matchesGlob says whether a repository path matches a glob. A glob that cannot be read matches every path. */
export function matchesGlob(path: string, glob: string): boolean {
  const tidy = normaliseGlob(glob);
  return tidy === undefined || globToRegExp(tidy).test(path);
}

/**
 * unsafePath is true for a path a glob might not see as written: empty, absolute, padded with whitespace, or holding
 * a control character, `..`, `./`, `//` or a backslash. The gate sends such a pull request to a person.
 */
export function unsafePath(path: unknown): boolean {
  if (typeof path !== "string" || path === "" || path.startsWith("/") || path.trim() !== path) return true;
  // oxlint-disable-next-line no-control-regex -- control characters are exactly what this refuses
  if (/[\u0000-\u001f\u007f\u2028\u2029]/.test(path)) return true;
  return ["..", "./", "//", "\\"].some((part) => path.includes(part));
}
