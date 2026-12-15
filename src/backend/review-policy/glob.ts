/**
 * Path globs for review policies (#140). A glob is one path pattern: `**` is a whole segment that spans folders, `*`
 * and `?` stay within one, and a glob also covers everything below it, so a bare folder means the whole folder, and
 * `src/**` covers `src` itself. Matching ignores case, folding the way a case-insensitive file system might, and `?` is
 * one Unicode character. Braces, classes, negation, `|` and backslashes are refused, so a glob never silently means
 * something else. Matching walks segments with memoisation instead of a backtracking regex, so it stays fast.
 */

const REFUSED = /[{}[\]!\\|]/;
const DOT_SEGMENT = /(^|\/)\.\.?(\/|$)/;

/** MAX_GLOB_LENGTH caps a glob's length, so an org glob cannot make matching slow. */
export const MAX_GLOB_LENGTH = 120;

/** MAX_GLOB_STARS caps the `*` characters in a glob, for the same reason. */
export const MAX_GLOB_STARS = 8;

/** Segment is one glob segment: `**`, or its characters, one Unicode code point each. */
type Segment = "**" | string[];

/** normaliseGlob tidies a glob a person wrote, or returns undefined when it is empty, too long or uses a refused form. */
export function normaliseGlob(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const glob = raw
    .normalize("NFC")
    .trim()
    .replace(/^(?:\.\/|\/)+/, "")
    .replace(/\/+$/, "")
    .replace(/\*\*(?:\/\*\*)+/g, "**");
  if (glob === "" || glob.length > MAX_GLOB_LENGTH || REFUSED.test(glob) || DOT_SEGMENT.test(glob)) return undefined;
  if (glob.includes("//") || (glob.match(/\*/g) ?? []).length > MAX_GLOB_STARS) return undefined;
  if (glob.split("/").some((segment) => segment.includes("**") && segment !== "**")) return undefined;
  return glob;
}

function sameChar(a: string, b: string): boolean {
  return a === b || a.toLowerCase() === b.toLowerCase() || a.toUpperCase() === b.toUpperCase();
}

/** segmentMatches matches one path segment against one glob segment, without `**`, in O(pattern × text) steps. */
function segmentMatches(pattern: string[], text: string[]): boolean {
  let [p, t, star, mark] = [0, 0, -1, 0];
  while (t < text.length) {
    if (pattern[p] === "*") [star, mark] = [p++, t];
    else if (p < pattern.length && (pattern[p] === "?" || sameChar(pattern[p] as string, text[t] as string))) {
      p++;
      t++;
    } else if (star !== -1) [p, t] = [star + 1, ++mark];
    else return false;
  }
  while (pattern[p] === "*") p++;
  return p === pattern.length;
}

function matchSegments(glob: Segment[], path: string[][]): boolean {
  const failed = new Set<number>();
  const go = (g: number, p: number): boolean => {
    if (g === glob.length) return true;
    if (p === path.length) return false;
    const key = g * (path.length + 1) + p;
    if (failed.has(key)) return false;
    const segment = glob[g] as Segment;
    const ok =
      segment === "**"
        ? go(g + 1, p) || go(g, p + 1)
        : segmentMatches(segment, path[p] as string[]) && go(g + 1, p + 1);
    if (!ok) failed.add(key);
    return ok;
  };
  return go(0, 0);
}

/** compileGlob reads a glob once into a path test. A glob that cannot be read matches every path. */
export function compileGlob(glob: unknown): (path: string) => boolean {
  const tidy = normaliseGlob(glob);
  if (tidy === undefined) return () => true;
  const segments: Segment[] = tidy.split("/").map((part) => (part === "**" ? "**" : Array.from(part)));
  while (segments.at(-1) === "**") segments.pop();
  return (path) =>
    matchSegments(
      segments,
      path.split("/").map((part) => Array.from(part)),
    );
}

/** matchesGlob says whether a repository path matches a glob. A glob that cannot be read matches every path. */
export function matchesGlob(path: string, glob: string): boolean {
  return compileGlob(glob)(path);
}

/** MAX_PATH_LENGTH is the longest path the gate reads; a longer one goes to a person. */
export const MAX_PATH_LENGTH = 4096;

// oxlint-disable-next-line no-control-regex -- control characters are exactly what this refuses
const ODD_CHAR = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\\:]|\p{Cf}/u;

/**
 * unsafePath is true for a path a glob might not see as written, or that a checkout might fold onto another file:
 * empty, too long, absolute, padded with whitespace, not in Unicode NFC, holding an empty segment (`//`), a segment
 * that ends in a dot or a space (`.`, `..`, `package.json.`), a C0 or C1 control character, a format character such
 * as a zero-width space, a `:` (an NTFS stream) or a backslash. The gate sends such a pull request to a person.
 */
export function unsafePath(path: unknown): boolean {
  if (typeof path !== "string" || path.length > MAX_PATH_LENGTH) return true;
  if (path.trim() !== path || path.normalize("NFC") !== path || ODD_CHAR.test(path)) return true;
  return path.split("/").some((segment) => segment === "" || /[.\s]$/u.test(segment));
}
