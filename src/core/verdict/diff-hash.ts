import { sha256Hex } from "@/core/log/hash.ts";
import { compareBytes, ownValue } from "@/core/verdict/bytes.ts";
import { type DiffBlock, parseDiff } from "@/core/verdict/diff-parse.ts";

/** PATCH_PREFIX is the version and algorithm prefix of a patch identity. */
export const PATCH_PREFIX = "wbdiff-v1:sha256:";

/** DiffInput is what GitHub gave for one pull request. */
export interface DiffInput {
  /** diff is GET /compare/{base}...{head} as a diff; undefined if GitHub refused it as too large. */
  diff: string | undefined;
  /** changedFiles is GitHub's count of changed files. */
  changedFiles: number;
  /** maxFiles is the most files the caller accepts; callers pass MAX_PATHS (300). */
  maxFiles: number;
  /**
   * binaryShas maps a new path to its GitHub blob sha; for a deleted binary file, key it by the old path. Null means
   * GitHub listed the file with none.
   */
  binaryShas: Record<string, string | null>;
  /** modes maps a new path to its head-tree mode, for a pure rename or copy whose header gives none. */
  modes?: Record<string, string>;
}

const TEXT = new TextEncoder();
const NOT_UTF8 = /\uFFFD|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** field writes a value as `<byte length>:<bytes>`, so no delimiter can collide. */
function field(value: string): string {
  return `${TEXT.encode(value).length}:${value}`;
}

/** recordOf is a block's canonical record, or undefined when a mode or a needed blob sha is missing. */
function recordOf(block: DiffBlock, binaryShas: Record<string, string | null>): string | undefined {
  if (block.oldMode === undefined || block.newMode === undefined) return undefined;
  const head = [block.oldPath, block.newPath, block.change, block.oldMode, block.newMode].map(field);
  const sha = ownValue(binaryShas, block.newPath === "/dev/null" ? block.oldPath : block.newPath);
  // The coverage hash sees an edit only by its blob sha, and hunk offsets are not in this record: without the sha, a
  // reviewed edit moved elsewhere in the file would read as the same patch over the same content.
  if (sha === null && block.change !== "deleted" && block.lines.length > 0) return undefined;
  if (block.binary) {
    return !sha ? undefined : field([...head, field("binary"), field(sha)].join(""));
  }
  const lines = block.lines.map((line) => field(line.boundary ? "@@" : `L${line.text}`));
  return field([...head, field("text"), ...lines].join(""));
}

/**
 * patchIdentityOf is the patch identity of a pull request: `wbdiff-v1:sha256:<hex>`, or undefined (no identity, which
 * never matches anything) when the diff is missing, too large, miscounted, or has a block with no mode, no binary sha,
 * hunks on a file listed without a sha, or no parse, or the diff is not valid UTF-8 (a decoded response holds U+FFFD or a lone surrogate, so the bytes are
 * lost and a person reviews it; a genuine U+FFFD goes to a person too). See ARCHITECTURE section 9 for the rule.
 *
 * Per `diff --git` block it records the old and new path (`/dev/null` for an add or delete), the change type, the old
 * and new mode, every hunk line byte-exact (`+`, `-` and context lines, with trailing CR and the no-newline marker), a
 * fixed boundary token between hunks, and for a binary file its blob sha. It leaves out the commit message, author,
 * times, the `diff --git` line, `index` lines (only their mode is read), similarity lines, `@@` offsets, and head and
 * base SHAs. Blocks are sorted bytewise by new path, then old path; every field is written as `<byte length>:<bytes>`
 * in UTF-8 and hashed with SHA-256.
 */
export function patchIdentityOf(input: DiffInput): string | undefined {
  if (input.diff === undefined || input.changedFiles > input.maxFiles || NOT_UTF8.test(input.diff)) return undefined;
  if (input.diff !== "" && !input.diff.endsWith("\n")) return undefined;
  const blocks = parseDiff(input.diff, input.modes);
  if (!blocks || blocks.length !== input.changedFiles) return undefined;
  blocks.sort((a, b) => compareBytes(a.newPath, b.newPath) || compareBytes(a.oldPath, b.oldPath));
  const records: string[] = [];
  for (const block of blocks) {
    const record = recordOf(block, input.binaryShas);
    if (record === undefined) return undefined;
    records.push(record);
  }
  return `${PATCH_PREFIX}${sha256Hex(records.join(""))}`;
}
