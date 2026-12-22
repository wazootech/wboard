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
  /** renamedTo is the new path a rename or a copy gives, which a pure one never gives a mode for. */
  renamedTo?: string;
}

const START = "diff --git ";
const MODE = /^(?:new file mode|deleted file mode|old mode|new mode) ([0-7]{6})$/;
const RENAMED_TO = /^(?:rename|copy) to (.+)$/;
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
      const renamedTo = RENAMED_TO.exec(line)?.[1];
      if (renamedTo) header.renamedTo = renamedTo;
    }
  }
  return files;
}

/** modeless lists the files whose header gives no mode, such as a pure rename. */
export function modeless(diff: string): DiffFile[] {
  return diffFiles(diff).filter((file) => file.modes.length === 0);
}

/** movedTo lists the new paths of the renames and copies whose header gives no mode, so the head tree must give it. */
export function movedTo(diff: string): string[] {
  return modeless(diff).flatMap((file) => (file.renamedTo === undefined ? [] : [file.renamedTo]));
}

/**
 * modeProblem says why a diff cannot merge without a person, or undefined when it lists exactly `count` files and each
 * is a plain file or an executable. A file whose header gives no mode, such as a pure rename, takes its mode from
 * `headModes`, the head tree's modes by path; without one its mode is unknown.
 */
export function modeProblem(diff: string, count: number, headModes: Record<string, string> = {}): string | undefined {
  const files = diffFiles(diff);
  if (files.length !== count) return "the diff does not list every changed file";
  const modesOf = (file: DiffFile) => {
    if (file.modes.length > 0) return file.modes;
    const mode = file.renamedTo === undefined ? undefined : headModes[file.renamedTo];
    return mode === undefined ? [] : [mode];
  };
  const unknown = files.find((file) => modesOf(file).length === 0);
  if (unknown) return `the file mode of ${unknown.names.slice(0, 120)} is unknown`;
  const odd = files.find((file) => modesOf(file).some((mode) => !REGULAR_MODES.includes(mode)));
  return odd ? `${odd.names.slice(0, 120)} is a symlink or a submodule` : undefined;
}
