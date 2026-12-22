import type { ProposedLink, RepositoryLink } from "@/core/scm/link.ts";
import { openList } from "@/hosted/backfill-list.ts";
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
const nothing = (why: string, todo: string) => refuse(409, `${why} Nothing was stored. ${todo}`.trim());
const RELOAD = "Load the page again, check the list, and approve.";
/** NOT_OWNER is what anyone but an owner is told. */
export const NOT_OWNER = "only org owners can change links";

/** Changed is the object's answer to a change. */
interface Changed {
  error?: string;
  links?: RepositoryLink[];
  stored?: number;
  withdrawn?: number;
}

/** linksRequest asks the org's object for its links, or to change them. */
export function linksRequest(deps: BackfillDeps, body?: LinkRequest): Promise<Response> {
  const init = body && { method: "POST", body: JSON.stringify(body) };
  const request = new Request(`https://presence.internal${LINKS_PATH}`, init);
  request.headers.set(ORG_HEADER, deps.org);
  return deps.presence.fetch(request);
}

/** changed sends a change to the object and answers with its refusal, or with the links as they are now. */
async function changed(deps: BackfillDeps, asked: LinkRequest, said: (answer: Changed) => string): Promise<Answer> {
  const response = await linksRequest(deps, asked);
  const answer = (await response.json()) as Changed;
  if (response.status === 409) return nothing(answer.error!, "");
  if (!response.ok) return refuse(response.status, answer.error ?? "the change was refused");
  return { status: 200, body: { message: said(answer), links: linksSection(answer.links!) } };
}

/** proposed picks the approved names out of the list read again, or names one that is not a proposed link. */
function proposed(report: Report, names: string[]): ProposedLink[] | string {
  const links = new Map(report.entries.filter((e) => e.decision === "link").map((e) => [e.name, e]));
  const out: ProposedLink[] = [];
  for (const name of new Set(names)) {
    const e = links.get(name);
    if (!e) return name;
    const { provider, id, createdAt, currentName, oldest, flags } = e;
    const found = { providerId: id!, providerCreatedAt: createdAt, currentName: currentName! };
    out.push({ provider, name, ...found, from: oldest!, flags });
  }
  return out;
}

const texts = (value: unknown): value is string[] => Array.isArray(value) && value.every((v) => typeof v === "string");

/**
 * approve stores the named links of a list this server served. The request only names that list and the links: the
 * list is built again up to its cutoff, with GitHub read again, and must be the same.
 */
async function approve(deps: BackfillDeps, by: LinkRequest["by"], body: Record<string, unknown>): Promise<Answer> {
  const { list, names, acknowledged = [] } = body;
  if (typeof list !== "string" || !texts(names) || names.length === 0 || !texts(acknowledged))
    return refuse(400, "send the list and names");
  const shown = await openList(deps.listKey, list, { org: deps.org, userId: by.userId, now: deps.now() });
  if (!shown) return nothing("This list has expired, or was not made for you.", RELOAD);
  const { cutoff, digest } = shown;
  const report = await backfillReport(deps, cutoff);
  if (!report) return nothing("Another report is being built.", "Wait a moment, then press the button again.");
  if (!report.complete)
    return nothing("The list is not complete: something was not read.", "Load the page again to see what, and fix it.");
  if (report.digest !== digest) return nothing("The list changed since you opened it.", RELOAD);
  const links = proposed(report, names);
  if (typeof links === "string") return nothing(`${links} is not a proposed link.`, RELOAD);
  const unmarked = links.find((link) => link.flags.length > 0 && !acknowledged.includes(link.name));
  if (unmarked) return nothing(`${unmarked.name} has a warning that was not acknowledged.`, RELOAD);
  // The reads take a while, and the person may no longer be an owner.
  if (!(await deps.isOwner())) return refuse(403, NOT_OWNER);
  return changed(deps, { op: "approve", links, cutoff, digest, by }, ({ stored }) =>
    stored === 0 ? "These links were already stored. Nothing changed." : `Stored. New links: ${stored}.`,
  );
}

/** change answers the two writes, once the caller is known to be an owner on this page. */
export async function change(path: string, deps: BackfillDeps, body: Record<string, unknown>): Promise<Answer> {
  const { userId, login } = deps;
  if (userId === undefined) return nothing("Your sign-in has no account ID.", "Sign in again from settings.");
  const by = { userId, login };
  if (path === "/api/backfill/approve") return approve(deps, by, body);
  if (!Number.isSafeInteger(body.id)) return refuse(400, "send the link's id");
  return changed(deps, { op: "withdraw", id: body.id as number, by }, ({ withdrawn }) =>
    withdrawn === 0 ? "Already withdrawn. Nothing changed." : `Links withdrawn: ${withdrawn}. They no longer apply.`,
  );
}
