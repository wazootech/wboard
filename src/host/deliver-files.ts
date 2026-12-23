import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, type BigIntStats } from "node:fs";
import { join } from "node:path";
import { LINK_IN_WORK, TOO_LARGE, UNSUPPORTED_FILE } from "@/core/scm/host-failures.ts";
import { PlanError } from "@/host/plan.ts";

/**
 * Which of a worktree's files a host commits, by name and on disk (#399). A file is read from a handle that is checked
 * after it was opened, so what is committed is what was checked, whatever a link does in between.
 */

/** FILE_MAX is the largest file delivered: a larger one is rarely meant, and stays in the history once pushed. */
export const FILE_MAX = 10 * 1024 * 1024;

/** FILES_MAX is the most files one delivery may change. */
export const FILES_MAX = 1000;

// Names that hold secrets by custom, matched against the whole path.
const SECRET =
  /(^|\/)(\.env(\..*)?|\.envrc|\.npmrc|\.pypirc|\.netrc|_netrc|\.git-credentials|\.dev\.vars|\.aws\/credentials|\.docker\/config\.json|(credentials|secrets)\.json|service-account[^/]*\.json|id_(rsa|dsa|ecdsa|ed25519)|[^/]*\.(pem|key|p8|pfx|p12|jks|keystore|tfvars|tfstate)|[^/]*\.tfstate\.[^/]*)$/i;
const SAMPLE = /(example|sample|template|\.dist$)/i;

/** isSecret says whether a path is named like a file that holds a secret, and not like a sample of one. */
export const isSecret = (path: string): boolean => SECRET.test(path) && !SAMPLE.test(path.split("/").at(-1) ?? "");

// Windows reads these as devices, or drops their last character, so they cannot be checked out there.
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$|[. ]$/i;

/** checkName refuses a path that not every computer can hold. */
export function checkName(path: string): void {
  if (path.split("/").some((part) => RESERVED.test(part)))
    throw new PlanError(`${path} has a name Windows cannot hold`, UNSUPPORTED_FILE);
}

/** stat follows no link: each folder above the file must be a real folder. Nothing where nothing is. */
export function statWork(worktree: string, path: string): BigIntStats | undefined {
  const parts = path.split("/");
  let at = worktree;
  let found: BigIntStats | undefined;
  for (const [i, part] of parts.entries()) {
    at = join(at, part);
    found = lstatSync(at, { bigint: true, throwIfNoEntry: false });
    if (!found) return undefined;
    // Windows junctions report as links too.
    if (found.isSymbolicLink()) throw new PlanError(`${path} is a link, or is reached through one`, LINK_IN_WORK);
    if (i < parts.length - 1 && !found.isDirectory()) return undefined;
  }
  return found;
}

/** WorkFile is a file's content as it is committed from. */
export interface WorkFile {
  bytes: Buffer;
  executable: boolean;
}

/** readWorkFile reads a plain file of the worktree that nothing else names. `open` is replaced in tests. */
export function readWorkFile(worktree: string, path: string, open = openSync): WorkFile {
  checkName(path);
  const plain = (found: BigIntStats | undefined): BigIntStats => {
    if (!found?.isFile()) throw new PlanError(`${path} is not a plain file`, UNSUPPORTED_FILE);
    if (found.nlink > 1n) throw new PlanError(`${path} is a hard link`, LINK_IN_WORK);
    if (found.size > BigInt(FILE_MAX)) throw new PlanError(`${path} is ${found.size} bytes`, TOO_LARGE);
    return found;
  };
  plain(statWork(worktree, path));
  const handle = open(join(worktree, path), constants.O_RDONLY);
  try {
    const opened = plain(fstatSync(handle, { bigint: true }));
    // The path is walked again: a link put there while the file was opened names another file than the one now there.
    const there = statWork(worktree, path);
    if (there?.ino !== opened.ino || there.dev !== opened.dev)
      throw new PlanError(`${path} changed while it was read`, LINK_IN_WORK);
    const bytes = readFileSync(handle);
    if (bytes.length > FILE_MAX) throw new PlanError(`${path} grew while it was read`, TOO_LARGE);
    return { bytes, executable: (opened.mode & 0o111n) !== 0n };
  } finally {
    closeSync(handle);
  }
}
