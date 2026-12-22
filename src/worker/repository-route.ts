import type { LogSql } from "@/worker/event-log.ts";
import { RepositoryRegistry } from "@/worker/repository-registry.ts";
import type { Sighting } from "@/worker/repository-shapes.ts";

/** REPOSITORIES_PATH is where the Worker records a repository in an org's PresenceObject. It is never routed from outside. */
export const REPOSITORIES_PATH = "/internal/repositories";

/** handleRepositories answers `POST /internal/repositories` with a Sighting: its ref, or 400. There is no read. */
export async function handleRepositories(request: Request, sql: LogSql): Promise<Response> {
  if (request.method !== "POST") return Response.json({ error: "method not allowed" }, { status: 405 });
  try {
    const sighting = (await request.json()) as Sighting;
    return Response.json(new RepositoryRegistry(sql).record(sighting));
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400 });
  }
}
