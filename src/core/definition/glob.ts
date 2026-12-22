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

/**
 * fold puts text in one case, one character at a time so `ſ` and the Kelvin sign fold to `s` and `k` and a final
 * sigma never depends on its neighbours. ASCII takes a fast path.
 */
function fold(text: string): string[] {
  // oxlint-disable-next-line no-control-regex -- the range is all of ASCII, control characters included
  if (/^[\u0000-\u007f]*$/.test(text)) return Array.from(text.toLowerCase());
  return Array.from(text, (char) => char.toUpperCase().toLowerCase());
}

/**
 * WorkBudget is how many matching steps are left. Each character compared and each `**` step spends one, so a few
 * slow globs against many long paths stop at a known cost instead of running on (#150).
 */
export interface WorkBudget {
  left: number;
}

/** BudgetSpent is thrown when matching runs out of its WorkBudget; the gate sends the pull request to a person. */
export class BudgetSpent extends Error {
  constructor() {
    super("matching the changed paths took too long");
  }
}

const UNLIMITED = (): WorkBudget => ({ left: Number.POSITIVE_INFINITY });

function spend(budget: WorkBudget): void {
  if (--budget.left < 0) throw new BudgetSpent();
}

/** segmentMatches matches one path segment against one glob segment, without `**`, in O(pattern × text) steps. */
function segmentMatches(pattern: string[], text: string[], budget: WorkBudget): boolean {
  let [p, t, star, mark] = [0, 0, -1, 0];
  while (t < text.length) {
    spend(budget);
    if (pattern[p] === "*") [star, mark] = [p++, t];
    else if (p < pattern.length && (pattern[p] === "?" || pattern[p] === text[t])) {
      p++;
      t++;
    } else if (star !== -1) [p, t] = [star + 1, ++mark];
    else return false;
  }
  while (pattern[p] === "*") p++;
  return p === pattern.length;
}

function matchSegments(glob: Segment[], path: string[][], budget: WorkBudget): boolean {
  const failed = new Uint8Array((glob.length + 1) * (path.length + 1));
  const go = (g: number, p: number): boolean => {
    if (g === glob.length) return true;
    if (p === path.length) return false;
    const key = g * (path.length + 1) + p;
    if (failed[key] === 1) return false;
    spend(budget);
    const segment = glob[g] as Segment;
    const ok =
      segment === "**"
        ? go(g + 1, p) || go(g, p + 1)
        : segmentMatches(segment, path[p] as string[], budget) && go(g + 1, p + 1);
    if (!ok) failed[key] = 1;
    return ok;
  };
  return go(0, 0);
}

/** PathSegments is a path split once into its segments, each segment into its Unicode characters. */
export type PathSegments = string[][];

/** splitPath splits a path once, so every glob can test it without splitting it again. */
export function splitPath(path: string): PathSegments {
  return path.split("/").map(fold);
}

/**
 * compileGlob reads a glob once into a test of a split path. A glob that cannot be read matches every path. Each test
 * spends from the budget, and throws BudgetSpent once it runs out.
 */
export function compileGlob(glob: unknown, budget: WorkBudget = UNLIMITED()): (path: PathSegments) => boolean {
  const tidy = normaliseGlob(glob);
  if (tidy === undefined) return () => true;
  const segments: Segment[] = tidy.split("/").map((part) => (part === "**" ? "**" : fold(part)));
  while (segments.at(-1) === "**") segments.pop();
  return (path) => matchSegments(segments, path, budget);
}

/** matchesGlob says whether a repository path matches a glob. A glob that cannot be read matches every path. */
export function matchesGlob(path: string, glob: string): boolean {
  return compileGlob(glob)(splitPath(path));
}
