import { quotedPrefix, tokenOf, unprefixed } from "@/core/verdict/diff-path.ts";

/** NULL is the path git writes for the missing side of an add or delete. */
export const NULL = "/dev/null";
const MODE_LINE = /^(new file mode|deleted file mode|old mode|new mode) ([0-7]{6})$/;
const INDEX_LINE = /^index ([0-9a-f]+)\.\.([0-9a-f]+)(?: ([0-7]{6}))?$/;
const SIMILARITY = /^similarity index (\d+)%$/;
const OTHER_HEADER = /^(?:index |similarity index |dissimilarity index )/;

/** Header is what a block's header lines gave. */
export interface Header {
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
  /** oldId and newId are the blob ids of the `index` line. */
  oldId?: string;
  newId?: string;
  /** similarity is the percentage of the `similarity index` line. */
  similarity?: number;
  binary: boolean;
  /** bad is set when a path could not be decoded. */
  bad?: boolean;
}

/** put sets a header field, and marks the header bad when the field was already set. */
function put<K extends keyof Header>(h: Header, key: K, value: Header[K]): void {
  if (h[key] !== undefined) h.bad = true;
  h[key] = value;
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
export function headerLine(h: Header, line: string): boolean {
  const mode = MODE_LINE.exec(line);
  if (mode) {
    const [, kind, value] = mode;
    if (kind === "new file mode") put(h, "added", value);
    else if (kind === "deleted file mode") put(h, "deleted", value);
    else if (kind === "old mode") put(h, "oldMode", value);
    else put(h, "newMode", value);
  } else if (INDEX_LINE.test(line)) {
    const m = INDEX_LINE.exec(line);
    put(h, "oldId", m?.[1]);
    put(h, "newId", m?.[2]);
    h.indexMode = m?.[3];
  } else if (SIMILARITY.test(line)) put(h, "similarity", Number(SIMILARITY.exec(line)?.[1]));
  else if (line.startsWith("rename from ")) put(h, "renameFrom", plainPath(h, line.slice(12)));
  else if (line.startsWith("rename to ")) put(h, "renameTo", plainPath(h, line.slice(10)));
  else if (line.startsWith("copy from ")) put(h, "copyFrom", plainPath(h, line.slice(10)));
  else if (line.startsWith("copy to ")) put(h, "copyTo", plainPath(h, line.slice(8)));
  else if (line.startsWith("--- ")) put(h, "oldPath", pathOf(h, line.slice(4)));
  else if (line.startsWith("+++ ")) put(h, "newPath", pathOf(h, line.slice(4)));
  else if (line.startsWith("Binary files ")) {
    h.bad ||= h.binary;
    h.binary = true;
  } else return OTHER_HEADER.test(line);
  return true;
}
