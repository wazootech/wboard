import { PROFILE } from "@/core/log/values.ts";
import { bearer } from "@/presence/auth.ts";
import type { EventLog } from "@/worker/event-log.ts";
import { exportHolders, exportPage, setGrant } from "@/worker/export-log.ts";

/** EXPORT_PATH is the public export route inside an org's PresenceObject (`/<org>/v1/events/export`). */
export const EXPORT_PATH = "/v1/events/export";

/** isExportApi says whether a path belongs to the export route or its grants. */
export const isExportApi = (path: string): boolean =>
  path === EXPORT_PATH || path === VERIFY_PATH || path.startsWith(`${EXPORT_PATH}/grants/`);

/** VERIFY_PATH checks every stored hash, for an org owner (`verify-route.ts`). It is routed with the export. */
export const VERIFY_PATH = "/v1/events/verify";

/** ExportDeps is what the export route reads: who a token is, whether they own the org, and the log. */
export interface ExportDeps {
  org: () => string;
  log: () => EventLog;
  /** profileOf turns a verified token into the caller's profile ID, or undefined when it is not an org member's. */
  profileOf: (token: string) => Promise<string | undefined>;
  /** isOwner asks GitHub whether the token's user owns the org. */
  isOwner: (token: string) => Promise<boolean>;
  /** known says whether a profile with this ID was minted here. */
  known: (id: string) => boolean;
  now: () => number;
}

const json = (status: number, body: unknown) => Response.json(body, { status });

/** after reads `?after=` as a non-negative integer, or undefined when it is not one. */
function count(value: string | null, fallback: number): number | undefined {
  if (value === null) return fallback;
  return /^\d{1,15}$/.test(value) ? Number(value) : undefined;
}

async function grant(request: Request, deps: ExportDeps, token: string, by: string): Promise<Response> {
  if (request.method !== "PUT" && request.method !== "DELETE") return json(405, { error: "method not allowed" });
  if (!(await deps.isOwner(token))) return json(403, { error: "only a GitHub org owner grants export" });
  const member = decodeURIComponent(new URL(request.url).pathname.slice(`${EXPORT_PATH}/grants/`.length));
  if (!PROFILE.test(member) || !deps.known(member)) return json(404, { error: "no such profile" });
  const changed = setGrant(deps.log(), by, member, request.method === "PUT", deps.now());
  return json(200, { member, authorized: request.method === "PUT", changed });
}

/**
 * handleExport answers `GET /v1/events/export?after=&limit=` with NDJSON for a member holding export authorization,
 * and `PUT` or `DELETE /v1/events/export/grants/<profile>` for an org owner to grant or revoke it. Org membership,
 * board access, and operator access never imply the authorization (#195).
 */
export async function handleExport(request: Request, deps: ExportDeps): Promise<Response> {
  const token = bearer(request);
  const by = token ? await deps.profileOf(token) : undefined;
  if (!token || !by) return json(401, { error: "sign in with a GitHub token of an org member" });
  const url = new URL(request.url);
  if (url.pathname !== EXPORT_PATH) return grant(request, deps, token, by);
  if (request.method !== "GET") return json(405, { error: "method not allowed" });
  const log = deps.log();
  if (!exportHolders(log).has(by)) return json(403, { error: "export is not authorized for this member" });
  const after = count(url.searchParams.get("after"), 0);
  const limit = count(url.searchParams.get("limit"), 5000);
  if (after === undefined || limit === undefined || limit < 1) return json(400, { error: "bad after or limit" });
  const page = exportPage(log, deps.org(), by, after, limit, deps.now());
  if (page === undefined) return json(400, { error: "after is past the end of the log" });
  return new Response(page, { headers: { "content-type": "application/x-ndjson" } });
}
