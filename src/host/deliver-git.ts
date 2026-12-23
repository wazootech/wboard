import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, utimesSync } from "node:fs";
import { join, resolve } from "node:path";
import { exitCode, start } from "@/core/proc/spawn.ts";
import { COMMIT_FAILED } from "@/core/scm/host-failures.ts";
import { HOOKS, hooksOff } from "@/host/deliver-hooks.ts";
import type { OwnWorktree } from "@/host/deliver-worktree.ts";
import type { GitRan } from "@/host/host-git.ts";
import { releaseOutput } from "@/host/output.ts";
import { PlanError } from "@/host/plan.ts";

/**
 * The git a host delivers with (#399). It works in a git folder of its own that shares only the objects, so it reads
 * none of the repository's or the worktree's settings, which could name programs to run: hooks, filters, an fsmonitor,
 * an ssh command, a signing program, credential helpers. The person's global and system settings still apply.
 */

/** GIT_LIMIT_MS ends a git command that hangs, such as a push waiting on a prompt nobody sees. */
const GIT_LIMIT_MS = 5 * 60_000;

/** KEPT are the repository's settings that say how files are read and who commits. None names a program. */
const KEPT = ["core.autocrlf", "core.eol", "core.safecrlf", "core.filemode", "core.symlinks", "core.ignorecase"];
const KEPT_MORE = ["core.precomposeunicode"];

/** PASSED are the only `GIT_` variables the host's own environment hands on: how to reach and sign in to a remote. */
const PASSED =
  /^GIT_(SSH|SSH_COMMAND|SSH_VARIANT|ASKPASS|SSL_\w+|HTTP_\w+|CONFIG_(GLOBAL|SYSTEM|NOSYSTEM|COUNT|(KEY|VALUE)_\d+))$/;

async function git(args: string[], cwd: string, env: Record<string, string>, input?: string | Buffer): Promise<GitRan> {
  const parent = Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key) || PASSED.test(key.toUpperCase()));
  // Nothing waits for a person: a missing credential fails the push.
  const quiet = { GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" };
  const child = start(["git", ...args], { cwd, env: { ...Object.fromEntries(parent), ...quiet, ...env } });
  const out: Buffer[] = [];
  const err: Buffer[] = [];
  child.stdout?.on("data", (chunk: Buffer) => out.push(chunk));
  child.stderr?.on("data", (chunk: Buffer) => err.push(chunk));
  child.stdin?.on("error", () => {});
  child.stdin?.end(input ?? "");
  releaseOutput(child);
  const timer = setTimeout(() => child.kill(), GIT_LIMIT_MS);
  const code = await exitCode(child).finally(() => clearTimeout(timer));
  return { code, stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(err).toString("utf8") };
}

/** DeliveryGit runs git for one delivery. */
export interface DeliveryGit {
  /** run works on the worktree's files through a private index; it throws `said` when git fails. */
  run(args: string[], input?: string | Buffer, said?: string): Promise<string>;
  /** theirs reads a copy of the worktree's own index, to tell which files nobody has touched. */
  theirs(args: string[]): Promise<GitRan>;
  /** remote runs away from the worktree, for the commands that reach the remote. */
  remote(args: string[]): Promise<GitRan>;
  /** repo reads or moves refs in the main checkout, with no hooks. */
  repo(args: string[]): Promise<GitRan>;
  /**
   * keepIndex moves the worktree's own index to a delivered commit, so it shows as clean. What the index knew about
   * each file that stayed as it was is kept: its times, and whether git is to leave it alone.
   */
  keepIndex(commit: string): Promise<void>;
  remove(): void;
}

/** originUrl is where the main checkout pushes to or fetches from; it reads settings and runs nothing from them. */
export async function originUrl({ commonDir }: OwnWorktree, use: "push" | "fetch"): Promise<string> {
  const flags = use === "push" ? ["--push"] : [];
  const ran = await git(["remote", "get-url", ...flags, "origin"], commonDir, { GIT_DIR: commonDir });
  if (ran.code !== 0) throw new Error(`could not read origin: ${ran.stderr.trim()}`);
  return ran.stdout.trim();
}

/** copy keeps a file's times: git tells an unread change by comparing them with the index's own. */
function copy(from: string, to: string): void {
  if (!existsSync(from)) return;
  const { atime, mtime } = statSync(from);
  copyFileSync(from, to);
  utimesSync(to, atime, mtime);
}

/** filtersOff empties every clean and smudge filter the person has set up, so none runs on a model's files. */
function filtersOff(names: string): string[] {
  const filters = new Set(names.split("\n").flatMap((key) => /^filter\.(.+)\.\w+$/.exec(key.trim())?.[1] ?? []));
  return [...filters].flatMap((name) =>
    ["clean=", "smudge=", "process=", "required=false"].flatMap((set) => ["-c", `filter.${name}.${set}`]),
  );
}

/** deliveryGit makes the private git folder under the main checkout's `.git`, which the agent cannot write. */
export async function deliveryGit({ worktree, commonDir, adminDir }: OwnWorktree): Promise<DeliveryGit> {
  const parent = join(commonDir, "wboard", "deliver");
  mkdirSync(parent, { recursive: true });
  const dir = mkdtempSync(join(parent, "run-"));
  const remove = () => rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  const dotGit = join(dir, ".git");
  const index = join(dotGit, "index");
  const seen = join(dotGit, "theirs");
  // With hooks in a folder that is not there, a relative `core.hooksPath` cannot reach the branch's own.
  const off = ["-c", `core.hooksPath=${join(dir, "no-hooks")}`, "-c", "core.fsmonitor=false"];
  // An index split in two would leave the worktree's needing a file that is removed with this folder.
  const safe = [...off, "-c", "core.splitIndex=false"];
  let quiet: Record<string, string> = {};
  // Local commands run no hook that a setting names; the push alone keeps the person's own.
  const main = (args: string[]) => git([...safe, ...args], dir, { GIT_DIR: commonDir, ...quiet });
  const env = { GIT_DIR: dotGit, GIT_OBJECT_DIRECTORY: join(commonDir, "objects") };
  const set = async (key: string) =>
    (await git([...safe, "config", "--get", key], dir, { GIT_DIR: adminDir, GIT_COMMON_DIR: commonDir })).stdout.trim();
  try {
    const made = await git(["init", "--quiet", "--template=", dir], dir, {});
    if (made.code !== 0) throw new PlanError(`could not prepare to commit: ${made.stderr}`, COMMIT_FAILED);
    quiet = hooksOff((await main(HOOKS)).stdout);
    copy(join(adminDir, "index"), seen);
    for (const name of readdirSync(adminDir))
      if (name.startsWith("sharedindex.")) copy(join(adminDir, name), join(dotGit, name));
    copy(join(commonDir, "shallow"), join(dotGit, "shallow"));
    mkdirSync(join(dotGit, "info"), { recursive: true });
    for (const name of ["exclude", "attributes"]) copy(join(commonDir, "info", name), join(dotGit, "info", name));
    const kept = ["-c", "core.longpaths=true"];
    for (const key of [...KEPT, ...KEPT_MORE]) {
      const value = await set(key);
      if (value) kept.push("-c", `${key}=${value}`);
    }
    // A relative path is the worktree's, which git would not know from outside it.
    const excludes = await set("core.excludesfile");
    if (excludes)
      kept.push("-c", `core.excludesfile=${excludes.startsWith("~") ? excludes : resolve(worktree, excludes)}`);
    const [name, email] = [await set("user.name"), await set("user.email")];
    const who = {
      ...(name && { GIT_AUTHOR_NAME: name, GIT_COMMITTER_NAME: name }),
      ...(email && { GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_EMAIL: email }),
    };
    const listed = await git(["config", "--name-only", "--get-regexp", "^filter\\."], dir, env);
    const flags = [...safe, ...kept, ...filtersOff(listed.stdout)];
    const tree = { ...env, ...who, ...quiet, GIT_WORK_TREE: worktree, GIT_INDEX_FILE: index };
    return {
      async run(args, input, said = COMMIT_FAILED) {
        const ran = await git([...flags, ...args], dir, tree, input);
        if (ran.code !== 0) throw new PlanError(`git ${args[0]} failed: ${ran.stderr.trim()}`, said);
        return ran.stdout;
      },
      theirs: (args) => git([...flags, ...args], dir, { ...tree, GIT_INDEX_FILE: seen }),
      remote: (args) => git([...flags, ...args], dir, env),
      repo: main,
      async keepIndex(commit) {
        const theirs = { ...tree, GIT_INDEX_FILE: join(adminDir, "index") };
        const ran = await git([...flags, "read-tree", "--reset", commit], dir, theirs);
        if (ran.code !== 0) throw new PlanError(`could not update the index: ${ran.stderr.trim()}`, COMMIT_FAILED);
      },
      remove,
    };
  } catch (error) {
    remove();
    throw error;
  }
}
