import { hunkOwed, type Owed, takeLine } from "@/core/verdict/diff-hunk.ts";
import { namesOf, quotedPrefix, tokenOf, unprefixed } from "@/core/verdict/diff-path.ts";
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
const NULL = "/dev/null";
const MODE_LINE = /^(new file mode|deleted file mode|old mode|new mode) ([0-7]{6})$/;
const INDEX_MODE = /^index [0-9a-f]+\.\.[0-9a-f]+ ([0-7]{6})$/;
const OTHER_HEADER = /^(?:index |similarity index |dissimilarity index )/;

/** Header is what a block's header lines gave. */
interface Header {
  oldPath?: string;
  newPath?: string;
  renameFrom?: string;
  renameTo?: string;
  copyFrom?: string;
  copyTo?: string;
  added?: string;
  deleted?: string;
  oldMode?: string;
  newMode?: string;
  indexMode?: string;
  binary: boolean;
  /** bad is set when a path could not be decoded. */
  bad?: boolean;
}

/** pathOf reads a `---` or `+++` path (plain or Git-quoted), without its `a/` or `b/` prefix or trailing tab. */
function pathOf(h: Header, raw: string): string {
  let path: string | undefined;
  if (raw.startsWith('"')) {
    const q = quotedPrefix(raw);
    path = q !== undefined && (q.rest === "" || q.rest.startsWith("\t")) ? q.value : undefined;
  } else path = raw.split("\t")[0] ?? raw;
  if (path === undefined) h.bad = true;
  return path === undefined || path === NULL ? NULL : unprefixed(path);
}

/** plainPath reads a rename or copy path, plain or Git-quoted. */
function plainPath(h: Header, raw: string): string {
  const path = tokenOf(raw);
  if (path === undefined) h.bad = true;
  return path ?? "";
}

/** headerLine records one header line; false means the line is not a header line. */
function headerLine(h: Header, line: string): boolean {
  const mode = MODE_LINE.exec(line);
  if (mode) {
    const [, kind, value] = mode;
    if (kind === "new file mode") h.added = value;
    else if (kind === "deleted file mode") h.deleted = value;
    else if (kind === "old mode") h.oldMode = value;
    else h.newMode = value;
  } else if (INDEX_MODE.test(line)) h.indexMode = INDEX_MODE.exec(line)?.[1];
  else if (line.startsWith("rename from ")) h.renameFrom = plainPath(h, line.slice(12));
  else if (line.startsWith("rename to ")) h.renameTo = plainPath(h, line.slice(10));
  else if (line.startsWith("copy from ")) h.copyFrom = plainPath(h, line.slice(10));
  else if (line.startsWith("copy to ")) h.copyTo = plainPath(h, line.slice(8));
  else if (line.startsWith("--- ")) h.oldPath = pathOf(h, line.slice(4));
  else if (line.startsWith("+++ ")) h.newPath = pathOf(h, line.slice(4));
  else if (line.startsWith("Binary files ") || line === "GIT binary patch") h.binary = true;
  else return OTHER_HEADER.test(line);
  return true;
}

/** changeOf names the change a header describes. */
function changeOf(h: Header, hasLines: boolean): ChangeType {
  if (h.added !== undefined) return "added";
  if (h.deleted !== undefined) return "deleted";
  if (h.renameTo !== undefined) return "renamed";
  if (h.copyTo !== undefined) return "copied";
  if (h.oldMode !== undefined && !h.binary && !hasLines) return "mode";
  return "modified";
}

/** buildBlock turns a parsed header into a block, or undefined when its paths cannot be told. */
function buildBlock(h: Header, names: string, lines: HunkLine[], modes: Record<string, string>): DiffBlock | undefined {
  if (h.bad) return undefined;
  const same = namesOf(names);
  const change = changeOf(h, lines.length > 0);
  if (change === "modified" && lines.length === 0 && !h.binary) return undefined;
  const oldPath = change === "added" ? NULL : (h.renameFrom ?? h.copyFrom ?? h.oldPath ?? same);
  const newPath = change === "deleted" ? NULL : (h.renameTo ?? h.copyTo ?? h.newPath ?? same);
  if (oldPath === undefined || newPath === undefined) return undefined;
  const present = h.newMode ?? h.indexMode ?? ownValue(modes, newPath);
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
    if (!inHunks && headerLine(header, row.endsWith("\r") ? row.slice(0, -1) : row)) continue;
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
      names = row.slice(START.length).replace(/\r$/, "");
      body = [];
    } else if (names === undefined) {
      if (row !== "") return undefined;
    } else body.push(row);
  }
  return flush() ? blocks : undefined;
}
