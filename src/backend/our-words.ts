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
  409: "Anthropic refused the request as a conflict; try again in a minute",
  413: "Anthropic refused the request as too large; split the work into smaller pieces",
  422: "Anthropic could not accept the request; pick another model and start again",
  429: "Anthropic's rate limit was reached; try again in a few minutes",
};

/** anthropicWords is wboard's sentence for a failure of Anthropic's API, by its status and, for a usage limit, message. */
export function anthropicWords({ status, message }: { status?: number; message: string }): string {
  // A failed connection has no status.
  if (status === undefined) return "Anthropic could not be reached; try again in a few minutes";
  if (/usage limits?/i.test(message)) {
    const reset = /regain access on (\d{4}-\d{2}-\d{2})/.exec(message)?.[1];
    const until = reset ? ` until ${reset}` : "";
    return `Anthropic's usage limit is reached${until}; an org owner can raise it (HTTP ${status})`;
  }
  const words = ANTHROPIC[status] ?? (status >= 500 ? "Anthropic is having trouble; try again in a few minutes" : "");
  return `${words || "Anthropic refused the request; an org owner can check wboard's log"} (HTTP ${status})`;
}

/**
 * ourWords is what a card may say of a failure: its message when wboard wrote it, wboard's wording when Anthropic's API
 * failed, else `short`. Anything but wboard's own message is logged.
 */
export function ourWords(error: unknown, short: string): string {
  if (isOurs(error)) return error.message;
  note(error);
  // The service is named where the call is made (githubWords, Anthropic's error class), never from an error's words.
  return error instanceof Anthropic.APIError ? anthropicWords(error) : short;
}
