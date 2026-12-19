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
}

/** pathOf strips the `a/` or `b/` prefix and any trailing tab from a `---` or `+++` path. */
function pathOf(raw: string): string {
  const path = raw.split("\t")[0] ?? raw;
  return path === NULL ? NULL : path.replace(/^[ab]\//, "");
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
  else if (line.startsWith("rename from ")) h.renameFrom = line.slice(12);
  else if (line.startsWith("rename to ")) h.renameTo = line.slice(10);
  else if (line.startsWith("copy from ")) h.copyFrom = line.slice(10);
  else if (line.startsWith("copy to ")) h.copyTo = line.slice(8);
  else if (line.startsWith("--- ")) h.oldPath = pathOf(line.slice(4));
  else if (line.startsWith("+++ ")) h.newPath = pathOf(line.slice(4));
  else if (line.startsWith("Binary files ") || line === "GIT binary patch") h.binary = true;
  else return OTHER_HEADER.test(line);
  return true;
}

/** namesOf reads the path from `a/X b/X`, which a block with no `---` and `+++` lines (a mode change) only has. */
function namesOf(names: string): string | undefined {
  if (names.length % 2 === 0) return undefined;
  const middle = (names.length - 1) / 2;
  const left = names.slice(0, middle);
  const right = names.slice(middle + 1);
  if (names[middle] !== " " || !left.startsWith("a/") || !right.startsWith("b/")) return undefined;
  return left.slice(2) === right.slice(2) ? left.slice(2) : undefined;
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
  const same = namesOf(names);
  const change = changeOf(h, lines.length > 0);
  const oldPath = change === "added" ? NULL : (h.renameFrom ?? h.copyFrom ?? h.oldPath ?? same);
  const newPath = change === "deleted" ? NULL : (h.renameTo ?? h.copyTo ?? h.newPath ?? same);
  if (oldPath === undefined || newPath === undefined) return undefined;
  const present = h.newMode ?? h.indexMode ?? modes[newPath];
  const oldMode = change === "added" ? "" : (h.deleted ?? h.oldMode ?? h.indexMode ?? present);
  const newMode = change === "deleted" ? "" : (h.added ?? h.newMode ?? present);
  return { oldPath, newPath, change, oldMode, newMode, binary: h.binary, lines };
}

/** parseBlock parses the lines of one block, after its `diff --git` line. */
function parseBlock(names: string, rows: string[], modes: Record<string, string>): DiffBlock | undefined {
  const header: Header = { binary: false };
  const lines: HunkLine[] = [];
  let inHunks = false;
  for (const row of rows) {
    if (!inHunks && headerLine(header, row.endsWith("\r") ? row.slice(0, -1) : row)) continue;
    if (row.startsWith("@@")) {
      inHunks = true;
      lines.push({ boundary: true });
    } else if (inHunks && /^[ +\-\\]/.test(row)) lines.push({ text: row });
    else return undefined;
  }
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
