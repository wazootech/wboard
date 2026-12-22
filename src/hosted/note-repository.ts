import { GITHUB } from "@/core/scm/github.ts";
import type { RepositoryIdReader } from "@/core/scm/repository.ts";
import { REPOSITORIES_PATH } from "@/worker/repository-route.ts";
import { ORG_HEADER, type PresenceStub } from "@/worker/route.ts";

/** NoteRepository records the repository of a work item a run was started on. It never throws. */
export type NoteRepository = (task: string) => Promise<void>;

/**
 * repositoryNoter reads the repository from GitHub, with `read` holding the starting person's token, and records it in the org's
 * registry (#250). The ID only ever comes from that read. When the read or the write fails, nothing is recorded and
 * the Start goes on; the log line names no repository.
 */
export function repositoryNoter(org: string, read: RepositoryIdReader, presence: PresenceStub): NoteRepository {
  const skipped = (why: string) => console.warn(`repository not recorded: ${why}`);
  return async (task) => {
    const found = await read(task);
    if (!found.ok) return skipped(`GitHub gave ${found.why}`);
    try {
      const body = JSON.stringify({ provider: GITHUB, id: found.id, name: found.name });
      const request = new Request(`https://presence.internal${REPOSITORIES_PATH}`, { method: "POST", body });
      request.headers.set(ORG_HEADER, org);
      const response = await presence.fetch(request);
      if (!response.ok) skipped(`the registry gave HTTP ${response.status}`);
    } catch {
      skipped("the registry did not answer");
    }
  };
}
