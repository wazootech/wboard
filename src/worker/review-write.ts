import type { ReviewAction } from "@/backend/review-policy/record.ts";
import type { Internal } from "@/worker/internal.ts";

/**
 * writeTwice sends the final write of a review's action, and once more if it failed. The write and its `gate_decided`
 * event commit together and only under the sync's claim, so a second send repeats nothing. Cloudflare says to retry
 * only idempotent requests, and never an `.overloaded` error
 * (https://developers.cloudflare.com/durable-objects/best-practices/error-handling/).
 */
export async function writeTwice(reviewer: string, write: () => Promise<unknown>): Promise<void> {
  try {
    await write();
  } catch (error) {
    if ((error as { overloaded?: unknown }).overloaded === true) throw error;
    const text = error instanceof Error ? error.message : String(error);
    console.warn("wboard act:", reviewer, `retrying the final write after: ${text}`);
    await write();
  }
}

/** writeFinal stores a finished action. A merge that relied on a waiver says so in its reason (#315). */
export function writeFinal(internal: Internal, reviewer: string, final: ReviewAction, waiver?: string): Promise<void> {
  const reason = `${final.reason}; evidence waived by ${waiver}`;
  const act = waiver && final.outcome === "merge" ? { ...final, waiverId: waiver, reason } : final;
  return writeTwice(reviewer, () => internal.update(reviewer, { act }));
}
