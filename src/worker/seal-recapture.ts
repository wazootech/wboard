import type { RunRecord } from "@/core/run.ts";
import { type CardEvidence, type EvidenceView, evidenceView } from "@/core/seal/view.ts";
import { latestSeal } from "@/worker/seal-run.ts";
import type { SealStore } from "@/worker/seal-store.ts";

/** RecaptureKv is the part of the org's key-value storage the recapture requests use. */
export interface RecaptureKv {
  get<T>(key: string): T | undefined;
  put<T>(key: string, value: T): void;
  delete(key: string): boolean;
  list<T>(options: { prefix: string }): Iterable<[string, T]>;
}

/** RecaptureRequest is all a request holds: who asked and when. */
export interface RecaptureRequest {
  by: string;
  at: number;
}

const PREFIX = "recapture:";

/** recaptureIds lists the runs with a recapture request waiting for the sweep. */
export function recaptureIds(kv: RecaptureKv): string[] {
  return [...kv.list<RecaptureRequest>({ prefix: PREFIX })].map(([key]) => key.slice(PREFIX.length));
}

/** clearRecapture drops a run's request, once a new seal is stored. */
export function clearRecapture(kv: RecaptureKv, runId: string): void {
  kv.delete(`${PREFIX}${runId}`);
}

/**
 * requestRecapture records a person's request to capture a failed run's evidence again, and logs it with the person as
 * actor. It refuses unless the run's settlement is `settlement_failed`: a settled or pending run is never recaptured.
 */
export function requestRecapture(store: SealStore, kv: RecaptureKv, runId: string, by: string, now: number): void {
  const run = store.run(runId);
  if (!run) throw new Error(`no run ${runId}`);
  const settlement = store.settlement(run, now);
  if (settlement.state !== "settlement_failed") throw new Error("only a run whose evidence failed can be recaptured");
  if (kv.get(`${PREFIX}${runId}`)) return;
  const failed = latestSeal(store.forRun(runId));
  if (!failed) throw new Error("the run has no seal to recapture");
  store.events.atomically(() => {
    kv.put<RecaptureRequest>(`${PREFIX}${runId}`, { by, at: now });
    store.events.recaptureRequested(failed, run.task, by, now);
  });
}

/**
 * handleRecapture answers `POST <run>/recapture` (a person asks, body `{ by }`) and `GET ?recaptures` (the runs waiting
 * for the sweep), or returns undefined for any other request. A refusal is thrown to the route's 409.
 */
export async function handleRecapture(
  request: Request,
  store: SealStore,
  kv: RecaptureKv,
  id: string,
): Promise<Response | undefined> {
  if (request.method === "POST" && id.endsWith("/recapture")) {
    const { by } = (await request.json().catch(() => ({}))) as { by?: string };
    if (!by) return Response.json({ error: "name who asks" }, { status: 400 });
    requestRecapture(store, kv, id.slice(0, -"/recapture".length), by, Date.now());
    return Response.json({ requested: true });
  }
  if (request.method === "GET" && new URL(request.url).searchParams.has("recaptures"))
    return Response.json(recaptureIds(kv).flatMap((runId) => store.run(runId) ?? []));
  return undefined;
}

/** evidenceForCard is a run's evidence with its id and sealed end commit, which the board checks against the live head. */
export function evidenceForCard(store: SealStore, run: RunRecord, now: number): CardEvidence | undefined {
  const view = evidenceOfRun(store, run, now);
  if (!view) return undefined;
  const endRef = latestSeal(store.forRun(run.id))?.scopes.find((s) => s.endRef !== null)?.endRef;
  return { ...view, runId: run.id, ...(endRef && { endRef }) };
}

/** evidenceOfRun is a run's evidence as the card and run lines show it: a reviewer shows none, a legacy or old run says so. */
export function evidenceOfRun(store: SealStore, run: RunRecord, now: number): EvidenceView | undefined {
  const ended = run.endedAt;
  const write = !!run.delegation && !run.legacy && ended !== undefined && ended >= store.since();
  const role = run.review ? "read" : write ? "write" : "predates";
  // A live write run has nothing sealed yet, so it reads as pending; any other live run shows none.
  if (ended === undefined && (run.review || !run.delegation || run.legacy)) return undefined;
  return evidenceView({
    seals: store.forRun(run.id),
    endedAt: ended ?? now,
    now,
    role: ended === undefined ? "write" : role,
  });
}
