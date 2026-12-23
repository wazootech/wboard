import { GITHUB } from "@/core/scm/github.ts";
import type { RepositoryIdReader } from "@/core/scm/repository.ts";
import type { BindingRef, RepoId, RepoRef } from "@/core/scm/types.ts";
import { REPOSITORIES_PATH } from "@/worker/repository-route.ts";
import type { Sighting } from "@/worker/repository-shapes.ts";
import { ORG_HEADER, type PresenceStub } from "@/worker/route.ts";

/** TIMEOUT_MS is the longest a Start waits for the GitHub read and the registry together. */
const TIMEOUT_MS = 5_000;

/**
 * NoteRepository reads the repository of a work item a Start is about to reserve, and gives its wboard ID, or
 * undefined when the read or the registry gave no answer. `seen` hears GitHub's own ID of it as soon as it is read.
 * It never throws.
 */
export type NoteRepository = (task: string, seen?: (at: BindingRef) => void) => Promise<RepoId | undefined>;

/**
 * startReads are one Start's own reads of its repository. `own` reads it again and gives GitHub's ID; `repo` is
 * wboard's ID from the latest read, reading once when `own` never did.
 */
export function startReads(note: NoteRepository | undefined, task: string) {
  let latest: Promise<RepoId | undefined> | undefined;
  let at: BindingRef | undefined;
  const read = () => {
    at = undefined;
    latest = note?.(task, (found) => (at = found)) ?? Promise.resolve(undefined);
    return latest;
  };
  return { own: async () => (await read(), at), repo: () => latest ?? read() };
}

const skipped = (why: string) => console.warn(`repository not recorded: ${why}`);

/** send posts a sighting to the org's object, and gives the ref it answers with, or why not. */
async function send(org: string, presence: PresenceStub, sighting: Sighting): Promise<RepoRef | string> {
  const body = JSON.stringify(sighting);
  const request = new Request(`https://presence.internal${REPOSITORIES_PATH}`, { method: "POST", body });
  request.headers.set(ORG_HEADER, org);
  try {
    const response = await presence.fetch(request);
    return response.ok ? ((await response.json()) as RepoRef) : `the registry gave HTTP ${response.status}`;
  } catch {
    return "the registry did not answer";
  }
}

/** within waits for `work` for at most `limitMs`, then tells it and `late` that the time is up. */
async function within(limitMs: number, work: (over: () => boolean) => Promise<void>, late: () => void): Promise<void> {
  let over = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<void>((done) => {
    timer = setTimeout(() => {
      over = true;
      late();
      done();
    }, limitMs);
  });
  try {
    await Promise.race([work(() => over), limit]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * repositoryNoter reads the repository from GitHub once per Start, with `read` holding the starting person's token,
 * and stores what it answered before the Start reserves, so the reservation knows the repository by its ID (#250).
 * The ID only ever comes from the Worker's own read. When the read or the write fails, the Start goes on as before;
 * the log line names no repository.
 */
export function repositoryNoter(
  org: string,
  read: RepositoryIdReader,
  presence: PresenceStub,
  limitMs = TIMEOUT_MS,
): NoteRepository {
  return async (task, seen) => {
    let repo: RepoId | undefined;
    await within(
      limitMs,
      async (over) => {
        // Before the read, so a slow answer is not timed as newer than it is.
        const readAt = Date.now();
        const found = await read(task);
        if (over()) return;
        if (!found.ok) return skipped(`GitHub gave ${found.why}`);
        const { id, name, providerCreatedAt } = found;
        seen?.({ provider: GITHUB, id });
        const ref = await send(org, presence, { provider: GITHUB, id, name, providerCreatedAt, readAt });
        if (over()) return;
        if (typeof ref === "string") return skipped(ref);
        repo = ref.repo;
      },
      () => skipped("no answer in time"),
    );
    return repo;
  };
}
