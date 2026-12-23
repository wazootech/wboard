import { GIT_FAILED } from "@/core/scm/host-failures.ts";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SESSION_ENV } from "@/agent/registry.ts";
import { PlanError, type Launch } from "@/host/plan.ts";
import { runSync, start } from "@/core/proc/spawn.ts";

/** Exec runs a program to completion with an argument array and returns its exit code and stderr. */
export type Exec = (argv: string[]) => { code: number; stderr: string };

/** Spawn starts a program detached, with an argument array, in a folder, with extra environment. */
export type Spawn = (argv: string[], cwd: string, env: Record<string, string>) => void;

/** execSync is the real Exec. */
export const execSync: Exec = runSync;

/**
 * childEnv is the environment a started session gets: the host's, plus `extra`, minus what names the session the host
 * itself was started from, or `wboard hook` would link the new claim to that other session.
 */
export function childEnv(
  parent: Record<string, string | undefined>,
  extra: Record<string, string>,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(parent)) {
    if (value !== undefined && !SESSION_ENV.includes(key)) env[key] = value;
  }
  return { ...env, ...extra };
}

/** spawnDetached is the real Spawn. The child keeps running after the host exits. npm shims run without cmd.exe. */
export const spawnDetached: Spawn = (argv, cwd, env) => {
  // windowsHide is off: a detached harness, such as Windows Terminal, exists to open a window.
  const child = start(argv, {
    cwd,
    env: childEnv(process.env, env),
    stdio: "ignore",
    detached: true,
    windowsHide: false,
  });
  child.on("error", () => {});
  child.unref();
  if (child.pid === undefined) throw new Error(`could not start ${argv[0]}`);
};

/**
 * ensureWorktree creates the launch's worktree and branch, or reuses them if they exist. A new branch starts from the
 * freshly fetched remote, never from the checkout's HEAD; a failed fetch refuses the run.
 */
export function ensureWorktree(
  launch: Pick<Launch, "repoDir" | "worktree" | "branch">,
  exec: Exec,
  exists: (path: string) => boolean = existsSync,
): void {
  if (exists(launch.worktree)) return;
  // A fresh, private, empty folder for core.hooksPath: nobody else can plant a hook in it.
  const noHooks = mkdtempSync(join(tmpdir(), "wboard-no-hooks-"));
  try {
    addWorktree(launch, exec, noHooks);
  } finally {
    rmSync(noHooks, { recursive: true, force: true });
  }
}

function addWorktree(launch: Pick<Launch, "repoDir" | "worktree" | "branch">, exec: Exec, noHooks: string): void {
  const git = ["git", "-C", launch.repoDir];
  // No hooks run on the host while a branch is checked out: with a relative `core.hooksPath`, an existing branch would
  // bring its own `post-checkout` (#547). The path is an empty private folder. Git LFS still checks files out,
  // since its smudge filter is not a hook.
  const add = [...git, "-c", `core.hooksPath=${noHooks}`, "worktree", "add"];
  const ref = (name: string) => exec([...git, "show-ref", "--verify", "--quiet", name]).code === 0;
  if (ref(`refs/heads/${launch.branch}`)) {
    // The branch exists from an earlier start; check it out instead.
    const reuse = exec([...add, launch.worktree, launch.branch]);
    if (reuse.code !== 0) throw new PlanError(`could not create the worktree: ${reuse.stderr}`, GIT_FAILED);
    return;
  }
  const fetch = exec([...git, "fetch", "--prune", "origin"]);
  if (fetch.code !== 0)
    throw new PlanError(`could not fetch origin, so no worktree was made: ${fetch.stderr}`, GIT_FAILED);
  let base = "origin/main";
  if (ref(`refs/remotes/origin/${launch.branch}`)) base = `origin/${launch.branch}`;
  else if (ref("refs/remotes/origin/HEAD")) base = "origin/HEAD";
  const fresh = exec([...add, "--no-track", launch.worktree, "-b", launch.branch, base]);
  if (fresh.code !== 0) throw new PlanError(`could not create the worktree: ${fresh.stderr}`, GIT_FAILED);
}
