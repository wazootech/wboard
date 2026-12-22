import { GITHUB } from "@/core/scm/github.ts";
import type { RepositoryIdReader } from "@/core/scm/repository.ts";
import type { RunRecord } from "@/core/run.ts";
import { REPOSITORIES_PATH } from "@/worker/repository-route.ts";
import type { Sighting } from "@/worker/repository-shapes.ts";
import { ORG_HEADER, type PresenceStub } from "@/worker/route.ts";

/** TIMEOUT_MS is the longest a Start waits for the registry. */
const TIMEOUT_MS = 5_000;

/** NoteRepository records the repository of a reserved run's work item. It never throws. */
export type NoteRepository = (run: Pick<RunRecord, "id" | "task">) => Promise<void>;

/** send posts a sighting to the org's object, giving up after `limitMs`. */
async function send(org: string, presence: PresenceStub, sighting: Sighting, limitMs: number): Promise<Response> {
  const body = JSON.stringify(sighting);
  const request = new Request(`https://presence.internal${REPOSITORIES_PATH}`, { method: "POST", body });
  request.headers.set(ORG_HEADER, org);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("late")), limitMs)));
  try {
    return await Promise.race([presence.fetch(request), late]);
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
  return async ({ id: runId, task }) => {
    const readAt = Date.now();
    const found = await read(task);
    if (!found.ok) return skipped(`GitHub gave ${found.why}`);
    const { id, name, providerCreatedAt } = found;
    const askedName = task.slice(0, task.indexOf("#")).trim();
    const sighting = { provider: GITHUB, id, name, providerCreatedAt, readAt, runId, askedName };
    try {
      const response = await send(org, presence, sighting, limitMs);
      if (!response.ok) skipped(`the registry gave HTTP ${response.status}`);
    } catch {
      skipped("the registry did not answer");
    }
  };
}
