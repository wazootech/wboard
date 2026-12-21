import type { ChildProcess } from "node:child_process";

/** STDERR_MAX is how many characters of a failed run's stderr the host keeps. */
export const STDERR_MAX = 4096;

/** STDERR_LINES is how many final stderr lines the host keeps. */
export const STDERR_LINES = 20;

/** STDERR_GRACE_MS is how long stderr may stay open after its program exits, to read what is still in the pipe. */
export const STDERR_GRACE_MS = 1000;

/** stderrTail keeps the final lines of stderr, bounded by both line count and size. */
export function stderrTail(text: string): string {
  // A final newline ends the last line and does not start another; it is kept so the next chunk starts a new line.
  const parts = text.endsWith("\n") ? STDERR_LINES + 1 : STDERR_LINES;
  return text.split("\n").slice(-parts).join("\n").slice(-STDERR_MAX);
}

/**
 * loggable makes a program's output safe to print: control, format and line separator characters are written as
 * `\u{..}`, so they cannot drive the terminal, and later lines are indented, so none reads as a log line of its own.
 */
export function loggable(text: string): string {
  return text
    .replaceAll("\r\n", "\n")
    .replace(/(?![\n\t])[\p{Cc}\p{Cf}\u2028\u2029]/gu, (char) => `\\u{${char.codePointAt(0)?.toString(16)}}`)
    .replaceAll("\n", "\n  ");
}

/**
 * releaseStderr closes a child's stderr if it is still open STDERR_GRACE_MS after the child exits. A process the child
 * started can inherit that pipe and outlive it, and the child's 'close' event waits for the pipe.
 */
export function releaseStderr(child: ChildProcess): void {
  child.once("exit", () => {
    const timer = setTimeout(() => child.stderr?.destroy(), STDERR_GRACE_MS);
    child.once("close", () => clearTimeout(timer));
  });
}
