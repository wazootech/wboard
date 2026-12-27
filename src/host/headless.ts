import { childEnv } from "@/host/launch.ts";
import { releaseOutput } from "@/host/output.ts";
import { stderrTail } from "@/host/stderr.ts";
import { exitStatus, runSync, start } from "@/core/proc/spawn.ts";

/** RunResult is what a headless run left: its exit status, stdout, and bounded stderr. */
export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
  signal?: string;
  /** heldOpen is true when output was still open after the program exited, so a process it started may live on. */
  heldOpen?: boolean;
}

/** Running is one headless run in progress: its exit status and output once it ends, and a way to end it early. */
export interface Running {
  /** pid is the program's process ID, when it started. */
  pid?: number;
  done: Promise<RunResult>;
  /** kill ends the run; `force` also ends a program that ignored being asked. */
  kill(force?: boolean): void;
  /** stop is a Stop for a run that stays held until it ends, so that a later Stop tries again. */
  stop?(): void;
  /** exited is true once the program has ended, while its last output may still be read. */
  exited?(): boolean;
  /** output is the stdout read so far. */
  output?(): string;
}

/**
 * RunProcess starts a program with an argument array, in a folder, with extra environment, and captures stdout and
 * the last lines of stderr. With `input`, it writes it to the program's stdin and closes it, as a prompt too long for
 * a command line goes.
 */
export type RunProcess = (argv: string[], cwd: string, env: Record<string, string>, input?: string) => Running;

/** killTree ends a run and, on Windows, every process it started, which killing the top process alone leaves running. */
function killTree(pid: number | undefined, kill: () => void): void {
  if (process.platform !== "win32" || pid === undefined) return kill();
  if (runSync(["taskkill", "/T", "/F", "/PID", String(pid)]).code !== 0) kill();
}

/** runProcess is the real RunProcess. Like a plain start, it never goes through a shell. */
export const runProcess: RunProcess = (argv, cwd, env, input) => {
  const child = start(argv, {
    cwd,
    env: childEnv(process.env, env),
    stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout?.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
  child.stderr?.setEncoding("utf8").on("data", (chunk: string) => (stderr = stderrTail(stderr + chunk)));
  const held = releaseOutput(child);
  child.on("error", () => {}); // A second failed kill must not end the host.
  child.stdin?.on("error", () => {}); // EPIPE: the program ended before reading its input.
  child.stdin?.end(input);
  const done = exitStatus(child).then(({ code, signal }) => {
    return { code, stdout, stderr, ...(signal && { signal }), ...(held() && { heldOpen: true }) };
  });
  const exited = () => child.exitCode !== null || child.signalCode !== null;
  return {
    pid: child.pid,
    done,
    exited,
    output: () => stdout,
    kill: (force) => killTree(child.pid, () => void child.kill(force ? "SIGKILL" : undefined)),
  };
};

/** ARGV_MAX is the most characters a role run's command line may hold; Windows refuses one past 32,767. */
export const ARGV_MAX = 30_000;

/** HEARTBEAT_MS is how often a host says a run still lives, so a brief disconnect never reads as 30 minutes silent. */
export const HEARTBEAT_MS = 5 * 60_000;

/** readOutput reads a run's stdout; Claude Code's adapter defines it (#396). */
export { readOutput } from "@/agent/claude-result.ts";
