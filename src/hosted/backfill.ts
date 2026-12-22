import { REPORT_VERSION, reportDigest } from "@/core/scm/backfill-digest.ts";
import { GITHUB_RULES } from "@/core/scm/github.ts";
import { type Read, UNANSWERED } from "@/core/scm/backfill-refusal.ts";
import { decideAll, type ReportEntry } from "@/core/scm/backfill.ts";
import type { RepositoryIdReader } from "@/core/scm/repository.ts";
import { change, linksRequest, NOT_OWNER } from "@/hosted/backfill-approve.ts";
import { issueList } from "@/hosted/backfill-list.ts";
import { backfillPage, tooSoonPage } from "@/hosted/backfill-page.ts";
import { allowed } from "@/web/actions.ts";
import type { RepositoryLink } from "@/core/scm/link.ts";
import { REPOSITORIES_PATH } from "@/worker/repository-route.ts";
import { ORG_HEADER, type PresenceStub } from "@/worker/route.ts";
import type { Cutoff, NamedRecords, StoredNames } from "@/core/scm/stored-names.ts";
import { LIMITS } from "@/worker/stored-names.ts";

/**
 * READS bounds the GitHub reads of one report: how many, how many at once, and for how long new ones start. Every name
 * listed can be read, and redirects included they stay far under a paid Worker's 10,000 subrequests.
 */
export const READS = { most: LIMITS.names, atOnce: 6, forMs: 45_000 };

/** BackfillDeps is what one signed-in person's report needs. */
export interface BackfillDeps {
  org: string;
  /** login and userId are the signed-in person's, and csrf what their page echoes on a write. */
  login: string;
  userId?: number;
  csrf: string;
  /** listKey seals the handle of a served list. */
  listKey: CryptoKey;
  presence: PresenceStub;
  /** read reads a work item's repository with the person's own token. */
  read: RepositoryIdReader;
  isOwner: () => Promise<boolean>;
  now: () => number;
  reads?: typeof READS;
}

/** Report is the dry run: every stored name with its proposed link or refusal. Nothing is stored. */
export interface Report {
  version: number;
  /** complete is false when anything was cut, not read or not readable; such a list cannot be approved. */
  complete: boolean;
  cutoff: Cutoff;
  cut: string[];
  unreadable: StoredNames["unreadable"];
  entries: ReportEntry[];
  digest: string;
}

/** resolve reads each name from GitHub, a few at a time, until a bound is reached. */
async function resolve(names: NamedRecords[], deps: BackfillDeps): Promise<Read[]> {
  const { most, atOnce, forMs } = deps.reads ?? READS;
  const started = deps.now();
  const reads: Read[] = names.map(() => ({ ok: false, reason: "not_read" }));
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

/**
 * backfillReport lists the org's stored repository names and what each would link to, up to `at` when given; undefined
 * when too soon.
 */
export async function backfillReport(deps: BackfillDeps, at?: Cutoff): Promise<Report | undefined> {
  const query = at ? `?cutoff=${encodeURIComponent(JSON.stringify(at))}` : "";
  const request = new Request(`https://presence.internal${REPOSITORIES_PATH}${query}`);
  request.headers.set(ORG_HEADER, deps.org);
  const response = await deps.presence.fetch(request);
  if (response.status === 429) return undefined;
  if (!response.ok) throw new Error(`the stored names were not read: HTTP ${response.status}`);
  const stored = (await response.json()) as StoredNames;
  const { cutoff, cut, unreadable } = stored;
  const entries = decideAll(stored, await resolve(stored.names, deps), GITHUB_RULES);
  const missed = entries.some((e) => UNANSWERED.has(e.refusal));
  const complete = !missed && cut.length === 0 && Object.keys(unreadable).length === 0;
  const digest = reportDigest({ org: deps.org, cutoff, cut, unreadable, entries });
  return { version: REPORT_VERSION, complete, cutoff, cut, unreadable, entries, digest };
}

const PATHS = ["/backfill", "/api/backfill"];
const WRITES = ["/api/backfill/approve", "/api/backfill/withdraw"];

/** fromElsewhere says whether a browser says another site sent this request. */
function fromElsewhere(request: Request): boolean {
  const site = request.headers.get("sec-fetch-site");
  const origin = request.headers.get("origin");
  if (site !== null && site !== "same-origin" && site !== "none") return true;
  return origin !== null && origin !== new URL(request.url).origin;
}

const headers = { "cache-control": "no-store" };
const refuse = (status: number, error: string) => Response.json({ error }, { status, headers });

/** write answers an approval or a withdrawal, from an owner's own page only. */
async function write(request: Request, path: string, deps: BackfillDeps): Promise<Response> {
  if (request.method !== "POST") return refuse(405, "method not allowed");
  if (!allowed(request, deps.csrf)) return refuse(403, "refused: not from this page");
  try {
    // The body is read before the owner check, so that a slow one cannot stretch it.
    const body = ((await request.json()) ?? {}) as Record<string, unknown>;
    if (!(await deps.isOwner())) return refuse(403, NOT_OWNER);
    const { status, body: answer } = await change(path, deps, body);
    return Response.json(answer, { status, headers });
  } catch {
    console.error("wboard backfill: a change failed");
    return refuse(503, "The change may not have been made. Press again: doing it twice changes nothing.");
  }
}

/** handleOf is what an approval of this list sends, when it can be approved. */
async function handleOf(report: Report, deps: BackfillDeps): Promise<string | undefined> {
  const { org, userId, listKey } = deps;
  if (!report.complete || userId === undefined) return undefined;
  return issueList(listKey, { org, userId, cutoff: report.cutoff, digest: report.digest }, deps.now());
}

/** page is the report with the stored links, or the links alone when a report was run too recently. */
async function page(deps: BackfillDeps): Promise<Response> {
  const report = await backfillReport(deps);
  const { links } = (await (await linksRequest(deps)).json()) as { links: RepositoryLink[] };
  const html = report
    ? backfillPage(deps.org, report, links, deps.csrf, await handleOf(report, deps))
    : tooSoonPage(SOON, links, deps.csrf);
  return new Response(html, {
    status: report ? 200 : 429,
    headers: { ...headers, "content-type": "text/html; charset=utf-8" },
  });
}

const SOON = "A report was run less than a minute ago. Wait a minute, then load this again.";

/**
 * handleBackfill answers `/backfill` (a page), `/api/backfill` (JSON) and the two writes for org owners, and returns
 * undefined for other paths. The answer names private repositories, so it is never cached, and nothing from it is logged.
 */
export async function handleBackfill(
  request: Request,
  path: string,
  deps: BackfillDeps,
): Promise<Response | undefined> {
  if (WRITES.includes(path)) return write(request, path, deps);
  if (!PATHS.includes(path)) return undefined;
  if (request.method !== "GET") return refuse(405, "method not allowed");
  if (fromElsewhere(request)) return refuse(403, "refused: not from this page");
  if (!(await deps.isOwner())) return refuse(403, "only org owners can read this report");
  try {
    if (path === "/backfill") return await page(deps);
    const report = await backfillReport(deps);
    if (!report) return refuse(429, SOON);
    return Response.json({ ...report, list: await handleOf(report, deps) }, { headers });
  } catch {
    console.error("wboard backfill: the report failed");
    return refuse(503, "the report could not be built; try again");
  }
}
