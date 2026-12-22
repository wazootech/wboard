import type { CardReview } from "@/backend/review-policy/card.ts";
import type { Inputs, Projected } from "@/core/log/inputs.ts";
import type { RunRecord } from "@/core/run.ts";
import type { CardEvidence } from "@/core/seal/view.ts";
import { type CardRecord, verdictPull } from "@/core/verdict/card-record.ts";
import type { CardKey } from "@/worker/card-key.ts";
import { cursorOf } from "@/worker/cursor.ts";
import type { DelegationStore } from "@/worker/delegations.ts";
import type { EventLog } from "@/worker/event-log.ts";
import { recordedAfterMerge } from "@/worker/override-checks.ts";
import { reservationResponse, reserveStart } from "@/worker/reserve.ts";
import type { RunUpdate } from "@/worker/run-update.ts";
import type { RunStore } from "@/worker/runs.ts";

/** RUNS_PATH is where the Worker reads and writes an org's run registry. It is never routed from outside. */
export const RUNS_PATH = "/internal/runs/";

/** OLD_RUNS_PATH is the prefix before the rename; the object answers it too. TODO(#329): remove after one release */
const OLD_RUNS_PATH = "/internal/sessions/";

/** isRunsPath says whether a path is under either runs prefix. */
export const isRunsPath = (path: string): boolean => path.startsWith(RUNS_PATH) || path.startsWith(OLD_RUNS_PATH);

const json = (status: number, body: unknown) => Response.json(body, { status });

const isRecord = (value: unknown): value is RunRecord => {
  const record = (value ?? {}) as Partial<RunRecord>;
  return (
    typeof record.id === "string" &&
    typeof record.task === "string" &&
    typeof record.userId === "number" &&
    typeof record.intentKey === "string" &&
    typeof record.delegation === "string" &&
    typeof record.state === "string" &&
    typeof record.startedAt === "number"
  );
};

/**
 * evidenceByTask is each task's evidence: the settlement of its latest run that is not a reviewer (#313). It needs no
 * review, so a lone writer whose seal failed still shows it.
 */
function evidenceByTask(
  store: RunStore,
  evidenceFor: (run: RunRecord) => CardEvidence | undefined,
  keyOf: CardKey,
): Record<string, CardEvidence> {
  const latest = new Map<string, RunRecord>();
  for (const run of store.writers()) {
    const key = keyOf(run.id, run.task);
    if (key === undefined) continue;
    const seen = latest.get(key);
    if (!seen || run.startedAt > seen.startedAt) latest.set(key, run);
  }
  const out: Record<string, CardEvidence> = {};
  for (const [task, run] of latest) {
    const evidence = evidenceFor(run);
    if (evidence) out[task] = evidence;
  }
  return out;
}

/** RecordFor reads the latest verdict record of a task's pull request (`owner/repo#n`), as the card shows it. */
type RecordFor = (task: string, pullRequest: string, runExists: boolean) => CardRecord | undefined;

/** withRecords joins each task's review with its pull request's latest verdict record (#323). */
function withRecords(
  reviews: Record<string, CardReview>,
  runOf: (runId: string) => RunRecord | undefined,
  recordFor?: RecordFor,
): Record<string, CardReview> {
  if (!recordFor) return reviews;
  const out: Record<string, CardReview> = {};
  for (const [task, review] of Object.entries(reviews)) {
    // Only the record of the run the card was built from shows: another round's result is not this card's.
    const id = review.runId;
    const run = id === undefined ? undefined : runOf(id);
    // The record is under the name the run started with, which a renamed repository's card no longer has.
    const own = run?.task ?? task;
    const pull = verdictPull(own, review.pullRequest);
    const record = pull === undefined || id === undefined ? undefined : recordFor(own, pull, run !== undefined);
    const { stale } = review;
    out[task] = record?.reviewerRunId === id ? { ...review, record: { ...record!, ...(stale && { stale }) } } : review;
  }
  return out;
}

/** withoutRecorded drops whom to offer an override off the board, once that person recorded it after the merge. */
function withoutRecorded(reviews: Record<string, CardReview>, log?: EventLog): Record<string, CardReview> {
  if (!log) return reviews;
  const recorded = recordedAfterMerge(log);
  for (const review of Object.values(reviews))
    if (review.override && recorded.has(review.override)) delete review.overrideFor;
  return reviews;
}

/**
 * handleRuns answers `/internal/runs/` (and `/internal/sessions/`, its alias):
 *
 * - `GET ?task=<task>` lists a task's runs, `GET ?live` the runs that have not ended, and
 *   `GET ?unreviewed=<adapter>` that adapter's recent writers whose review never started (#150),
 *   `GET ?unacted=<adapter>` its reviewers wboard has yet to act on, and `GET ?reviews` each task's review (#158), as
 *   `Projected<Record<string, CardReview>>`; `GET ?evidence` each task's latest writer's evidence (#313), likewise.
 * - `GET <id>` reads one run.
 * - `GET ?spend=<delegation>` returns that delegation's `DelegationSpend` (#268).
 * - `POST reserve` registers a run only if its intent and task are free (#91) and its delegation is granted (#265).
 *   There is no bare add: a run enters only through a reservation.
 * - `PATCH <id>` applies a RunUpdate and returns the run.
 */
export async function handleRuns(
  request: Request,
  store: RunStore,
  log?: EventLog,
  delegations?: DelegationStore,
  evidenceFor?: (run: RunRecord) => CardEvidence | undefined,
  recordFor?: RecordFor,
  keyOf: CardKey = (_, task) => task,
): Promise<Response> {
  const url = new URL(request.url);
  const prefix = url.pathname.startsWith(OLD_RUNS_PATH) ? OLD_RUNS_PATH : RUNS_PATH;
  const id = decodeURIComponent(url.pathname.slice(prefix.length));
  if (request.method === "GET" && id === "") {
    const spent = url.searchParams.get("spend");
    if (spent) {
      if (!delegations) return json(501, { error: "delegations are not available" });
      const d = delegations.get(spent);
      if (!d) return json(404, { error: "no such delegation" });
      return json(200, store.spendFor(d.id, d.effective.budgetCeilingCents.value));
    }
    const task = url.searchParams.get("task");
    if (task) return json(200, store.forTask(task, url.searchParams.get("for") ?? undefined));
    const adapter = url.searchParams.get("unreviewed");
    if (adapter) return json(200, store.unreviewed(adapter));
    const acting = url.searchParams.get("unacted");
    if (acting) return json(200, store.unacted(acting));
    if (url.searchParams.has("reviews")) {
      const reviews = withoutRecorded(store.reviews(keyOf), log);
      const data = withRecords(reviews, (id) => store.get(id), recordFor);
      const inputs: Inputs = { registry: { evaluatedAt: Date.now(), tasks: Object.keys(data).length } };
      const body: Projected<Record<string, CardReview>> = { cursor: cursorOf(log), inputs, data };
      return json(200, body);
    }
    if (url.searchParams.has("evidence")) {
      const data = evidenceFor ? evidenceByTask(store, evidenceFor, keyOf) : {};
      const inputs: Inputs = { registry: { evaluatedAt: Date.now(), tasks: Object.keys(data).length } };
      const body: Projected<Record<string, CardEvidence>> = { cursor: cursorOf(log), inputs, data };
      return json(200, body);
    }
    return url.searchParams.has("live")
      ? json(200, store.live())
      : json(400, { error: "name a work item or ask for live" });
  }
  if (request.method === "GET") {
    const record = store.get(id);
    return record ? json(200, record) : json(404, { error: "no such run" });
  }
  if (request.method === "POST" && id === "reserve") {
    const record: unknown = await request.json().catch(() => null);
    if (!isRecord(record)) return json(400, { error: "bad run record" });
    return reservationResponse(reserveStart(store, record, delegations));
  }
  if (request.method === "PATCH" && id !== "") {
    const change = ((await request.json().catch(() => null)) ?? {}) as RunUpdate;
    const record = store.update(id, change);
    return record ? json(200, record) : json(404, { error: "no such run" });
  }
  return json(405, { error: "method not allowed" });
}
