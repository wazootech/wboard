import { existsSync } from "node:fs";
import { PlanError, type Launch } from "@/host/plan.ts";
import { resolveShim } from "@/host/shim.ts";

/** Exec runs a program to completion with an argument array and returns its exit code and stderr. */
export type Exec = (argv: string[]) => { code: number; stderr: string };

/** Spawn starts a program detached, with an argument array, in a folder, with extra environment. */
export type Spawn = (argv: string[], cwd: string, env: Record<string, string>) => void;

/** execSync is the real Exec. */
export const execSync: Exec = (argv) => {
  const result = Bun.spawnSync(argv, { stdout: "ignore", stderr: "pipe" });
  return { code: result.exitCode ?? 1, stderr: result.stderr.toString().trim() };
};

// Variables that name the session the host itself was started from. A started session must not inherit them, or
// `wboard hook` would link its claim to that other session.
const PARENT_SESSION = ["CLAUDE_CODE_BRIDGE_SESSION_ID"];

/** childEnv is the environment a started session gets: the host's, minus its parent session's, plus `extra`. */
export function childEnv(
  parent: Record<string, string | undefined>,
  extra: Record<string, string>,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(parent)) {
    if (value !== undefined && !PARENT_SESSION.includes(key)) env[key] = value;
  }
  return { ...env, ...extra };
}

/** spawnDetached is the real Spawn. The child keeps running after the host exits. npm shims run without cmd.exe. */
export const spawnDetached: Spawn = (argv, cwd, env) => {
  const child = Bun.spawn(resolveShim(argv), {
    cwd,
    env: childEnv(process.env, env),
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
    detached: true,
  });
  child.unref();
};

/** ensureWorktree creates the launch's worktree and branch, or reuses them if they exist. */
export function ensureWorktree(
  launch: Pick<Launch, "repoDir" | "worktree" | "branch">,
  exec: Exec,
  exists: (path: string) => boolean = existsSync,
): void {
  if (exists(launch.worktree)) return;
  const git = ["git", "-C", launch.repoDir, "worktree", "add"];
  const fresh = exec([...git, launch.worktree, "-b", launch.branch]);
  if (fresh.code === 0) return;
  // The branch may exist from an earlier start; check it out instead.
  const reuse = exec([...git, launch.worktree, launch.branch]);
  if (reuse.code !== 0) throw new PlanError(`could not create the worktree: ${reuse.stderr || fresh.stderr}`);
}
