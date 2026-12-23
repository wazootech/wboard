import { hostReason, SPOILED } from "@/agent/reason.ts";
import { agentFor } from "@/agent/registry.ts";
import { dollars, readReport } from "@/backend/goal.ts";
import { readReview } from "@/backend/review-policy/read-review.ts";
import { blockersOf, findingsOf, refusalOf } from "@/backend/review-policy/verdict.ts";
import type { Config } from "@/config/types.ts";
import { ARGV_MAX, HEARTBEAT_MS, type RunProcess, type Running, type RunResult } from "@/host/headless.ts";
import { type Place, placeTask } from "@/host/plan.ts";
import { type PrepDeps, prepareRole } from "@/host/run-prep.ts";
import { emptyFolders } from "@/host/scratch.ts";
import { loggable } from "@/host/stderr.ts";
import { type HostStatus, REASON_MAX, type RunMessage } from "@/presence/run-wire.ts";

/**
 * A review-loop run on a person's host (#256). The host builds the prompt, runs the harness headless, reads the last
 * line itself, and reports only that reading and counts. The transcript, and a reviewer's findings, stay here.
 */

/** RunDeps is what handling a run touches, replaceable in tests. */
export interface RunDeps extends PrepDeps {
  config: Config;
  /** login is the login this host signed in as; runs for anyone else are refused. */
  login: string;
  process: RunProcess;
  /** running holds the runs in progress by ID, so a stop can end one. */
  running: Map<string, Running>;
  /** stopped holds each run being prepared by ID, true once the server ended it, so it never launches (#374). */
  stopped?: Map<string, boolean>;
  /**
   * confirm sends a reviewer's status and waits for the server to answer it, after any stop for an ended run (#388);
   * false when the server never did.
   */
  confirm?: (status: HostStatus) => Promise<boolean>;
  /** report sends a status to the server as the run goes. */
  report: (status: HostStatus) => void;
}

type Extra = Pick<HostStatus, "failed" | "report" | "review" | "blockers" | "usage">;

const ended = (id: string, reason: string, extra: Extra = {}): HostStatus => ({
  type: "status",
  id,
  state: "ended",
  reason: reason.slice(0, REASON_MAX),
  ...extra,
});

/** finish reads what a run printed: a reviewer's verdict, whose findings it keeps here, or a writer's report. */
function finish(
  message: RunMessage,
  place: Place,
  { code, stdout, stderr, signal }: RunResult,
  seconds: number,
  deps: RunDeps,
): HostStatus {
  const { id, harness, role } = message;
  const out = agentFor(harness).readResult(stdout);
  if (out.listCents !== undefined)
    deps.log(`${id} on ${place.task} ended: ${dollars(out.listCents)} at list price, paid by your subscription`);
  // Every host run counts as a subscription's, so it costs wboard nothing, until #397 records who paid.
  const usage = out.usage ? { usage: { activeSeconds: seconds, ...out.usage, cents: 0 } } : {};
  const { text, spoiled } = out;
  if (role.kind === "reviewer") {
    const review = readReview(text);
    if (review?.verdict === "iterate") deps.findings.save(place.repoDir, id, findingsOf(text));
    const blockers = blockersOf(text);
    if (review) return ended(id, "end_turn", { review, ...(blockers !== undefined && { blockers }), ...usage });
  } else {
    const report = readReport(text);
    if (report) return ended(id, "end_turn", { report, ...usage });
  }
  const refused = role.kind === "reviewer" ? refusalOf(text) : undefined;
  if (code === 0 && !out.failed && !spoiled) return ended(id, refused ?? "end_turn", usage);
  const exit = signal ? `exit code ${code}, signal ${signal}` : `exit code ${code}`;
  // An agent may print its errors on stdout, so stderr alone may say nothing.
  const reason = spoiled ? SPOILED : out.reason && hostReason(out.reason);
  const said = loggable(stderr.trim());
  const why = [reason && `reason: ${reason}`, said && `stderr: ${said}`].filter(Boolean).join("; ");
  deps.log(`${id} on ${place.task} failed (${exit}); ${why || "stderr: none"}`);
  return ended(id, spoiled ? SPOILED : `${harness} ended in an error (exit code ${code})`, { failed: true, ...usage });
}

/** LEFT_RUNNING is logged when a harness's output outlived it. */
export const LEFT_RUNNING =
  "output stayed open after the harness exited, so a process it started may still be running and can still write or push; wboard did not stop it";

/** UNCONFIRMED is why a reviewer is not launched when the server never answered for it. */
export const UNCONFIRMED = "the server never answered that the review is still wanted";

/** readying reports a run as running while it is prepared; a reviewer says it has not launched (#388). */
function readying({ id, role }: RunMessage, deps: RunDeps): () => void {
  const preparing = role.kind === "reviewer" && { preparing: true };
  return () => deps.report({ type: "status", id, state: "running", ...preparing });
}

/**
 * unanswered holds a reviewer until the server answered for it, however long it is disconnected, so a review that ended
 * is not launched. It returns the run's end when the server never answered.
 */
async function unanswered(message: RunMessage, deps: RunDeps): Promise<HostStatus | undefined> {
  const { id, role } = message;
  if (role.kind !== "reviewer" || !deps.confirm) return undefined;
  if (await deps.confirm({ type: "status", id, state: "running", preparing: true })) return undefined;
  deps.stopped?.delete(id);
  deps.log(`${id}: ${UNCONFIRMED}; not launching it`);
  return { ...ended(id, UNCONFIRMED, { failed: true }), preparing: true };
}

/**
 * handleRun runs one role headless and returns its final status. It refuses a run for another login, and a harness
 * with no `host.runs` command, which an interactive `harnesses` entry cannot stand in for.
 */
export async function handleRun(message: RunMessage, deps: RunDeps): Promise<HostStatus> {
  const { id, harness } = message;
  if (message.by !== deps.login) return ended(id, `this host runs only ${deps.login}'s runs`, { failed: true });
  const section = deps.config.host;
  const command = section?.runs?.[harness];
  if (!section || !command) {
    const reason = `this host has no headless command for ${harness}; add host.runs.${harness} to wboard.yml`;
    return ended(id, reason, { failed: true });
  }
  try {
    const place = placeTask({ org: deps.config.org, host: section }, message.task, deps.exists);
    const alive = () => deps.report({ type: "status", id, state: "running" });
    // A reviewer reports first: the server answers a run it ended with a stop, which can land while its material is read.
    const reading = readying(message, deps);
    if (message.role.kind === "reviewer") reading();
    deps.stopped?.set(id, false);
    const { cwd, prompt, env } = await prepareRole(message, place, { ...deps, alive: reading });
    const unconfirmed = await unanswered(message, deps);
    if (unconfirmed) return unconfirmed;
    const wasStopped = deps.stopped?.get(id) === true;
    deps.stopped?.delete(id);
    if (wasStopped) {
      deps.log(`${id} on ${place.task} was ended by the server before it started; not launching it`);
      return ended(id, "stopped", { failed: true });
    }
    const start = agentFor(harness).startRun({
      command,
      role: message.role.kind,
      prompt,
      cwd,
      task: place.task,
      model: message.model,
    });
    const { argv, input } = start;
    const length = argv.reduce((sum, part) => sum + part.length + 1, 0);
    if (length > ARGV_MAX) {
      const reason = `the ${message.role.kind}'s command line would be ${length} characters, past ${ARGV_MAX}; drop {prompt} from host.runs.${harness} so the prompt goes on stdin`;
      return ended(id, reason, { failed: true });
    }
    // No WBOARD_TASK: wboard's hooks leave the run alone, and the lease stays the one the server holds for it.
    const began = Date.now();
    const folders = emptyFolders(start.emptyFolders);
    const given = { ...start.env, ...folders.env, WBOARD_RUN: id, WBOARD_ROLE: message.role.kind, ...env };
    const running = deps.process(argv, cwd, given, input);
    deps.running.set(id, running);
    alive();
    const heartbeat = setInterval(alive, HEARTBEAT_MS);
    const result = await running.done.finally(() => {
      clearInterval(heartbeat);
      folders.remove();
    });
    const seconds = Math.max(0, Math.round((Date.now() - began) / 1000));
    if (result.heldOpen) deps.log(`${id} on ${place.task}: ${LEFT_RUNNING}`);
    const stopped = deps.running.get(id) !== running;
    deps.running.delete(id);
    return stopped ? ended(id, "stopped", { failed: true }) : finish(message, place, result, seconds, deps);
  } catch (error) {
    deps.stopped?.delete(id);
    return ended(id, error instanceof Error ? error.message : String(error), { failed: true });
  }
}

/** stopRun ends a run in progress, if this host has it. */
export function stopRun(id: string, running: Map<string, Running>, stopped?: Map<string, boolean>): void {
  const run = running.get(id);
  // A run whose program has ended is finished: it keeps its report while the last of its output is read.
  if (run?.exited?.()) return;
  running.delete(id);
  // A stop for a run still being prepared is remembered, so handleRun never launches it (#374).
  if (stopped?.has(id)) stopped.set(id, true);
  run?.kill();
}
