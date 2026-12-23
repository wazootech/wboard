import { type ChildProcess } from "node:child_process";
import { start, type StartOptions } from "@/core/proc/spawn.ts";
import type { RunProcess } from "@/host/headless.ts";

/**
 * Keeps the computer from idle sleep while a host run is live (#432). Each helper also ends itself when the host is
 * gone, however it went, so nothing keeps the computer awake after it.
 */

/** AwakeDeps is what the helper is started with, replaceable in tests. */
export interface AwakeDeps {
  platform?: NodeJS.Platform;
  /** pid is the host's process ID, which the macOS and Windows helpers watch. */
  pid?: number;
  start?: (argv: string[], options: StartOptions) => ChildProcess;
}

// SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED) lasts as long as the thread that set it, here the one
// waiting for the host to exit.
const windowsScript = (pid: number) =>
  [
    "$ErrorActionPreference = 'Stop'",
    `$power = Add-Type -Name Power -Namespace Wboard -PassThru -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint flags);'`,
    "if ($power::SetThreadExecutionState(2147483649) -eq 0) { exit 1 }",
    `Wait-Process -Id ${pid}`,
  ].join("; ");

/**
 * awakeCommand is the program that keeps this platform awake, or undefined where there is none. On Linux, `cat` holds
 * the inhibitor until its stdin closes, which the system does when the host exits.
 */
export function awakeCommand(platform: NodeJS.Platform, pid: number): string[] | undefined {
  if (platform === "darwin") return ["caffeinate", "-i", "-w", String(pid)];
  if (platform === "win32") return ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", windowsScript(pid)];
  if (platform === "linux") {
    const why = "--why=a wboard run is live";
    return ["systemd-inhibit", "--what=idle:sleep", "--who=wboard", why, "--mode=block", "cat"];
  }
  return undefined;
}

/**
 * keepingAwake wraps `run` so one helper lives from the first live run to the end of the last. It never fails or delays
 * a run: the first failure is logged, and the helper is not tried again.
 */
export function keepingAwake(run: RunProcess, log: (line: string) => void, deps: AwakeDeps = {}): RunProcess {
  const { platform = process.platform, pid = process.pid, start: launch = start } = deps;
  let live = 0;
  let release: (() => void) | undefined;
  let broken = false;
  const failed = (why: string) => {
    if (broken) return;
    broken = true;
    release = undefined;
    log(`could not keep the computer awake (${why}); it may sleep during runs`);
  };
  const wake = () => {
    if (broken) return;
    const argv = awakeCommand(platform, pid);
    if (!argv) return failed(`no tool for ${platform}`);
    try {
      const child = launch(argv, { stdio: [platform === "linux" ? "pipe" : "ignore", "ignore", "ignore"] });
      let released = false;
      child.on("error", (error) => void (released || failed(error.message)));
      child.on("exit", (code) => void (released || failed(`${argv[0]} exited with code ${code}`)));
      child.stdin?.on("error", () => {}); // EPIPE: the helper ended first, which "exit" reports.
      release = () => {
        released = true;
        child.stdin?.end();
        child.kill();
        log("no longer keeping the computer awake");
      };
      log("keeping the computer awake while runs are live");
    } catch (error) {
      failed(error instanceof Error ? error.message : String(error));
    }
  };
  const ended = () => {
    if (--live > 0) return;
    release?.();
    release = undefined;
  };
  return (...args) => {
    const running = run(...args);
    if (live++ === 0) wake();
    void running.done.then(ended, ended);
    return running;
  };
}
