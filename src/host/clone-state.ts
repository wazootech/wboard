import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import { hostGit } from "@/host/host-git.ts";

/**
 * What a reviewer's clone held before the review, and what differs after it (#396). A review does not count when a
 * tracked file, HEAD, a branch, the staged entries or git's settings changed. New files do not count, since installing
 * and testing leave some behind. A known limit: a reviewer that edits a tracked file and undoes it before the end is
 * accepted. The reviewer may have written settings that make git run a program, so no git command here reads the
 * clone's `.git` folder: files are read directly, and git runs with the main checkout's settings.
 */

/** CloneState is a clone's commit and branches, git settings and hooks, staged entries, and tracked files. */
export interface CloneState {
  git: Map<string, string>;
  staged: string;
  files: Map<string, string>;
}

// The parts of `.git` that hold the commit, the branches, and what git would run. Logs and caches are not read.
const GIT_PARTS = ["HEAD", "packed-refs", "refs", "config", "hooks", "info"];

/** walk lists the files and links under `root`, except its own `.git`, never following a link. */
function walk(root: string, at: string, found: string[] = []): string[] {
  const path = join(root, at);
  if (at !== "" && !lstatSync(path).isDirectory()) return (found.push(at), found);
  for (const name of readdirSync(path))
    if (at !== "" || name !== ".git") walk(root, at ? `${at}/${name}` : name, found);
  return found;
}

function hashOf(path: string): string {
  if (lstatSync(path).isSymbolicLink()) return `link ${readlinkSync(path)}`;
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

const hashes = (root: string, paths: string[]) => new Map(paths.map((path) => [path, hashOf(join(root, path))]));

function staged(commonDir: string, cwd: string): string {
  const env = { GIT_INDEX_FILE: join(cwd, ".git", "index") };
  const ran = hostGit([`--git-dir=${commonDir}`, "ls-files", "--stage", "-z"], { env });
  if (ran.code !== 0) throw new Error(`could not read the staged files: ${ran.stderr.trim()}`);
  return ran.stdout;
}

function gitState(cwd: string): Map<string, string> {
  const dotGit = join(cwd, ".git");
  const parts = GIT_PARTS.filter((part) => existsSync(join(dotGit, part))).flatMap((part) => walk(dotGit, part));
  return hashes(dotGit, parts);
}

/** cloneState reads the state of the clone at `cwd`; `commonDir` is the main checkout's `.git` folder. */
export function cloneState(commonDir: string, cwd: string): CloneState {
  return { git: gitState(cwd), staged: staged(commonDir, cwd), files: hashes(cwd, walk(cwd, "")) };
}

const differs = (before: Map<string, string>, after: Map<string, string>): string[] =>
  [...new Set([...before.keys(), ...after.keys()])].filter((key) => before.get(key) !== after.get(key));

const BRANCHES = /^(HEAD|packed-refs|refs\/)/;

/** Changes is what differs in a clone: in plain words what makes the review not count, and the new files. */
export interface Changes {
  counted?: string;
  added: string[];
}

/** changesSince reads how the clone at `cwd` differs from `before`, which held its tracked files. */
export function changesSince(before: CloneState, commonDir: string, cwd: string): Changes {
  const git = differs(before.git, gitState(cwd));
  const now = walk(cwd, "");
  // A new file is not read: installing and testing may leave many large ones.
  const present = new Set(now);
  const files = [...before.files].filter(([path, hash]) => !present.has(path) || hashOf(join(cwd, path)) !== hash);
  const found = [
    git.some((key) => BRANCHES.test(key)) && "its commit or branches",
    git.some((key) => !BRANCHES.test(key)) && "its git settings or hooks",
    staged(commonDir, cwd) !== before.staged && "its staged files",
    files.length > 0 && `${files.length} tracked file(s), such as ${files[0]?.[0].slice(-60)}`,
  ].filter(Boolean);
  const added = now.filter((path) => !before.files.has(path));
  return { ...(found.length > 0 && { counted: found.join("; ") }), added };
}
