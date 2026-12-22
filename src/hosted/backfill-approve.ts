import type { Cutoff } from "@/core/scm/stored-names.ts";
import type { ProposedLink, RepositoryLink } from "@/core/scm/link.ts";
import { backfillReport, type BackfillDeps, type Report } from "@/hosted/backfill.ts";
import { linksSection } from "@/hosted/backfill-links-page.ts";
import { LINKS_PATH } from "@/worker/repository-route.ts";
import type { LinkRequest } from "@/worker/link-route.ts";
import { ORG_HEADER } from "@/worker/route.ts";

/** Answer is a status and what to tell the person. */
interface Answer {
  status: number;
  body: { message?: string; error?: string; links?: string };
}

const refuse = (status: number, error: string): Answer => ({ status, body: { error } });
const nothing = (why: string, todo: string) => refuse(409, `${why} Nothing was stored. ${todo}`);
const RELOAD = "Load the page again, check the list, and approve.";

/** linksRequest asks the org's object for its links, or to change them. */
export function linksRequest(deps: BackfillDeps, body?: LinkRequest): Promise<Response> {
  const init = body && { method: "POST", body: JSON.stringify(body) };
  const request = new Request(`https://presence.internal${LINKS_PATH}`, init);
  request.headers.set(ORG_HEADER, deps.org);
  return deps.presence.fetch(request);
}

/** changed sends a change to the object and answers with its refusal, or with the links as they are now. */
async function changed(deps: BackfillDeps, asked: LinkRequest, said: (stored?: number) => string): Promise<Answer> {
  const response = await linksRequest(deps, asked);
  const answer = (await response.json()) as { error?: string; links?: RepositoryLink[]; stored?: number };
  if (response.status === 409) return nothing(`${answer.error}.`, "Withdraw that link first, or leave this name out.");
  if (!response.ok) return refuse(response.status, answer.error ?? "the change was refused");
  return { status: 200, body: { message: said(answer.stored), links: linksSection(answer.links!) } };
}

const whole = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0;

/** cutoffOf is a request's cutoff when it has the form of one that has passed. */
function cutoffOf(value: unknown, now: number): Cutoff | undefined {
  const { at, rows } = (value ?? {}) as Partial<Cutoff>;
  if (!whole(at) || at! > now || typeof rows !== "object" || rows === null) return undefined;
  return Object.values(rows).every(whole) ? { at: at!, rows } : undefined;
}

/** proposed picks the approved names out of the list read again, or names one that is not a proposed link. */
function proposed(report: Report, names: string[]): ProposedLink[] | string {
  const links = new Map(report.entries.filter((e) => e.decision === "link").map((e) => [e.name, e]));
  const out: ProposedLink[] = [];
  for (const name of new Set(names)) {
    const e = links.get(name);
    if (!e) return name;
    const { id, createdAt, oldest, flags } = e;
    out.push({ name, providerId: id!, providerCreatedAt: createdAt, from: oldest!, flags });
  }
  return out;
}

/**
 * approve stores the named links of the list whose digest the person saw. Only the cutoff, digest and names come from
 * the request: the list is built again up to the cutoff, with GitHub read again, and must be the same.
 */
async function approve(deps: BackfillDeps, by: LinkRequest["by"], body: Record<string, unknown>): Promise<Answer> {
  const { digest, names } = body;
  const cutoff = cutoffOf(body.cutoff, deps.now());
  const named = Array.isArray(names) && names.length > 0 && names.every((n) => typeof n === "string");
  if (!cutoff || typeof digest !== "string" || !named) return refuse(400, "send the cutoff, digest and names");
  const report = await backfillReport(deps, cutoff);
  if (!report) return nothing("Another report is being built.", "Wait a moment, then press the button again.");
  if (!report.complete)
    return nothing("The list is not complete: something was not read.", "Load the page again to see what, and fix it.");
  if (report.digest !== digest) return nothing("The list changed since you opened it.", RELOAD);
  const links = proposed(report, names as string[]);
  if (typeof links === "string") return nothing(`${links} is not a proposed link.`, RELOAD);
  return changed(deps, { op: "approve", links, cutoff, digest, by }, (stored) =>
    stored === 0 ? "These links were already stored. Nothing changed." : `Stored. New links: ${stored}.`,
  );
}

/** change answers the two writes, once the caller is known to be an owner on this page. */
export async function change(path: string, deps: BackfillDeps, body: Record<string, unknown>): Promise<Answer> {
  const { userId, login } = deps;
  if (userId === undefined) return nothing("Your sign-in has no account ID.", "Sign in again from settings.");
  const by = { userId, login };
  if (path === "/api/backfill/approve") return approve(deps, by, body);
  if (!whole(body.id)) return refuse(400, "send the link's id");
  return changed(deps, { op: "withdraw", id: body.id as number, by }, () => "Withdrawn. It no longer applies.");
}
