import { handleBackfillRead } from "@/worker/backfill-read.ts";
import { durableLogSql, type EventLog } from "@/worker/event-log.ts";
import { handleLinks } from "@/worker/link-route.ts";
import { RepositoryRegistry } from "@/worker/repository-registry.ts";
import type { Sighting } from "@/worker/repository-shapes.ts";
import type { SpendSql } from "@/worker/spend.ts";
import type { ReportKv } from "@/worker/stored-records.ts";
import type { VaultStorage } from "@/worker/vault.ts";
import { INSIDE, ourWords } from "@/backend/our-words.ts";

/** REPOSITORIES_PATH is where the Worker reaches an org's repositories in its PresenceObject. It is never routed from outside. */
export const REPOSITORIES_PATH = "/internal/repositories";

/** LINKS_PATH is where the Worker reaches the approved links. */
export const LINKS_PATH = `${REPOSITORIES_PATH}/links`;

/** RepositoryStorage is the object's storage as these routes use it. */
export type RepositoryStorage = Parameters<typeof durableLogSql>[0] & { kv: ReportKv & VaultStorage };

/**
 * handleRepositories answers `/internal/repositories`: GET lists the names in the org's records, writing nothing, and
 * POST records a Sighting, giving its ref or 400.
 */
export async function handleRepositories(
  request: Request,
  storage: RepositoryStorage,
  log: () => EventLog,
): Promise<Response> {
  if (new URL(request.url).pathname === LINKS_PATH)
    return handleLinks(request, storage.sql as SpendSql, log, storage.kv);
  if (request.method === "GET") return handleBackfillRead(request, storage);
  if (request.method !== "POST") return Response.json({ error: "method not allowed" }, { status: 405 });
  try {
    const sighting = (await request.json()) as Sighting;
    return Response.json(new RepositoryRegistry(durableLogSql(storage)).record(sighting));
  } catch (error) {
    return Response.json({ error: ourWords(error, INSIDE) }, { status: 400 });
  }
}
