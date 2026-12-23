import Anthropic from "@anthropic-ai/sdk";
import { Said } from "@/core/scm/transient.ts";

/**
 * ourWords is what a card may say of a failure: its message when wboard wrote it or Anthropic's API answered with it,
 * else `short`, with the cause logged. A runtime's own text never reaches the page.
 */
export function ourWords(error: unknown, short: string): string {
  if (error instanceof Said) return error.message;
  console.error("wboard:", error);
  return error instanceof Anthropic.APIError && error.status ? error.message.slice(0, 300) : short;
}
