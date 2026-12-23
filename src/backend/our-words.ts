import Anthropic from "@anthropic-ai/sdk";
import { Said } from "@/core/scm/transient.ts";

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

function anthropicWords(status: number): string {
  const words = ANTHROPIC[status] ?? (status >= 500 ? "Anthropic is having trouble; try again in a few minutes" : "");
  return `${words || "Anthropic refused the request"} (HTTP ${status})`;
}

/** outside words a failure to reach a service or read its answer, which a person can act on by trying again. */
function outside(detail: string): string | undefined {
  if (/timed out|TimeoutError|fetch failed|network/i.test(detail)) return "a service did not answer; try again shortly";
  if (detail.startsWith("SyntaxError")) return "a service's answer could not be read; try again shortly";
  return undefined;
}

/** SECRET matches credentials an error's text might carry, so a log line never holds one. */
const SECRET = /(sk-ant-|gh[a-z]_|github_pat_|bearer\s+)[\w.-]+/gi;

/**
 * ourWords is what a card may say of a failure: its message when wboard wrote it, wboard's wording for the status when
 * Anthropic's API answered with it, else `short`. Anything but wboard's own message is logged, without credentials.
 */
export function ourWords(error: unknown, short: string): string {
  if (error instanceof Said) return error.message;
  // No stack: it names this machine's paths, and a log line should read the same everywhere.
  const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  console.error("wboard:", detail.replace(SECRET, "$1[removed]"));
  if (error instanceof Anthropic.APIError) return error.status ? anthropicWords(error.status) : short;
  return outside(detail) ?? short;
}
