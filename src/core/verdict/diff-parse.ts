import { hunkOwed, type Owed, takeLine } from "@/core/verdict/diff-hunk.ts";
import { type Header, headerLine, NULL } from "@/core/verdict/diff-header.ts";
import { namesOf } from "@/core/verdict/diff-path.ts";
import { ownValue } from "@/core/verdict/bytes.ts";

/** ChangeType is how a file changed in a diff. */
export type ChangeType = "added" | "deleted" | "modified" | "renamed" | "copied" | "mode";

/** HunkLine is one hunk entry: a content line kept byte-exact, or the boundary between hunks (no numbers). */
export type HunkLine = { boundary: true } | { boundary?: false; text: string };

/** DiffBlock is one `diff --git` block with the fields the patch identity reads. */
export interface DiffBlock {
  oldPath: string;
  newPath: string;
  change: ChangeType;
  /** oldMode is "" when the file did not exist before; undefined when no mode is known. */
  oldMode: string | undefined;
  /** newMode is "" when the file does not exist after; undefined when no mode is known. */
  newMode: string | undefined;
  binary: boolean;
  lines: HunkLine[];
}

const START = "diff --git ";

/** changeOf names the change a header describes. */
function changeOf(h: Header, hasLines: boolean): ChangeType {
  if (h.added !== undefined) return "added";
  if (h.deleted !== undefined) return "deleted";
  if (h.renameTo !== undefined) return "renamed";
  if (h.copyTo !== undefined) return "copied";
  if (h.oldMode !== undefined && !h.binary && !hasLines) return "mode";
  return "modified";
}

const EMPTY_BLOB = "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391";

/** contentUnknown is true when a hunkless, non-binary block changed content the diff does not show. */
function contentUnknown(h: Header, change: ChangeType): boolean {
  if (change === "modified") return true;
  if (change === "added" || change === "deleted") {
    const id = change === "added" ? h.newId : h.oldId;
    return id === undefined || !EMPTY_BLOB.startsWith(id);
  }
  if (h.oldId !== h.newId) return true;
  return change !== "mode" && h.similarity !== 100;
}

/** buildBlock turns a parsed header into a block, or undefined when its paths cannot be told. */
function buildBlock(h: Header, names: string, lines: HunkLine[], modes: Record<string, string>): DiffBlock | undefined {
  if (h.bad || (h.binary && lines.length > 0)) return undefined;
  const kinds = [h.added, h.deleted, h.renameFrom ?? h.renameTo, h.copyFrom ?? h.copyTo];
  if (kinds.filter((k) => k !== undefined).length > 1) return undefined;
  if ((h.renameFrom === undefined) !== (h.renameTo === undefined)) return undefined;
  if ((h.copyFrom === undefined) !== (h.copyTo === undefined)) return undefined;
  if ((h.oldMode === undefined) !== (h.newMode === undefined)) return undefined;
  const same = namesOf(names);
  const change = changeOf(h, lines.length > 0);
  if (lines.length === 0 && !h.binary && contentUnknown(h, change)) return undefined;
  const oldPath = change === "added" ? NULL : (h.renameFrom ?? h.copyFrom ?? h.oldPath ?? same);
  const newPath = change === "deleted" ? NULL : (h.renameTo ?? h.copyTo ?? h.newPath ?? same);
  if (oldPath === undefined || newPath === undefined) return undefined;
  if (change === "modified" && same !== undefined && (oldPath !== same || newPath !== same)) return undefined;
  if (change === "added" && h.newPath !== undefined && h.newPath !== newPath) return undefined;
  const given = ownValue(modes, newPath);
  const present = h.newMode ?? h.indexMode ?? (given !== undefined && /^[0-7]{6}$/.test(given) ? given : undefined);
  const oldMode = change === "added" ? "" : (h.deleted ?? h.oldMode ?? h.indexMode ?? present);
  const newMode = change === "deleted" ? "" : (h.added ?? h.newMode ?? present);
  return { oldPath, newPath, change, oldMode, newMode, binary: h.binary, lines };
}

/** parseBlock parses the lines of one block, after its `diff --git` line. */
function parseBlock(names: string, rows: string[], modes: Record<string, string>): DiffBlock | undefined {
  const header: Header = { binary: false };
  const lines: HunkLine[] = [];
  let owed: Owed = [0, 0];
  let inHunks = false;
  for (const row of rows) {
    if (!inHunks && headerLine(header, row)) continue;
    if (row.startsWith("@@")) {
      const next = owed[0] === 0 && owed[1] === 0 ? hunkOwed(row) : undefined;
      if (!next) return undefined;
      owed = next;
      inHunks = true;
      lines.push({ boundary: true });
    } else if (inHunks && takeLine(owed, row)) lines.push({ text: row });
    else return undefined;
  }
  if (owed[0] !== 0 || owed[1] !== 0) return undefined;
  return buildBlock(header, names, lines, modes);
}

/** parseDiff splits a git diff into blocks, or returns undefined when any block cannot be parsed. */
export function parseDiff(diff: string, modes: Record<string, string> = {}): DiffBlock[] | undefined {
  const rows = diff.split("\n");
  if (rows.at(-1) === "") rows.pop();
  const blocks: DiffBlock[] = [];
  let names: string | undefined;
  let body: string[] = [];
  const flush = (): boolean => {
    if (names === undefined) return true;
    const block = parseBlock(names, body, modes);
    if (block) blocks.push(block);
    return block !== undefined;
  };
  for (const row of rows) {
    if (row.startsWith(START)) {
      if (!flush()) return undefined;
      names = row.slice(START.length);
      body = [];
    } else if (names === undefined) {
      if (row !== "") return undefined;
    } else body.push(row);
  }
  return flush() ? blocks : undefined;
}

/**
 * pathsBeforeCut lists the paths of the blocks that lie wholly inside the first `max` characters of a diff, the part a
 * reviewer saw when the diff was cut. A block that does not parse is left out.
 */
export function pathsBeforeCut(diff: string, max: number): string[] {
  const starts = [...diff.matchAll(/^diff --git /gm)].map((m) => m.index);
  const paths: string[] = [];
  starts.forEach((start, i) => {
    const end = starts[i + 1] ?? diff.length;
    if (end > max) return;
    const block = parseDiff(diff.slice(start, end))?.[0];
    if (block) paths.push(block.change === "deleted" ? block.oldPath : block.newPath);
  });
  return paths;
}
