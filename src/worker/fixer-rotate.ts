import { parseTask } from "@/backend/managed-agents-map.ts";
import type { RunRecord } from "@/core/run.ts";
import type { SyncDeps } from "@/worker/cloud-sync.ts";
import { Said } from "@/core/scm/transient.ts";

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
export async function rotateFixer(deps: SyncDeps, record: RunRecord): Promise<boolean> {
  const expires = record.githubExpiresAt;
  if (!record.fixes || expires === undefined || expires - deps.now() > ROTATE_BEFORE_MS) return false;
  if (!deps.adapter.rotateGitHub || !record.nativeId) return false;
  const ref = parseTask(record.task);
  const repo = ref && (await deps.review?.directory.resolve(`${ref.owner}/${ref.repo}`));
  const result = repo && (await deps.review?.provider.write.access(repo, ["push_branch", "open_change"]));
  if (result && !result.ok && result.refusal === "unavailable") throw new Said(result.detail);
  if (!result?.ok || !result.value.expiresAt) return false;
  const { token, expiresAt } = result.value;
  await deps.adapter.rotateGitHub(record.nativeId, { token, expiresAt });
  await deps.internal.update(record.id, { githubExpiresAt: expiresAt });
  return true;
}
