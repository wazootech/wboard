import { agentFor } from "@/agent/registry.ts";
import { Said } from "@/core/scm/transient.ts";
import type { BackendAdapter, StartSpec } from "@/backend/contract.ts";
import { liveRefusal } from "@/worker/reserve.ts";
import { goalFor } from "@/backend/goal.ts";
import { branchFor } from "@/core/task.ts";
import { type HostPlace, hostMeta } from "@/backend/host-adapter.ts";
import { newRecord, openingSpend } from "@/backend/records.ts";
import { stopIfEnded } from "@/backend/review-policy/retract.ts";
import { firstAttempt } from "@/core/attempt.ts";
import { stateFromNative } from "@/core/lifecycle.ts";
import type { DefinitionStamp } from "@/core/definition/types.ts";
import type { RunRecord } from "@/core/run.ts";
import type { RolePick, RoleResolver } from "@/hosted/factory-role.ts";
import { forRole, grantHash } from "@/hosted/role-terms.ts";
import { type NoteRepository, startReads } from "@/hosted/note-repository.ts";
import type { Session } from "@/hosted/session.ts";
import { FactoryRefused, type OwnRead } from "@/hosted/factory-stamp.ts";
import { recordRefusal, reserveRun, TermsChanged, withStamp } from "@/hosted/start-reserve.ts";
import type { PresenceClient } from "@/presence/client.ts";
import type { PresenceInput } from "@/presence/types.ts";
import type { ChangedTerms, StartRequest } from "@/web/actions.ts";
import type { Internal } from "@/worker/internal.ts";
import { ourWords } from "@/backend/our-words.ts";

/** HOST_MODEL is the model a writer on a person's host runs on (#256). */
export const HOST_MODEL = "claude-sonnet-5-5";

/** HostStartDeps is what starting a writer run on one of a person's hosts needs. */
export interface HostStartDeps {
  session: Session;
  /** adapter is the host adapter. */
  adapter: BackendAdapter;
  internal: Internal;
  /** presence is the org's presence API as the signed-in person, so the lease is theirs. */
  presence: PresenceClient;
  now: () => number;
  /** stamp reads the definition identity a new delegation is granted under (#303). */
  stamp?: (task?: string, commit?: string, own?: OwnRead) => Promise<DefinitionStamp | undefined>;
  /** role resolves a factory role of the task's repository; absent while `WBOARD_FACTORY` is off. */
  role?: RoleResolver;
  /** note reads the work item's repository before the run is reserved (#250). */
  note?: NoteRepository;
  /** held makes a headless Start grant only the terms its card showed: without their hash it starts nothing. */
  held?: boolean;
  /** look takes the place and role a Start would use instead of starting, for the terms before the click. */
  look?: (place: HostPlace, pick?: RolePick) => Promise<void>;
}

const lease = (record: RunRecord, place: HostPlace): PresenceInput => ({
  task: record.task,
  session: record.id,
  harness: place.harness,
  agent: agentFor(place.harness).agent,
  machine: place.machine,
  activity: "coding",
  note: `${place.machine} · ${record.model}`,
});

/**
 * hostStart starts a writer run on one of the signed-in person's hosts, as part of the review loop (#256). Like a cloud
 * Start, it reserves a run record first, billed to the person, whose own subscription runs it; then it claims the
 * task as the person and sends the host the run. Its done report then gets a reviewer on the same host. Anything that
 * fails after the reservation leaves the record failed and the task free. The run needs a granted delegation (#265):
 * `delegation` names one, and without it Start grants a thin self-delegation for this run before reserving.
 */
export async function hostStart(
  deps: HostStartDeps,
  place: HostPlace,
  task: string,
  delegation?: string,
  supersedes?: string,
  pick?: RolePick,
  termsHash?: string,
): Promise<void> {
  const { session, adapter, internal } = deps;
  if (session.userId === undefined) throw new Said("sign out and in again to start runs on your hosts");
  const pilot = { userId: session.userId, login: session.login };
  // A role's model wins over the host default.
  const model = pick?.model ?? HOST_MODEL;
  const fresh = newRecord({ pilot, task, model, payer: "personal" }, adapter, deps.now());
  // A role is part of the intent: another role on the same model in the same minute is not a double click.
  const bare = pick ? { ...fresh, intentKey: `${fresh.intentKey}|${pick.name}|${pick.promptHash}` } : fresh;
  // The attempt is built after the harness and place are known, so it names them from the start.
  const factoryRole = pick && { name: pick.name, sha: pick.sha, promptHash: pick.promptHash };
  const placed = { ...bare, harness: place.harness, meta: hostMeta(place), ...(factoryRole && { factoryRole }) };
  const wanted = { ...placed, attempts: [firstAttempt(placed)] };
  const terms = { ...(supersedes && { supersedes }), ...(termsHash !== undefined && { termsHash }) };
  const reads = startReads(deps.note, task);
  const shown = await withStamp(terms, deps.stamp, delegation, task, internal, pick?.sha, reads.own);
  const repo = await reads.repo();
  const reservation = await reserveRun(internal, wanted, [model], delegation, { ...shown, repo });
  if (reservation.kind === "existing") return;
  if (reservation.kind === "refused") throw new Said(`not started: ${reservation.reason}`);
  if (reservation.kind === "conflict")
    throw new Said(liveRefusal(task, reservation.holder, "run", repo !== undefined, reservation.stopping));
  const record = reservation.session;
  try {
    await deps.presence.put(lease(record, place));
    const { budgetCents, intentKey: idempotencyKey } = record;
    // The host builds its own prompt from the role; the goal is here only because every adapter is given one.
    const goal = goalFor(task, branchFor(task), budgetCents);
    const base = { task, goal, model, budgetCents, idempotencyKey };
    const instructions = pick && { role: pick.name, commit: pick.sha, hash: pick.promptHash };
    const spec: StartSpec = {
      ...base,
      role: { kind: "writer" },
      placedWith: hostMeta(place),
      ...(instructions && { instructions }),
    };
    const started = await adapter.start(spec);
    const move = { state: stateFromNative(started.status) };
    const updated = await internal.update(record.id, { nativeId: started.nativeId, meta: started.meta, move });
    // A retraction that landed while the run was starting already ended the record: stop the run.
    if (await stopIfEnded(adapter, internal, updated, started.nativeId)) return;
    await internal.recordSpend(openingSpend(record, started.nativeId));
  } catch (error) {
    const reason = ourWords(error, "the run did not start; try Start again").slice(0, 200);
    await internal.update(record.id, { move: { state: "failed", endedBy: "adapter", reason } });
    // Only a lease this run holds: by name it could be another run's.
    await internal.lease("release", { task, session: record.id }).catch(() => {});
    throw error;
  }
}

/** resolveRole names a role of the task's factory, or throws why it cannot start; with no factory source it refuses. */
function resolveRole(deps: HostStartDeps, task: string, role: string): Promise<RolePick> {
  if (!deps.role) throw new Said("factory roles are not turned on");
  return deps.role(task, role);
}

/** refused records a refused factory the way a Start without a role does, then rethrows whatever failed. */
const refused =
  (deps: HostStartDeps, task: string) =>
  async (error: unknown): Promise<never> => {
    if (error instanceof FactoryRefused) await recordRefusal(deps.internal, task, error);
    throw error;
  };

/**
 * startOnHost sends a Start for one of the person's hosts into the review loop when that host can run the harness
 * headless, and otherwise hands it to `plain`, which opens the harness on the host as before.
 */
export async function startOnHost(
  deps: HostStartDeps,
  request: StartRequest,
  plain: (request: StartRequest) => Promise<void>,
): Promise<ChangedTerms | undefined> {
  const runner = (await deps.presence.runners()).find((info) => info.id === request.runner);
  const headless = runner?.runs?.includes(request.harness) && deps.session.userId !== undefined;
  if (request.role && !headless) throw new Said("this host cannot run a role headless");
  if (request.role && !agentFor(request.harness).capabilities.runsRoles)
    throw new Said("a role runs on a claude-code harness only");
  if (request.role && !runner?.roles)
    throw new Said("this host is too old to deliver a role's instructions: update wboard");
  if (!runner || !headless) return plain(request).then(() => undefined);
  const place = { login: deps.session.login, machine: runner.machine, harness: request.harness };
  try {
    // The role is read at the default branch before anything is granted or reserved.
    const pick = request.role
      ? await resolveRole(deps, request.task, request.role).catch(refused(deps, request.task))
      : undefined;
    if (deps.look) return void (await deps.look(place, pick));
    if (deps.held && !request.termsHash) throw new Said("read the terms first: reload the page");
    const shown = request.termsHash === undefined ? undefined : grantHash(request.termsHash, request.role);
    await hostStart(deps, place, request.task, undefined, request.supersedes, pick, shown);
    return undefined;
  } catch (error) {
    // The open delegation refused this host run: name the term, so the page can offer to start with new terms.
    if (error instanceof TermsChanged) {
      const termsHash = forRole(error.view.termsHash, request.role);
      return { ...error.view, termsHash, changed: error.changed ?? ["terms"], reason: error.reason };
    }
    throw error;
  }
}
