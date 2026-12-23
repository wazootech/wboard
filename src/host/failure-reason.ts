import { resultObject } from "@/host/headless.ts";
import { loggable } from "@/host/stderr.ts";

/** REASON_CHARS is the most characters of a harness's own error the host log keeps. */
export const REASON_CHARS = 200;

// Key and token shapes, and any long unbroken run of letters and digits, which may be one.
const SECRET = /\b(?:sk-|gh[pousr]_|github_pat_)[\w-]+|\bBearer\s+\S+|[\w+=-]{32,}/g;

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
