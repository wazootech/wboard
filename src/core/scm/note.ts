import { redact } from "@/agent/reason.ts";
import { isOurs, isTransient, Said, TransientError } from "@/core/scm/transient.ts";

// A failure passes several handlers on its way out, and is logged by the first.
const logged = new WeakSet<object>();

/** note logs a failure once, without credentials, and returns what it says of itself. */
export function note(error: unknown): string {
  // No stack: it names this machine's paths, and a log line should read the same everywhere.
  const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  const object = typeof error === "object" && error !== null ? error : undefined;
  if (!object || !logged.has(object)) console.error("wboard:", redact(detail));
  if (object) logged.add(object);
  return detail;
}

/** GITHUB_UNREAD is what is said of a GitHub read that failed with text wboard did not write. */
export const GITHUB_UNREAD = "GitHub could not be reached or read; try again shortly";

/** githubWords is what may be said of a failed GitHub read: wboard's own message, or else one that names GitHub. */
export function githubWords(error: unknown): string {
  if (isOurs(error)) return error.message;
  note(error);
  return GITHUB_UNREAD;
}

/**
 * fromGitHub is a failed GitHub call as an error wboard may show: its own as it is, any other in wboard's words, and
 * still worth retrying when it was.
 */
export function fromGitHub(error: unknown): Error {
  if (isOurs(error)) return error;
  const words = githubWords(error);
  return isTransient(error) ? new TransientError(words, { cause: error }) : new Said(words, { cause: error });
}
