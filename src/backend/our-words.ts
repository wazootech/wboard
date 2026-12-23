import Anthropic from "@anthropic-ai/sdk";
import { note } from "@/core/scm/note.ts";
import { isOurs } from "@/core/scm/transient.ts";

/** INSIDE is what a card says of a failure inside wboard, whose own text stays in the log. */
export const INSIDE = "wboard hit an internal error; try again, or ask an org owner to check its log";

/** ANTHROPIC is wboard's wording for each status: the API's own text can name the organization. */
const ANTHROPIC: Record<number, string> = {
  400: "Anthropic refused the request; an org owner can check the account's credit and the model",
  401: "Anthropic refused the API key; ask an org owner to check it",
  402: "Anthropic refused for billing; ask an org owner to check the account",
  403: "Anthropic refused access; ask an org owner to check the API key and the model",
  404: "Anthropic has no such model or run; pick another model or start again",
  413: "Anthropic refused the request as too large",
  429: "Anthropic's rate limit was reached; try again in a few minutes",
};

function anthropicWords({ status, message }: InstanceType<typeof Anthropic.APIError>): string {
  // A failed connection has no status.
  if (status === undefined) return "Anthropic could not be reached; try again in a few minutes";
  if (/usage limits?/i.test(message)) {
    const reset = /regain access on (\d{4}-\d{2}-\d{2})/.exec(message)?.[1];
    const until = reset ? ` until ${reset}` : "";
    return `Anthropic's usage limit is reached${until}; an org owner can raise it (HTTP ${status})`;
  }
  const words = ANTHROPIC[status] ?? (status >= 500 ? "Anthropic is having trouble; try again in a few minutes" : "");
  return `${words || "Anthropic refused the request"} (HTTP ${status})`;
}

/** outside words a failure to reach a service or read its answer, which a person can act on by trying again. */
function outside(detail: string): string | undefined {
  if (/timed out|TimeoutError|fetch failed|network/i.test(detail)) return "a service did not answer; try again shortly";
  if (detail.startsWith("SyntaxError")) return "a service's answer could not be read; try again shortly";
  return undefined;
}

/**
 * ourWords is what a card may say of a failure: its message when wboard wrote it, wboard's wording when Anthropic's API
 * failed, else `short`. Anything but wboard's own message is logged.
 */
export function ourWords(error: unknown, short: string): string {
  if (isOurs(error)) return error.message;
  const detail = note(error);
  if (error instanceof Anthropic.APIError) return anthropicWords(error);
  return outside(detail) ?? short;
}
