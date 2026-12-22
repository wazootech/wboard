import { decide, type Read, type ReportEntry, reportDigest } from "@/core/scm/backfill.ts";
import type { RepositoryIdReader } from "@/core/scm/repository.ts";
import { backfillPage } from "@/hosted/backfill-page.ts";
import { REPOSITORIES_PATH } from "@/worker/repository-route.ts";
import { ORG_HEADER, type PresenceStub } from "@/worker/route.ts";
import type { NamedRecords } from "@/core/scm/stored-names.ts";
import type { StoredNames } from "@/worker/stored-names.ts";

/** READS bounds the GitHub reads of one report: how many, how many at once, and for how long new ones start. */
export const READS = { most: 200, atOnce: 4, forMs: 20_000 };

/** BackfillDeps is what one signed-in person's report needs. */
export interface BackfillDeps {
  org: string;
  presence: PresenceStub;
  /** read reads a work item's repository with the person's own token. */
  read: RepositoryIdReader;
  isOwner: () => Promise<boolean>;
  now: () => number;
  reads?: typeof READS;
}

/** Report is the dry run: every stored name with its proposed link or refusal. Nothing is stored. */
export interface Report {
  /** complete is false when anything was cut, not read or not readable, so the list may miss something. */
  complete: boolean;
  cut: string[];
  unreadable: StoredNames["unreadable"];
  entries: ReportEntry[];
  digest: string;
}

/** resolve reads each name from GitHub, a few at a time, until a bound is reached. */
async function resolve(names: NamedRecords[], deps: BackfillDeps): Promise<Read[]> {
  const { most, atOnce, forMs } = deps.reads ?? READS;
  const started = deps.now();
  const reads: Read[] = names.map(() => ({ ok: false, why: "not read" }));
  let next = 0;
  const worker = async () => {
    while (next < Math.min(names.length, most) && deps.now() - started < forMs) {
      const i = next++;
      // The reader takes a work item; its number is not sent to GitHub.
      reads[i] = await deps.read(`${names[i]!.name}#1`);
    }
  };
  await Promise.all(Array.from({ length: atOnce }, worker));
  return reads;
}

/** backfillReport lists the org's stored repository names and what each would link to. */
export async function backfillReport(deps: BackfillDeps): Promise<Report> {
  const request = new Request(`https://presence.internal${REPOSITORIES_PATH}`);
  request.headers.set(ORG_HEADER, deps.org);
  const response = await deps.presence.fetch(request);
  if (!response.ok) throw new Error(`the stored names were not read: HTTP ${response.status}`);
  const { names, cut, unreadable } = (await response.json()) as StoredNames;
  const reads = await resolve(names, deps);
  const readable = new Map(reads.flatMap((read) => (read.ok ? [[read.id, read.name] as const] : [])));
  const entries = names.map((name, i) => decide(name, reads[i]!, readable));
  const missed = entries.some((e) => e.refusal === "read_failed" || e.refusal === "not_read");
  const complete = !missed && cut.length === 0 && Object.keys(unreadable).length === 0;
  return { complete, cut, unreadable, entries, digest: reportDigest({ entries, cut, unreadable }) };
}

const PATHS = ["/backfill", "/api/backfill"];

/** fromElsewhere says whether a browser says another site sent this request. */
function fromElsewhere(request: Request): boolean {
  const site = request.headers.get("sec-fetch-site");
  const origin = request.headers.get("origin");
  if (site !== null && site !== "same-origin" && site !== "none") return true;
  return origin !== null && origin !== new URL(request.url).origin;
}

/**
 * handleBackfill answers `/backfill` (a page) and `/api/backfill` (JSON) for org owners, and returns undefined for
 * other paths. The answer names private repositories, so it is never cached, and nothing from it is logged.
 */
export async function handleBackfill(
  request: Request,
  path: string,
  deps: BackfillDeps,
): Promise<Response | undefined> {
  if (!PATHS.includes(path)) return undefined;
  const headers = { "cache-control": "no-store" };
  const refuse = (status: number, error: string) => Response.json({ error }, { status, headers });
  if (request.method !== "GET") return refuse(405, "method not allowed");
  if (fromElsewhere(request)) return refuse(403, "refused: not from this page");
  if (!(await deps.isOwner())) return refuse(403, "only org owners can read this report");
  try {
    const report = await backfillReport(deps);
    if (path === "/api/backfill") return Response.json(report, { headers });
    return new Response(backfillPage(deps.org, report), {
      headers: { ...headers, "content-type": "text/html; charset=utf-8" },
    });
  } catch {
    console.error("wboard backfill: the report failed");
    return refuse(503, "the report could not be built; try again");
  }
}
