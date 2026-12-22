import { GITHUB } from "@/core/scm/github.ts";
import type { RepositoryIdReader } from "@/core/scm/repository.ts";
import type { RunRecord } from "@/core/run.ts";
import { REPOSITORIES_PATH } from "@/worker/repository-route.ts";
import type { Sighting } from "@/worker/repository-shapes.ts";
import { ORG_HEADER, type PresenceStub } from "@/worker/route.ts";

/** TIMEOUT_MS is the longest a Start waits for the GitHub read and the registry together. */
const TIMEOUT_MS = 5_000;

/** NoteRepository records the repository of a reserved run's work item. It never throws. */
export type NoteRepository = (run: Pick<RunRecord, "id" | "task">) => Promise<void>;

/** send posts a sighting to the org's object. */
function send(org: string, presence: PresenceStub, sighting: Sighting): Promise<Response> {
  const body = JSON.stringify(sighting);
  const request = new Request(`https://presence.internal${REPOSITORIES_PATH}`, { method: "POST", body });
  request.headers.set(ORG_HEADER, org);
  return presence.fetch(request);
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
 * repositoryNoter reads the repository from GitHub, with `read` holding the starting person's token, and records it for
 * the run in the org's registry (#250). The run and the repository's ID only ever come from the Worker's own records
 * and that read. When the read or the write fails, nothing is recorded and the Start goes on; the log line names no
 * repository.
 */
export function repositoryNoter(
  org: string,
  read: RepositoryIdReader,
  presence: PresenceStub,
  limitMs = TIMEOUT_MS,
): NoteRepository {
  const skipped = (why: string) => console.warn(`repository not recorded: ${why}`);
  const record = async ({ id: runId, task }: Parameters<NoteRepository>[0], over: () => boolean) => {
    // Before the read, so a slow answer is not timed as newer than it is.
    const readAt = Date.now();
    const found = await read(task);
    if (over()) return;
    if (!found.ok) return skipped(`GitHub gave ${found.why}`);
    const { id, name, providerCreatedAt } = found;
    const askedName = task.slice(0, task.indexOf("#")).trim();
    const sighting = { provider: GITHUB, id, name, providerCreatedAt, readAt, runId, askedName };
    try {
      const response = await send(org, presence, sighting);
      if (!response.ok && !over()) skipped(`the registry gave HTTP ${response.status}`);
    } catch {
      if (!over()) skipped("the registry did not answer");
    }
  };
  return (run) =>
    within(
      limitMs,
      (over) => record(run, over),
      () => skipped("no answer in time"),
    );
}
