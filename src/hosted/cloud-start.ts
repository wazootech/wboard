import { Said } from "@/core/scm/transient.ts";
import type { BackendAdapter } from "@/backend/contract.ts";
import { liveRefusal } from "@/worker/reserve.ts";
import { goalFor } from "@/backend/goal.ts";
import { branchFor } from "@/core/task.ts";
import { parseTask } from "@/backend/managed-agents-map.ts";
import { stopIfEnded } from "@/backend/review-policy/retract.ts";
import { stateFromNative } from "@/core/lifecycle.ts";
import type { RunRecord } from "@/core/run.ts";
import { CLOUD_HARNESS, newRecord, openingSpend } from "@/backend/records.ts";
import type { ModelList } from "@/hosted/models.ts";
import type { OwnRead } from "@/hosted/factory-stamp.ts";
import { type NoteRepository, startReads } from "@/hosted/note-repository.ts";
import { reserveRun, type ShownTerms, withStamp } from "@/hosted/start-reserve.ts";
import type { Session } from "@/hosted/session.ts";
import type { PresenceClient } from "@/presence/client.ts";
import type { RunnerInfo } from "@/presence/runners.ts";
import type { PresenceInput } from "@/presence/types.ts";
import type { DefinitionStamp } from "@/core/definition/types.ts";
import type { Payer } from "@/core/spend.ts";
import type { Internal } from "@/worker/internal.ts";
import type { IssueSessionToken } from "@/worker/session-token.ts";
import { ourWords } from "@/backend/our-words.ts";

/** CLOUD_RUNNER is the host ID Start uses for a cloud session. Its harnesses are the models the org allows. */
export const CLOUD_RUNNER = "cloud";

/** CloudDeps is what starting a cloud session for one signed-in person needs. */
export interface CloudDeps {
  session: Session;
  adapter: BackendAdapter;
  internal: Internal;
  /** presence is the org's presence API as the signed-in person, so the lease is theirs. */
  presence: PresenceClient;
  /** models lists the models the org allows with the key that pays. */
  models: () => Promise<ModelList>;
  now: () => number;
  /** tools gives sessions the wboard MCP server at `url`, with a token issued for each session (#131). */
  tools?: { url: string; issue: IssueSessionToken };
  /** stamp reads the definition identity a new delegation is granted under (#303). */
  stamp?: (task?: string, commit?: string, own?: OwnRead) => Promise<DefinitionStamp | undefined>;
  /** note reads the work item's repository before the run is reserved (#250). */
  note?: NoteRepository;
}

/** cloudRunner is the cloud as an entry on the Start menu, offering each allowed model. */
export async function cloudRunner(deps: CloudDeps): Promise<RunnerInfo> {
  const { models } = await deps.models();
  return { id: CLOUD_RUNNER, login: deps.session.login, machine: "cloud", harnesses: models.map((model) => model.id) };
}

const lease = (record: RunRecord, url?: string): PresenceInput => ({
  task: record.task,
  session: record.id,
  harness: CLOUD_HARNESS,
  agent: "claude",
  machine: "cloud",
  activity: "coding",
  note: `cloud · ${record.model}`,
  ...(url && { url }),
});

/**
 * cloudStart starts a cloud session on a task as the signed-in person. It re-checks the model against the org's
 * allowlist, reserves the start so a repeat or a race pays for nothing (#91), claims the task as the person, and only
 * then starts the paid session. Anything that fails after the reservation leaves the session failed and the task free.
 * The run needs a granted delegation (#265): `delegation` names one, and without it Start grants a thin self-delegation
 * for this run before reserving.
 */
export async function cloudStart(
  deps: CloudDeps,
  task: string,
  model: string,
  payer: Payer = "org",
  delegation?: string,
  shown?: ShownTerms,
): Promise<void> {
  const { session, adapter, internal } = deps;
  if (session.userId === undefined) throw new Said("sign out and in again to start cloud runs");
  if (!parseTask(task)) throw new Said(`not a work item: ${task}`);
  const { models } = await deps.models();
  if (!models.some((choice) => choice.id === model)) throw new Said(`${model} is not allowed`);
  const pilot = { userId: session.userId, login: session.login };
  const bare = newRecord({ pilot, task, model, payer }, adapter, deps.now());
  const allowed = models.map((choice) => choice.id);
  const reads = startReads(deps.note, task);
  const stamped = await withStamp(shown ?? {}, deps.stamp, delegation, task, internal, undefined, reads.own);
  const repo = await reads.repo();
  const reservation = await reserveRun(internal, bare, allowed, delegation, { ...stamped, repo });
  if (reservation.kind === "existing") return;
  if (reservation.kind === "refused") throw new Said(`not started: ${reservation.reason}`);
  if (reservation.kind === "conflict")
    throw new Said(liveRefusal(task, reservation.holder, "cloud run", repo !== undefined, reservation.stopping));
  const record = reservation.session;
  const fail = async (reason: string) => {
    await internal.update(record.id, { move: { state: "failed", endedBy: "adapter", reason } });
    // Only a lease this run holds: by name it could be another run's.
    await internal.lease("release", { task, session: record.id }).catch(() => {});
  };
  try {
    await deps.presence.put(lease(record));
    const github = { token: session.accessToken, expiresAt: session.expiresAt };
    const goal = goalFor(task, branchFor(task), record.budgetCents);
    const tools = deps.tools && { url: deps.tools.url, token: (await deps.tools.issue(record)).token };
    const spec = {
      task,
      goal,
      model,
      budgetCents: record.budgetCents,
      github,
      idempotencyKey: record.intentKey,
      tools,
    };
    const started = await adapter.start(spec);
    const move = { state: stateFromNative(started.status) };
    const updated = await internal.update(record.id, {
      nativeId: started.nativeId,
      url: started.url,
      meta: started.meta,
      move,
    });
    // A retraction that landed while the session was starting already ended the record: stop it, hold no lease.
    if (await stopIfEnded(adapter, internal, updated, started.nativeId)) return;
    await deps.presence.put(lease(record, started.url));
    await internal.recordSpend(openingSpend(record, started.nativeId));
  } catch (error) {
    await fail(ourWords(error, "the session did not start; try Start again").slice(0, 200));
    throw error;
  }
}
