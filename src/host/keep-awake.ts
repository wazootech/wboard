import { type ChildProcess } from "node:child_process";
import { start, type StartOptions } from "@/core/proc/spawn.ts";

/**
 * Keeps the computer from idle sleep while a host run is live (#432). Each helper also ends itself when the host is
 * gone, however it went, so nothing keeps the computer awake after it.
 */

/** AwakeDeps is what the helper is started with, replaceable in tests. */
export interface AwakeDeps {
  platform?: NodeJS.Platform;
  /** pid is the host's process ID, which the Windows helper watches. */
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
 * awakeCommand is the program that keeps this platform awake, or undefined where there is none. On macOS and Linux,
 * `cat` holds it until its stdin closes, which the system does when the host exits, even before the helper started.
 */
export function awakeCommand(platform: NodeJS.Platform, pid: number): string[] | undefined {
  if (platform === "darwin") return ["caffeinate", "-i", "cat"];
  if (platform === "win32") return ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", windowsScript(pid)];
  if (platform === "linux") {
    const why = "--why=a wboard run is live";
    return ["systemd-inhibit", "--what=idle:sleep", "--who=wboard", why, "--mode=block", "cat"];
  }
  return undefined;
}

/**
 * keepingAwake wraps `handle`, which handles one run from its preparation on, so one helper lives from the first live
 * run to the end of the last. It never fails or delays a run. A failed helper is tried again at the next first run; a
 * failure is logged once until a helper has worked again.
 */
export function keepingAwake<A extends unknown[], R>(
  handle: (...args: A) => Promise<R>,
  log: (line: string) => void,
  deps: AwakeDeps = {},
): (...args: A) => Promise<R> {
  const { platform = process.platform, pid = process.pid, start: launch = start } = deps;
  let live = 0;
  let release: (() => void) | undefined;
  let warned = false;
  const failed = (why: string) => {
    release = undefined;
    if (!warned) log(`could not keep the computer awake (${why}); it may sleep during runs`);
    warned = true;
  };
  const wake = () => {
    const argv = awakeCommand(platform, pid);
    if (!argv) return failed(`no tool for ${platform}`);
    try {
      const child = launch(argv, { stdio: [platform === "win32" ? "ignore" : "pipe", "ignore", "ignore"] });
      let released = false;
      const lost = (why: string) => {
        if (released) return;
        released = true;
        failed(why);
      };
      child.on("error", (error) => lost(error.message));
      child.on("exit", (code) => lost(`${argv[0]} exited with code ${code}`));
      child.stdin?.on("error", () => {}); // EPIPE: the helper ended first, which "exit" reports.
      release = () => {
        released = true;
        child.stdin?.end();
        child.kill();
        // After a failure, a helper is only known to have worked once it lasted to here.
        log(warned ? "kept the computer awake during the last runs" : "no longer keeping the computer awake");
        warned = false;
      };
      if (!warned) log("keeping the computer awake while runs are live");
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
    if (live++ === 0) wake();
    const running = handle(...args);
    void running.then(ended, ended);
    return running;
  };
}
