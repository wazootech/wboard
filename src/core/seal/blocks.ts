import type { ChangedFile } from "@/core/seal/source.ts";

/** blocksOf splits a unified diff into its per-file blocks, each starting at a `diff --git` line. */
const blocksOf = (diff: string): string[] => diff.split(/^(?=diff --git )/m).filter((b) => b.startsWith("diff --git "));

/** blockFor finds the diff block that changes `file`, by the new path on its header line. */
const blockFor = (blocks: string[], file: ChangedFile): string | undefined =>
  blocks.find((b) => (b.split("\n", 1)[0] ?? "").endsWith(` b/${file.filename}`));

const MODE = /^(index \S+ \d{6}|new file mode \d+|deleted file mode \d+|new mode \d+)\s*$/m;

/** isBinary is true when the file's diff block says it is binary. */
export function isBinary(diff: string, file: ChangedFile): boolean {
  const block = blockFor(blocksOf(diff), file);
  return block !== undefined && /^(Binary files .* differ|GIT binary patch)/m.test(block);
}

/** modeless lists the renamed or copied files whose diff block states no mode, so the head tree must give it. */
export function modeless(diff: string, files: ChangedFile[]): string[] {
  const blocks = blocksOf(diff);
  return files
    .filter((f) => f.previous_filename !== undefined)
    .filter((f) => {
      const block = blockFor(blocks, f);
      return block === undefined || !MODE.test(block);
    })
    .map((f) => f.filename);
}
