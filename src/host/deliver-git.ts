import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { exitCode, start } from "@/core/proc/spawn.ts";
import { COMMIT_FAILED } from "@/core/scm/host-failures.ts";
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
const KEPT_PATHS = ["core.precomposeunicode", "core.excludesfile"];

const INHERITED = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_COMMON_DIR"];

async function git(args: string[], cwd: string, env: Record<string, string>, input?: string): Promise<GitRan> {
  const parent = Object.entries(process.env).filter(([key]) => !INHERITED.includes(key));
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
  run(args: string[], input?: string, said?: string): Promise<string>;
  /** remote runs away from the worktree, for the commands that reach the remote. */
  remote(args: string[]): Promise<GitRan>;
  /** repo reads or moves refs in the main checkout, with no hooks. */
  repo(args: string[]): Promise<GitRan>;
  /** keepIndex gives the worktree the private index, so it shows a delivered commit as clean. */
  keepIndex(): void;
  remove(): void;
}

/** pushRemote is where the main checkout pushes to; it reads settings and runs nothing from them. */
export async function pushRemote({ commonDir }: OwnWorktree): Promise<string> {
  const ran = await git(["remote", "get-url", "--push", "origin"], commonDir, { GIT_DIR: commonDir });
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
  // With hooks in a folder that is not there, a relative `core.hooksPath` cannot reach the branch's own.
  const safe = ["-c", `core.hooksPath=${join(dir, "no-hooks")}`, "-c", "core.fsmonitor=false"];
  const main = (args: string[]) => git([...safe, ...args], dir, { GIT_DIR: commonDir });
  const env = { GIT_DIR: dotGit, GIT_OBJECT_DIRECTORY: join(commonDir, "objects") };
  const set = async (key: string) =>
    (await git([...safe, "config", "--get", key], dir, { GIT_DIR: adminDir, GIT_COMMON_DIR: commonDir })).stdout.trim();
  try {
    const made = await git(["init", "--quiet", "--template=", dir], dir, {});
    if (made.code !== 0) throw new PlanError(`could not prepare to commit: ${made.stderr}`, COMMIT_FAILED);
    copy(join(adminDir, "index"), index);
    copy(join(commonDir, "shallow"), join(dotGit, "shallow"));
    mkdirSync(join(dotGit, "info"), { recursive: true });
    for (const name of ["exclude", "attributes"]) copy(join(commonDir, "info", name), join(dotGit, "info", name));
    const kept = ["-c", "core.longpaths=true"];
    for (const key of [...KEPT, ...KEPT_PATHS]) {
      const value = await set(key);
      if (value) kept.push("-c", `${key}=${value}`);
    }
    const [name, email] = [await set("user.name"), await set("user.email")];
    const who = {
      ...(name && { GIT_AUTHOR_NAME: name, GIT_COMMITTER_NAME: name }),
      ...(email && { GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_EMAIL: email }),
    };
    const listed = await git(["config", "--name-only", "--get-regexp", "^filter\\."], dir, env);
    const flags = [...safe, ...kept, ...filtersOff(listed.stdout)];
    const tree = { ...env, ...who, GIT_WORK_TREE: worktree, GIT_INDEX_FILE: index };
    return {
      async run(args, input, said = COMMIT_FAILED) {
        const ran = await git([...flags, ...args], dir, tree, input);
        if (ran.code !== 0) throw new PlanError(`git ${args[0]} failed: ${ran.stderr.trim()}`, said);
        return ran.stdout;
      },
      remote: (args) => git([...flags, ...args], dir, env),
      repo: main,
      keepIndex: () => copy(index, join(adminDir, "index")),
      remove,
    };
  } catch (error) {
    remove();
    throw error;
  }
}
