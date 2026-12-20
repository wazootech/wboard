import { Refused } from "@/web/delegation-routes.ts";

/** RunActions is what the web view does with a run's evidence, as the signed-in person. */
export interface RunActions {
  /** recapture asks for a failed run's evidence to be captured again. Only the run's pilot or an org owner may; a run not failed is refused with 409. */
  recapture(runId: string): Promise<void>;
}

const json = (status: number, body: unknown) => Response.json(body, { status });

/**
 * handleRunApi answers `POST /api/runs/<id>/recapture`, or returns undefined for other paths. It needs the page's CSRF
 * token (`isAllowed`). Only a signed-in person reaches it: an agent session token never does.
 */
export async function handleRunApi(
  request: Request,
  actions: RunActions | undefined,
  isAllowed: (request: Request) => boolean,
): Promise<Response | undefined> {
  const { pathname } = new URL(request.url);
  if (!pathname.startsWith("/api/runs/")) return undefined;
  if (!actions) return json(404, { error: "this board has no run evidence" });
  const [id, verb, ...rest] = pathname.slice("/api/runs/".length).split("/").filter(Boolean);
  if (request.method !== "POST" || !id || verb !== "recapture" || rest.length > 0)
    return json(405, { error: "method not allowed" });
  if (!isAllowed(request)) return json(403, { error: "refused: not from this page" });
  try {
    await actions.recapture(decodeURIComponent(id));
    return json(200, { requested: true });
  } catch (error) {
    if (error instanceof Refused) return json(error.status, { error: error.message });
    return json(502, { error: error instanceof Error ? error.message : String(error) });
  }
}
