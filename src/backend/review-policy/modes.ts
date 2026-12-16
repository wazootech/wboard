/**
 * File modes in a pull request's diff (#158). A symlink (`120000`) or a submodule (`160000`) can point a merge at code
 * the gate never matched, so only plain files (`100644`) and executables (`100755`) may merge without a person.
 */

/** REGULAR_MODES are the file modes that may merge without a person. */
export const REGULAR_MODES: readonly string[] = ["100644", "100755"];

/** DiffFile is one file's header in a git diff: its `diff --git` names and every mode its header gives. */
export interface DiffFile {
  names: string;
  modes: string[];
}

const START = "diff --git ";
const MODE = /^(?:new file mode|deleted file mode|old mode|new mode) ([0-7]{6})$/;
const INDEX = /^index [0-9a-f]+\.\.[0-9a-f]+(?: ([0-7]{6}))?$/;
/** HEADER_END is the first line past a file's header. Every content line starts with a space, `+`, `-` or `\`. */
const HEADER_END = /^(?:@@|--- |\+\+\+ |Binary files )/;

/** diffFiles reads each file's header from a git diff. */
export function diffFiles(diff: string): DiffFile[] {
  const files: DiffFile[] = [];
  let header: DiffFile | undefined;
  for (const raw of diff.split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (line.startsWith(START)) {
      header = { names: line.slice(START.length), modes: [] };
      files.push(header);
    } else if (header && HEADER_END.test(line)) header = undefined;
    else if (header) {
      const mode = MODE.exec(line)?.[1] ?? INDEX.exec(line)?.[1];
      if (mode) header.modes.push(mode);
    }
  }
  return files;
}

/**
 * modeProblem says why a diff needs a person, or undefined when it lists exactly `count` files and each is a plain
 * file or an executable. A file whose header gives no mode, such as a pure rename, needs a person too: its mode is
 * unknown.
 */
export function modeProblem(diff: string, count: number): string | undefined {
  const files = diffFiles(diff);
  if (files.length !== count) return "the diff does not list every changed file";
  const unknown = files.find((file) => file.modes.length === 0);
  if (unknown) return `the file mode of ${unknown.names.slice(0, 120)} is unknown`;
  const odd = files.find((file) => file.modes.some((mode) => !REGULAR_MODES.includes(mode)));
  return odd ? `${odd.names.slice(0, 120)} is a symlink or a submodule` : undefined;
}
