/** STDERR_MAX is how many characters of a failed run's stderr the host keeps. */
export const STDERR_MAX = 4096;

/** STDERR_LINES is how many final stderr lines the host keeps. */
export const STDERR_LINES = 20;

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
