import { loggable } from "@/host/stderr.ts";

/** REASON_CHARS is the most characters of an agent's own error the host log keeps. */
export const REASON_CHARS = 200;

/** SPOILED is why a run fails when its output should be JSON and is not. */
export const SPOILED = "the harness's output looks like JSON but is cut off or mixed with other output";

// Key, token and password shapes, and any long unbroken run of letters and digits, which may be one.
const SECRET =
  /\b(?:sk-|gh[pousr]_|github_pat_|xox[a-z]-)[\w-]+|\bA[KS]IA[0-9A-Z]{16}\b|\bBearer\s+\S+|(?<=\/\/)[^\s/@]+:[^\s/@]+(?=@)|(?<=[Pp]assword=)[^\s&;]+|[\w+=-]{32,}/g;

/** KIND_CHARS is the most characters of an error's kind, such as `error_max_turns`, the host log keeps. */
const KIND_CHARS = 60;

// A code of lower-case words, such as `error_max_structured_output_retries`, is long but is no secret.
const CODE = /^[a-z]+(?:_[a-z]+)+$/;

/** safeLine is the first line of `text`, with secrets hidden, cut to `most` characters. */
const safeLine = (text: string, most: number): string =>
  text
    .trim()
    .split(/[\r\n\u2028\u2029]/)[0]!
    .replace(SECRET, (found) => (CODE.test(found) ? found : "[redacted]"))
    .slice(0, most);

/** reasonLine makes one loggable line of an agent's error: its kind, then the first line of what it said. */
export function reasonLine(kind: string, said: string): string | undefined {
  const parts = [safeLine(kind, KIND_CHARS), safeLine(said, REASON_CHARS)];
  return loggable(parts.filter(Boolean).join(": ")) || undefined;
}

/**
 * hostReason is what the host log keeps of a reason an adapter gave. The host applies it to every adapter's reason, so
 * no adapter can log a secret or a long text by leaving this out.
 */
export const hostReason = (reason: string): string =>
  loggable(safeLine(reason, KIND_CHARS + ": ".length + REASON_CHARS));
