import { parseDiff } from "@/core/verdict/diff-parse.ts";

/** coveredBy lists the paths of the diff blocks wholly inside a cut diff; the block the cut ends in is left out. */
export function coveredBy(cut: string): string[] | undefined {
  const last = cut.lastIndexOf("\ndiff --git ");
  const blocks = parseDiff(last < 0 ? "" : cut.slice(0, last + 1));
  if (!blocks) return undefined;
  return [...new Set(blocks.flatMap((b) => [b.newPath, b.oldPath]))].filter((p) => p !== "/dev/null");
}
