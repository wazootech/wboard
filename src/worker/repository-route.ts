import { durableLogSql } from "@/worker/event-log.ts";
import { RepositoryRegistry } from "@/worker/repository-registry.ts";
import type { Sighting } from "@/worker/repository-shapes.ts";
import { storedNames } from "@/worker/stored-names.ts";
import type { ReportKv } from "@/worker/stored-records.ts";

/** REPOSITORIES_PATH is where the Worker reaches an org's repositories in its PresenceObject. It is never routed from outside. */
export const REPOSITORIES_PATH = "/internal/repositories";

/** RepositoryStorage is the object's storage as these routes use it. */
export type RepositoryStorage = Parameters<typeof durableLogSql>[0] & { kv: ReportKv };

/**
 * handleRepositories answers `/internal/repositories`: GET lists the names in the org's records, writing nothing, and
 * POST records a Sighting, giving its ref or 400.
 */
export async function handleRepositories(request: Request, storage: RepositoryStorage): Promise<Response> {
  if (request.method === "GET") return Response.json(storedNames(storage.sql, storage.kv));
  if (request.method !== "POST") return Response.json({ error: "method not allowed" }, { status: 405 });
  try {
    const sighting = (await request.json()) as Sighting;
    return Response.json(new RepositoryRegistry(durableLogSql(storage)).record(sighting));
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400 });
  }
}
