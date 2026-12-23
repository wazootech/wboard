import { parseTask } from "@/backend/managed-agents-map.ts";
import type { NoteRepository } from "@/hosted/note-repository.ts";
import type { BindingRef, RepoId } from "@/core/scm/types.ts";

/** PREVIEW_READ_MS is how long previews reuse one repository read. */
export const PREVIEW_READ_MS = 30_000;

// Kept per Worker isolate, so it saves reads and promises nothing. Only what a read gave is kept, never a read in
// flight: on Workers a request can't wait on another request's promise.
const reads = new Map<string, { at: number; repo: RepoId; provider?: BindingRef }>();

/**
 * previewNoter gives previews one repository read per person and repository for PREVIEW_READ_MS, so a board of cards
 * does not read GitHub for each; cards asking before the first read is back each read for themselves. A Start never
 * uses it: its read is always its own. A read that gave nothing is not kept. `who` names the org and the person.
 */
export function previewNoter(note: NoteRepository, who: string, now: () => number = Date.now): NoteRepository {
  return async (task, seen) => {
    const ref = parseTask(task);
    if (!ref) return note(task, seen);
    const key = JSON.stringify([who, ref.owner, ref.repo]);
    for (const [old, kept] of reads) if (now() - kept.at >= PREVIEW_READ_MS) reads.delete(old);
    const kept = reads.get(key);
    // The provider's ID goes with it: a factory with repository references is refused without it.
    if (kept) return (kept.provider && seen?.(kept.provider), kept.repo);
    const at = now();
    let provider: BindingRef | undefined;
    const repo = await note(task, (found) => ((provider = found), seen?.(found)));
    if (repo) reads.set(key, { at, repo, provider });
    return repo;
  };
}
