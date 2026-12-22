import { parseTask } from "@/backend/managed-agents-map.ts";
import type { NoteRepository } from "@/hosted/note-repository.ts";
import type { RepoId } from "@/core/scm/types.ts";

/** PREVIEW_READ_MS is how long previews share one repository read. */
export const PREVIEW_READ_MS = 30_000;

/** PREVIEW_WAIT_MS is the longest a preview waits for a read another request began. */
const PREVIEW_WAIT_MS = 6_000;

interface Shared {
  at: number;
  read: Promise<RepoId | undefined>;
}

// Kept per Worker isolate, so it saves reads and promises nothing.
const reads = new Map<string, Shared>();

const within = (read: Shared["read"], ms: number) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<undefined>((done) => (timer = setTimeout(() => done(undefined), ms)));
  return Promise.race([read, limit]).finally(() => clearTimeout(timer));
};

/**
 * previewNoter gives previews one repository read per person and repository for PREVIEW_READ_MS, so a board of cards
 * does not read GitHub for each. A Start never uses it: its read is always its own. A read that gave nothing is not
 * kept. `who` names the org and the person.
 */
export function previewNoter(
  note: NoteRepository,
  who: string,
  now: () => number = Date.now,
  waitMs = PREVIEW_WAIT_MS,
): NoteRepository {
  return (task) => {
    const ref = parseTask(task);
    if (!ref) return note(task);
    const key = JSON.stringify([who, ref.owner, ref.repo]);
    for (const [old, shared] of reads) if (now() - shared.at >= PREVIEW_READ_MS) reads.delete(old);
    let shared = reads.get(key);
    if (!shared) {
      shared = { at: now(), read: note(task) };
      reads.set(key, shared);
    }
    const mine = shared;
    const forget = () => void (reads.get(key) === mine && reads.delete(key));
    // Each waits on its own clock: the request that began the read may be gone. A read that gave nothing, or nothing
    // in time, is not kept.
    return within(mine.read, waitMs).then(
      (repo) => repo ?? void forget(),
      (error) => (forget(), Promise.reject(error)),
    );
  };
}
