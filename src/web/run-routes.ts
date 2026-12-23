import { GitHubUnavailable, unavailable } from "@/presence/unavailable.ts";
import { Refused } from "@/web/delegation-routes.ts";
import { INSIDE, ourWords } from "@/backend/our-words.ts";

/** WaiverActions is what the web view does to excuse a run's unsettled evidence, as the signed-in person (#315). */
export interface WaiverActions {
  /** preview reads what the person would sign, and refuses one they may not. */
  preview(runId: string): Promise<object>;
  /**
   * waive reads everything again, then signs. The body gives `reasonCategory` and `why`, and repeats the preview's
   * `patchIdentity`, `sealId`, `unsettled` repositories and `withdrawn` waivers, which are only compared.
   */
  waive(runId: string, body: unknown): Promise<object>;
  /** withdraw withdraws the waiver the body names as `waiverId`: its signer may, or anyone who could sign it. */
  withdraw(runId: string, body: unknown): Promise<object>;
}

/** OverrideActions is how a signed-in person records that they override the gate (#439). It records and nothing else. */
export interface OverrideActions {
  /** preview reads the decision they would override, and refuses one they may not. */
  preview(runId: string): Promise<object>;
  /** record reads again, then records. The body gives `reasonCategory` and `why` and repeats the preview. */
  record(runId: string, body: unknown): Promise<object>;
}

/** RunActions is what the web view does with a run's evidence, as the signed-in person. */
export interface RunActions {
  /** recapture asks for a failed run's evidence to be captured again. Only the run's pilot or an org owner may; a run not failed is refused with 409. */
  recapture(runId: string): Promise<void>;
  waivers?: WaiverActions;
  overrides?: OverrideActions;
}

const json = (status: number, body: unknown) => Response.json(body, { status });

const VERBS: Record<string, "GET" | "POST"> = {
  recapture: "POST",
  "settlement-waiver": "GET",
  "waive-settlement": "POST",
  "withdraw-waiver": "POST",
  "gate-override": "GET",
  "override-gate": "POST",
};

async function act(actions: RunActions, verb: string, runId: string, request: Request): Promise<object> {
  if (verb === "recapture") {
    await actions.recapture(runId);
    return { requested: true };
  }
  if (verb === "gate-override" || verb === "override-gate") {
    if (!actions.overrides) throw new Refused(404, "this board records no overrides");
    if (verb === "gate-override") return actions.overrides.preview(runId);
    return actions.overrides.record(runId, await request.json().catch(() => null));
  }
  if (!actions.waivers) throw new Refused(404, "this board has no waivers");
  if (verb === "settlement-waiver") return actions.waivers.preview(runId);
  const body = await request.json().catch(() => null);
  return verb === "withdraw-waiver" ? actions.waivers.withdraw(runId, body) : actions.waivers.waive(runId, body);
}

/**
 * handleRunApi answers `POST /api/runs/<id>/recapture`, `GET .../settlement-waiver`, `POST .../waive-settlement`,
 * `POST .../withdraw-waiver`, `GET .../gate-override` and `POST .../override-gate`, or returns undefined for other paths. A POST needs `isAllowed` and a GET `hasToken`: both ask for the page's CSRF
 * token. Only a signed-in person reaches them: an agent session token never does.
 */
export async function handleRunApi(
  request: Request,
  actions: RunActions | undefined,
  isAllowed: (request: Request) => boolean,
  hasToken: (request: Request) => boolean = () => false,
): Promise<Response | undefined> {
  const { pathname } = new URL(request.url);
  if (!pathname.startsWith("/api/runs/")) return undefined;
  if (!actions) return json(404, { error: "this board has no run evidence" });
  const [id, verb, ...rest] = pathname.slice("/api/runs/".length).split("/").filter(Boolean);
  const method = verb && Object.hasOwn(VERBS, verb) ? VERBS[verb] : undefined;
  if (request.method !== method || !id || !verb || rest.length > 0) return json(405, { error: "method not allowed" });
  const fromPage = method === "GET" ? hasToken(request) : isAllowed(request);
  if (!fromPage) return json(403, { error: "refused: not from this page" });
  try {
    return json(200, await act(actions, verb, decodeURIComponent(id), request));
  } catch (error) {
    if (error instanceof Refused) return json(error.status, { error: error.message });
    if (error instanceof GitHubUnavailable) return unavailable(error);
    return json(502, { error: ourWords(error, INSIDE) });
  }
}
