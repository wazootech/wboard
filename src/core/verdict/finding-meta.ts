import { plain } from "@/backend/review-policy/severity.ts";

/** FindingSeverity is how a reviewer classed a finding: `BLOCKING:`, `minor:` or `nit:`. */
export type FindingSeverity = "blocking" | "minor" | "nit";

/** FindingMeta is one finding without its text: its severity and where it points. */
export interface FindingMeta {
  severity: FindingSeverity;
  path?: string;
  line?: number;
}

/** FindingTotals counts every finding, because a record lists only the first MAX_FINDINGS. */
export interface FindingTotals {
  blocking: number;
  minor: number;
  nit: number;
}

/** FindingsReport is every finding's count by severity, and the first MAX_FINDINGS of them. */
export interface FindingsReport extends FindingTotals {
  items: FindingMeta[];
}

/** MAX_FINDINGS caps the items a FindingsReport lists; the counts stay exact. */
export const MAX_FINDINGS = 32;

/** PATH_MAX caps a finding's path, in characters. */
export const PATH_MAX = 200;

const FINDING = /^[ \t]*(?:(?:[-*>+#]|\d{1,3}[.)])[ \t]*)*[*_]*(BLOCKING|minor|nit)[ \t]*[*_`]*[ \t]*:(.*)$/i;
const LOCATION = /(?:^|[\s(`'"[*<])([^\s:()`'"[\]*<>][^\s:`'"*<>]*)[`*]*:(\d{1,9})(?!\d)/;
const LINE_MAX = 4000;
const TEXT_MAX = 200_000;
const FENCE = /^[ \t]*(```|~~~)/;
const SEGMENT = /^@?[A-Za-z0-9_.+[\]()-]+$/;
const BARE_FILE = /^[A-Za-z0-9_+-][A-Za-z0-9_.+-]*\.[A-Za-z][A-Za-z0-9]*$/;
/** ROOT_NAME is a bare root dotfile such as `.gitignore`, or one of `LICENSE`, `Dockerfile` and `Makefile`. */
const ROOT_NAME = /^(?:\.[A-Za-z0-9_][A-Za-z0-9_.-]*|LICENSE|Dockerfile|Makefile)$/;
/** TOKEN_RUN is 32 or more hex or base64 characters in a row: a digest or a secret, not a file name. */
const TOKEN_RUN = /[A-Za-z0-9+]{32,}/;

function balanced(path: string): boolean {
  const open: string[] = [];
  for (const ch of path) {
    if (ch === "(" || ch === "[") open.push(ch);
    else if (ch === ")" && open.pop() !== "(") return false;
    else if (ch === "]" && open.pop() !== "[") return false;
  }
  return open.length === 0;
}

/**
 * safePath says whether a path is a plain repository path: relative, no `..`, every segment made of path characters
 * (`@` only first) and holding no run of 32 or more hex or base64 characters, balanced brackets, and a bare file
 * name in the form `name.ext`. When in doubt it says no.
 */
export function safePath(path: string): boolean {
  if (path.length === 0 || path.length > PATH_MAX || !balanced(path)) return false;
  const segments = path.split("/");
  if (segments.some((s) => s === ".." || !SEGMENT.test(s) || TOKEN_RUN.test(s))) return false;
  return segments.length > 1 || BARE_FILE.test(path) || ROOT_NAME.test(path);
}

function locate(rest: string): Pick<FindingMeta, "path" | "line"> {
  const match = rest.match(LOCATION);
  const path = match?.[1] ?? "";
  const line = Number(match?.[2]);
  return match && safePath(path) && Number.isSafeInteger(line) && line > 0 ? { path, line } : {};
}

/**
 * findingsMeta counts and classifies a reviewer's findings, keeping no finding text. A finding is a line that starts,
 * after optional list markup, with `BLOCKING:`, `minor:` or `nit:`, read from the text folded by `plain`.
 */
export function findingsMeta(text: string): FindingsReport {
  const report: FindingsReport = { blocking: 0, minor: 0, nit: 0, items: [] };
  let fenced = false;
  for (const line of plain(text.slice(0, TEXT_MAX)).split(/\r?\n/)) {
    if (FENCE.test(line)) fenced = !fenced;
    if (fenced) continue;
    const match = line.slice(0, LINE_MAX).match(FINDING);
    if (!match) continue;
    const severity = (match[1] as string).toLowerCase() as FindingSeverity;
    report[severity] += 1;
    if (report.items.length < MAX_FINDINGS) report.items.push({ severity, ...locate(match[2] as string) });
  }
  return report;
}
