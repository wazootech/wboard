import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { hostGit } from "@/host/host-git.ts";

/**
 * What a reviewer's clone held before the review, and what differs after it (#396). The reviewer may have written
 * settings that make git run a program, so no git command here reads the clone's `.git` folder: files are read
 * directly, and git runs with the main checkout's settings.
 */

/** CloneState is a clone's commit and branches, git settings and hooks, staged entries, and work files. */
export interface CloneState {
  git: Map<string, string>;
  staged: string;
  files: Map<string, string>;
}

// The parts of `.git` that hold the commit, the branches, and what git would run. Logs and caches are not read.
const GIT_PARTS = ["HEAD", "packed-refs", "refs", "config", "hooks", "info", "shallow", "objects/info/alternates"];

/** walk lists the files and links under `root`, never following a link. Another repository inside is one entry. */
function walk(root: string, at: string, found: string[] = []): string[] {
  const path = join(root, at);
  if (at !== "" && !lstatSync(path).isDirectory()) return (found.push(at), found);
  const names = readdirSync(path);
  if (at !== "" && !at.startsWith(".git") && names.includes(".git")) return (found.push(`${at}/`), found);
  for (const name of names) if (at !== "" || name !== ".git") walk(root, at ? `${at}/${name}` : name, found);
  return found;
}

function hashOf(path: string): string {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink()) return `link ${readlinkSync(path)}`;
  if (stat.isDirectory()) return "folder";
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

/**
 * unignored keeps the new files the project's ignore rules do not cover, so what a build or a test run leaves behind
 * does not count. A new `.gitignore` counts unless its whole folder is already ignored: it could hide other files.
 */
function unignored(commonDir: string, cwd: string, added: string[]): string[] {
  if (added.length === 0) return [];
  // A folder is asked about without its slash: with one, its own ignore file would answer for it.
  const asked = added.map((path) => (basename(path) === ".gitignore" ? dirname(path) : path.replace(/\/$/, "")));
  const args = [
    `--git-dir=${commonDir}`,
    `--work-tree=${cwd}`,
    "-C",
    cwd,
    "check-ignore",
    "--no-index",
    "-z",
    "--stdin",
  ];
  const ran = hostGit(args, { input: asked.flatMap((path) => (path === "." ? [] : [`${path}\0`])).join("") });
  if (ran.code > 1) throw new Error(`could not read the ignore rules: ${ran.stderr.trim()}`);
  const ignored = new Set(ran.stdout.split("\0"));
  return added.filter((_, i) => !ignored.has(asked[i] as string));
}

const differs = (before: Map<string, string>, after: Map<string, string>): string[] =>
  [...new Set([...before.keys(), ...after.keys()])].filter((key) => before.get(key) !== after.get(key));

const BRANCHES = /^(HEAD|packed-refs|refs\/)/;

/** changesSince says in plain words what differs in the clone from `before`, or undefined when nothing does. */
export function changesSince(before: CloneState, commonDir: string, cwd: string): string | undefined {
  const git = differs(before.git, gitState(cwd));
  const now = walk(cwd, "");
  // A new file is not read here: a build or a test run may leave many large ones.
  const present = new Set(now);
  const kept = [...before.files].filter(([path, hash]) => !present.has(path) || hashOf(join(cwd, path)) !== hash);
  const added = now.filter((path) => !before.files.has(path));
  const files = [...kept.map(([path]) => path), ...unignored(commonDir, cwd, added)];
  const found = [
    git.some((key) => BRANCHES.test(key)) && "its commit or branches",
    git.some((key) => !BRANCHES.test(key)) && "its git settings or hooks",
    staged(commonDir, cwd) !== before.staged && "its staged files",
    files.length > 0 && `${files.length} file(s), such as ${files[0]?.slice(-60)}`,
  ].filter(Boolean);
  return found.length > 0 ? found.join("; ") : undefined;
}
