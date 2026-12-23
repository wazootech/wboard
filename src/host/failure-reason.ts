import { resultObject } from "@/host/headless.ts";
import { loggable } from "@/host/stderr.ts";

/** REASON_CHARS is the most characters of a harness's own error the host log keeps. */
export const REASON_CHARS = 200;

// Key, token and password shapes, and any long unbroken run of letters and digits, which may be one.
const SECRET =
  /\b(?:sk-|gh[pousr]_|github_pat_|xox[a-z]-)[\w-]+|\bA[KS]IA[0-9A-Z]{16}\b|\bBearer\s+\S+|(?<=\/\/)[^\s/@]+:[^\s/@]+(?=@)|(?<=[Pp]assword=)[^\s&;]+|[\w+=-]{32,}/g;

/**
 * failureReason is one line saying why Claude Code's JSON output reports an error: its error subtype and the first line
 * of its error text. Output that reports no error gives nothing, so a model's final message is never logged.
 */
export function failureReason(stdout: string): string | undefined {
  const result = resultObject(stdout);
  if (!result) return undefined;
  const subtype = typeof result.subtype === "string" && result.subtype.startsWith("error") ? result.subtype : "";
  if (!subtype && result.is_error !== true) return undefined;
  const errors: unknown = Array.isArray(result.errors) ? result.errors[0] : undefined;
  const said = [result.is_error === true ? result.result : undefined, errors].find((t) => typeof t === "string" && t);
  const line = String(said ?? "")
    .trim()
    .split(/[\r\n\u2028\u2029]/)[0]!
    .replace(SECRET, "[redacted]")
    .slice(0, REASON_CHARS);
  return loggable([subtype, line].filter(Boolean).join(": ")) || undefined;
}

/** SPOILED is why a run fails when its output should be JSON and is not. */
export const SPOILED = "the harness's output looks like JSON but is cut off or mixed with other output";

const parse = (text: string): { value: unknown } | undefined => {
  try {
    return { value: JSON.parse(text) };
  } catch {
    return undefined;
  }
};

/**
 * isSpoiled is true for output that starts like JSON, or holds a line starting like Claude Code's result, and does not
 * parse. One JSON value on every line is whole too, unless lines follow a result.
 */
export function isSpoiled(stdout: string): boolean {
  const text = stdout.trim();
  if (!/^(?:\{\s*"|\[\s*\{)|\n\{"type":"result"/.test(text) || parse(text)) return false;
  const lines = text.split("\n").filter((line) => line.trim() !== "");
  const values = lines.map((line) => parse(line)?.value as { type?: unknown } | undefined);
  const result = values.findIndex((value) => value?.type === "result");
  return values.includes(undefined) || (result >= 0 && result < values.length - 1);
}
