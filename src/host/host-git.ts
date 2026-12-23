import { spawnSync } from "node:child_process";

/** GitRan is a finished git command: its exit code and both outputs. */
export interface GitRan {
  code: number;
  stdout: string;
  stderr: string;
}

/**
 * hostGit runs the host's own git with an argument array and keeps its output, which `Exec` does not. `input` goes to
 * stdin, and `env` is added to the host's environment.
 */
export function hostGit(args: string[], options: { input?: string; env?: Record<string, string> } = {}): GitRan {
  const result = spawnSync("git", args, {
    input: options.input,
    env: { ...process.env, ...options.env },
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: Infinity,
  });
  return {
    code: result.status ?? 1,
    stdout: result.stdout ?? "",
    stderr: result.stderr || result.error?.message || "",
  };
}
