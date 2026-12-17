import { KIND_MAX } from "@/core/message.ts";
import { UNSAFE } from "@/core/message-text.ts";
import { BODY_MAX, type Outgoing } from "@/presence/messages.ts";

/** THREAD_MAX caps a message's thread, which every header line that names the message prints. */
export const THREAD_MAX = 200;

/** REPLY_MAX caps the ID a message replies to. */
export const REPLY_MAX = 200;

// After trimming and lower-casing, a kind is plain ASCII, so a look-alike (fullwidth, zero-width, Cyrillic) is refused.
const KIND = /^[a-z0-9_-]+$/;

/** normalizeKind is a kind as stored: trimmed and lower-cased. */
export const normalizeKind = (kind: string): string => kind.trim().toLowerCase();

/** lineError says why a header value is refused: longer than `max`, or holding a newline or control character. */
function lineError(name: string, value: string | undefined, max: number): string | undefined {
  if (value === undefined) return undefined;
  if (value.length > max) return `a message ${name} is at most ${max} characters`;
  if (UNSAFE.test(value)) return `a message ${name} may not hold newlines or control characters`;
  return undefined;
}

/**
 * fieldError says why a send's fields are refused, or undefined when they pass. The body may hold anything up to
 * BODY_MAX, as renderers fence it; every value printed on a header line is one plain line.
 */
export function fieldError(out: Outgoing): string | undefined {
  if (out.body.length > BODY_MAX) return `a message body is at most ${BODY_MAX} characters`;
  if (!out.body.isWellFormed()) return "a message body must be well-formed Unicode";
  const kind = normalizeKind(out.kind);
  if (kind.length > KIND_MAX) return `a message kind is at most ${KIND_MAX} characters`;
  if (!KIND.test(kind)) return "a message kind is letters a to z, digits, _ and - only";
  return (
    lineError("thread", out.thread, THREAD_MAX) ??
    lineError("reply-to ID", out.replyTo, REPLY_MAX) ??
    lineError("recipient", out.to.id, THREAD_MAX)
  );
}
