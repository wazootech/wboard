import { plain } from "@/backend/review-policy/verdict.ts";

/** FindingSeverity is how a reviewer classed a finding: `BLOCKING:`, `minor:` or `nit:`. */
export type FindingSeverity = "blocking" | "minor" | "nit";

/** FindingMeta is one finding without its text: its severity and where it points. */
export interface FindingMeta {
  severity: FindingSeverity;
  path?: string;
  line?: number;
}

/** FindingsReport is every finding's count by severity, and the first MAX_FINDINGS of them. */
export interface FindingsReport {
  blocking: number;
  minor: number;
  nit: number;
  items: FindingMeta[];
}

/** MAX_FINDINGS caps the items a FindingsReport lists; the counts stay exact. */
export const MAX_FINDINGS = 32;

/** PATH_MAX caps a finding's path, in characters. */
export const PATH_MAX = 200;

const FINDING = /^[ \t]*(?:(?:[-*>+#]|\d{1,3}[.)])[ \t]*)*[*_`]*(BLOCKING|minor|nit)[ \t]*[*_`]*[ \t]*:(.*)$/i;
const LOCATION = /(?:^|[\s(`'"[*<])([^\s:()`'"[\]*<>][^\s:`'"*<>]*)[`*]*:(\d{1,9})(?!\d)/;
const LINE_MAX = 4000;

/** safePath says whether a path is a plain repository path: relative, no `..`, no control characters. */
export function safePath(path: string): boolean {
  return (
    path.length > 0 &&
    path.length <= PATH_MAX &&
    !path.startsWith("/") &&
    !path.includes("\\") &&
    !path.split("/").includes("..") &&
    !/\p{Cc}/u.test(path)
  );
}

function locate(rest: string): Pick<FindingMeta, "path" | "line"> {
  const match = rest.match(LOCATION);
  const path = match?.[1] ?? "";
  const line = Number(match?.[2]);
  return match && /\/|\.[a-z]/i.test(path) && safePath(path) && Number.isSafeInteger(line) && line > 0
    ? { path, line }
    : {};
}

/**
 * findingsMeta counts and classifies a reviewer's findings, keeping no finding text. A finding is a line that starts,
 * after optional list markup, with `BLOCKING:`, `minor:` or `nit:`, read from the text folded by `plain`.
 */
export function findingsMeta(text: string): FindingsReport {
  const report: FindingsReport = { blocking: 0, minor: 0, nit: 0, items: [] };
  for (const line of plain(text).split(/\r?\n/)) {
    const match = line.slice(0, LINE_MAX).match(FINDING);
    if (!match) continue;
    const severity = (match[1] as string).toLowerCase() as FindingSeverity;
    report[severity] += 1;
    if (report.items.length < MAX_FINDINGS) report.items.push({ severity, ...locate(match[2] as string) });
  }
  return report;
}
