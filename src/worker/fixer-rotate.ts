import type { SessionRecord } from "@/core/session.ts";
import type { SyncDeps } from "@/worker/cloud-sync.ts";

/**
 * Keeping a fixer's GitHub token alive (#183). A fixer pushes with an App token that lasts an hour, and may run for two,
 * so each sync gives a live fixer a fresh token through the adapter's `rotateGitHub` once its own is near expiry.
 */

/** ROTATE_BEFORE_MS is how long before a fixer's token expires that wboard gives it a new one. */
export const ROTATE_BEFORE_MS = 15 * 60_000;

/**
 * rotateFixer gives a live fixer a fresh GitHub token when its token expires within ROTATE_BEFORE_MS, and records the
 * new expiry. A fixer without a known expiry, an adapter that cannot rotate, or a task outside the org is left alone. It
 * throws when minting or rotating fails, and the next sync tries again.
 */
export async function rotateFixer(deps: SyncDeps, record: SessionRecord): Promise<boolean> {
  const expires = record.githubExpiresAt;
  if (!record.fixes || expires === undefined || expires - deps.now() > ROTATE_BEFORE_MS) return false;
  if (!deps.adapter.rotateGitHub || !record.nativeId) return false;
  const access = await deps.review?.fix?.access(record.task);
  if (!access?.expiresAt) return false;
  await deps.adapter.rotateGitHub(record.nativeId, access);
  await deps.internal.update(record.id, { githubExpiresAt: access.expiresAt });
  return true;
}
