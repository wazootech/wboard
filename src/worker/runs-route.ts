import type { RunRecord } from "@/core/run.ts";
import type { CardEvidence } from "@/core/seal/view.ts";
import { evidenceParts, reviewParts } from "@/worker/card-parts.ts";
import { type CardRepos, UNREGISTERED } from "@/worker/card-repos.ts";
import { projected, type RecordFor, shownReviews } from "@/worker/card-shown.ts";
import { failureLines } from "@/worker/run-failure.ts";
import type { DelegationStore } from "@/worker/delegations.ts";
import type { EventLog } from "@/worker/event-log.ts";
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
 * handleRuns answers `/internal/runs/` (and `/internal/sessions/`, its alias):
 *
 * - `GET ?task=<task>` lists a task's runs, `GET ?live` the runs that have not ended, and
 *   `GET ?unreviewed=<adapter>` that adapter's recent writers whose review never started (#150),
 *   `GET ?unacted=<adapter>` its reviewers wboard has yet to act on, and `GET ?reviews` each task's review (#158), as
 *   `Projected<Record<string, CardReview>>`; `GET ?evidence` each task's latest writer's evidence (#313), likewise; `GET ?failures` why each
 *   task's latest writer failed (#536).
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
  repos: CardRepos = UNREGISTERED,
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
      const placed = reviewParts(store.reviewRuns(), repos);
      const shown = shownReviews(placed, (id) => store.get(id), log, recordFor);
      return json(200, projected(shown, log));
    }
    if (url.searchParams.has("evidence")) {
      const placed = evidenceFor ? evidenceParts(store.writers(), repos, evidenceFor) : { data: {}, at: {}, parts: [] };
      return json(200, projected(placed, log));
    }
    if (url.searchParams.has("failures")) {
      const recent = [...store.writers(), ...store.reviewRuns()].sort((a, b) => a.startedAt - b.startedAt);
      return json(200, projected({ data: failureLines(recent, repos), at: {}, parts: [] }, log));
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
