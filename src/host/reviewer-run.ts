import type { ReviewCheckout } from "@/host/review-clone.ts";
import type { RunDeps } from "@/host/run.ts";
import type { HostStatus, RunMessage } from "@/presence/run-wire.ts";

/** What only a reviewer's run on a host needs: waiting for the server before it launches, and removing its clone. */

/** UNCONFIRMED is why a reviewer is not launched when the server never answered for it. */
export const UNCONFIRMED = "the server never answered that the review is still wanted";

/** readying reports a run as running while it is prepared; a reviewer says it has not launched (#388). */
export function readying({ id, role }: RunMessage, deps: RunDeps): () => void {
  const preparing = role.kind === "reviewer" && { preparing: true };
  return () => deps.report({ type: "status", id, state: "running", ...preparing });
}

/**
 * unanswered holds a reviewer until the server answered for it, however long it is disconnected, so a review that ended
 * is not launched. It returns the run's end when the server never answered.
 */
export async function unanswered(message: RunMessage, deps: RunDeps): Promise<HostStatus | undefined> {
  const { id, role } = message;
  if (role.kind !== "reviewer" || !deps.confirm) return undefined;
  if (await deps.confirm({ type: "status", id, state: "running", preparing: true })) return undefined;
  deps.stopped?.delete(id);
  deps.log(`${id}: ${UNCONFIRMED}; not launching it`);
  return { type: "status", id, state: "ended", reason: UNCONFIRMED, failed: true, preparing: true };
}

/** discard removes a reviewer's clone; one that cannot be removed now is removed before the next review. */
export function discard(id: string, clone: ReviewCheckout | undefined, log: RunDeps["log"]): void {
  try {
    clone?.remove();
  } catch (error) {
    log(`${id}: could not remove the reviewer's clone: ${(error as Error).message}`);
  }
}
