import { parseTaskId } from "@/core/task.ts";
import { WORKER_NAME } from "@/factory/limits.ts";
import type { Actions } from "@/web/actions.ts";

const json = (status: number, body: unknown) => Response.json(body, { status });

/** BAD_ROLE is the answer to a role that is not a worker directory name. */
export const BAD_ROLE = "name a role as a worker directory name";

/** validRole says whether a requested role is absent or a worker directory name. */
export const validRole = (role: unknown): boolean =>
  role === undefined || (typeof role === "string" && WORKER_NAME.test(role));

/** showTerms answers `GET /api/start-terms`: the terms a Start would grant, before the click. */
export async function showTerms(request: Request, actions: Actions | undefined): Promise<Response> {
  if (request.method !== "GET") return json(405, { error: "method not allowed" });
  if (!actions?.terms) return json(404, { error: "this board shows no terms" });
  const query = new URL(request.url).searchParams;
  const keys = ["runner", "task", "harness", "payer", "supersedes", "role"];
  const [runner, task, harness, payer, supersedes, role] = keys.map((key) => query.get(key) ?? undefined);
  if (!runner || !task || !harness) return json(400, { error: "send runner, work item, and harness" });
  if (payer !== undefined && payer !== "org" && payer !== "personal") return json(400, { error: "pick who pays" });
  if (!validRole(role)) return json(400, { error: BAD_ROLE });
  try {
    const extra = { ...(supersedes && { supersedes }), ...(role && { role }) };
    const paying = payer === "org" || payer === "personal" ? payer : undefined;
    return json(200, await actions.terms({ runner, task, harness, ...extra, ...(paying && { payer: paying }) }));
  } catch (error) {
    console.error("wboard terms:", error);
    return json(502, { error: "Could not read the terms. Click Start to try again." });
  }
}

/** showRoles answers `GET /api/roles?task=`: the factory roles a Start on the task can take, or a reason when unknown. */
export async function showRoles(request: Request, actions: Actions | undefined): Promise<Response> {
  const task = new URL(request.url).searchParams.get("task") ?? "";
  if (!actions?.roles || !parseTaskId(task)) return Response.json({ roles: [] });
  const list = await actions
    .roles(task)
    .catch(() => ({ roles: [] as string[], reason: "Could not read this factory's roles." }));
  return list.reason ? Response.json({ error: list.reason, roles: list.roles }, { status: 502 }) : Response.json(list);
}
