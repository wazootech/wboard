import { type ChildProcess, spawn, type SpawnOptions, spawnSync } from "node:child_process";
import { constants } from "node:os";
import { which } from "@/core/proc/which.ts";
import { resolveShim } from "@/core/proc/shim.ts";

/** NOT_FOUND is the exit code of a program that cannot be started, as in a shell. */
export const NOT_FOUND = 127;

/** StartOptions is what a started program may be given: a folder, an environment, and its streams. */
export type StartOptions = Pick<SpawnOptions, "cwd" | "env" | "stdio" | "detached" | "windowsHide">;

/** ProgramNotFound is thrown when a program is not on PATH, or cannot be started without a shell. */
export class ProgramNotFound extends Error {}

/**
 * resolveProgram turns an argument array into the full path of its program plus its arguments. An npm shim on Windows
 * becomes `node <script>`. It throws ProgramNotFound for a missing program, and for a `.cmd` or `.bat` it cannot
 * unwrap, since Node refuses those without a shell and a shell is never used.
 */
export function resolveProgram(argv: string[], env: Record<string, string | undefined> = process.env): string[] {
  const [program, ...rest] = resolveShim(argv);
  if (!program) throw new ProgramNotFound("no command given");
  const path = which(program, env);
  if (!path) throw new ProgramNotFound(`${program}: command not found`);
  if (/\.(cmd|bat)$/i.test(path)) throw new ProgramNotFound(`${path}: cannot be started without a shell`);
  return [path, ...rest];
}

/** start starts a program with an argument array, never through a shell. It throws ProgramNotFound if it is missing. */
export function start(argv: string[], options: StartOptions = {}): ChildProcess {
  const env = (options.env ?? process.env) as Record<string, string | undefined>;
  const [path, ...rest] = resolveProgram(argv, env);
  return spawn(path as string, rest, { windowsHide: true, ...options, shell: false });
}

/** ExitStatus is a child's exit code, with its signal when one ended it. */
export interface ExitStatus {
  code: number;
  signal?: string;
}

/** exitStatus resolves with a child's exit code and signal: the code is 128 plus the signal number after a signal. */
export function exitStatus(child: ChildProcess): Promise<ExitStatus> {
  return new Promise((resolve) => {
    // An 'error' after a successful start (a failed kill, say) is not a failed start; wait for 'close' then.
    child.once("error", () => {
      if (child.pid === undefined) resolve({ code: NOT_FOUND });
    });
    child.once("close", (code, signal) => {
      const number = signal ? constants.signals[signal as keyof typeof constants.signals] : 0;
      resolve({
        code: code ?? 128 + (number ?? 0),
        ...(signal && { signal: String(signal) }),
      });
    });
  });
}

/** exitCode resolves with a child's exit code: 128 plus the signal number after a signal, NOT_FOUND if it failed to start. */
export function exitCode(child: ChildProcess): Promise<number> {
  return exitStatus(child).then((status) => status.code);
}

/** Ran is what a finished program left: its exit code and stderr. */
export interface Ran {
  code: number;
  stderr: string;
}

/** OUTPUT_MS is how long outputSync waits. */
const OUTPUT_MS = 15_000;

/**
 * outputSync runs a program to completion and returns its stdout, or undefined when it cannot be started or takes too
 * long. Its exit code is not read: a program may answer and still exit with one.
 */
export function outputSync(argv: string[], options: Pick<StartOptions, "cwd" | "env"> = {}): string | undefined {
  try {
    const env = (options.env ?? process.env) as Record<string, string | undefined>;
    const [path, ...rest] = resolveProgram(argv, env);
    const result = spawnSync(path as string, rest, {
      ...options,
      stdio: ["ignore", "pipe", "ignore"],
      shell: false,
      windowsHide: true,
      encoding: "utf8",
      timeout: OUTPUT_MS,
    });
    return result.error ? undefined : result.stdout;
  } catch {
    return undefined;
  }
}

/** runSync runs a program to completion with an argument array and discards stdout. A missing program gives NOT_FOUND. */
export function runSync(argv: string[]): Ran {
  let resolved: string[];
  try {
    resolved = resolveProgram(argv);
  } catch (error) {
    return { code: NOT_FOUND, stderr: (error as Error).message };
  }
  const [path, ...rest] = resolved;
  const result = spawnSync(path as string, rest, {
    stdio: ["ignore", "ignore", "pipe"],
    shell: false,
    windowsHide: true,
    encoding: "utf8",
    maxBuffer: Infinity,
  });
  const stderr = (result.stderr ?? "").trim();
  return { code: result.status ?? 1, stderr: stderr || (result.error?.message ?? "") };
}
