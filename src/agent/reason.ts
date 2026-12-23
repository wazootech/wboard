import { loggable } from "@/host/stderr.ts";

/** REASON_CHARS is the most characters of an agent's own error the host log keeps. */
export const REASON_CHARS = 200;

/** SPOILED is why a run fails when its output should be JSON and is not. */
export const SPOILED = "the harness's output looks like JSON but is cut off or mixed with other output";

// Key, token and password shapes, and any long unbroken run of letters and digits, which may be one.
const SECRET =
  /\b(?:sk-|gh[pousr]_|github_pat_|xox[a-z]-)[\w-]+|\bA[KS]IA[0-9A-Z]{16}\b|\bBearer\s+\S+|(?<=\/\/)[^\s/@]+:[^\s/@]+(?=@)|(?<=[Pp]assword=)[^\s&;]+|[\w+=-]{32,}/g;

/**
 * reasonLine makes one loggable line of an agent's error: its kind, then the first line of what it said, with secrets
 * hidden. Every adapter words its reason through it.
 */
export function reasonLine(kind: string, said: string): string | undefined {
  const line = said
    .trim()
    .split(/[\r\n\u2028\u2029]/)[0]!
    .replace(SECRET, "[redacted]")
    .slice(0, REASON_CHARS);
  return loggable([kind, line].filter(Boolean).join(": ")) || undefined;
}
