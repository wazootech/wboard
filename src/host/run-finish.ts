import { hostReason, redact, SPOILED } from "@/agent/reason.ts";
import { agentFor } from "@/agent/registry.ts";
import { dollars, readReport } from "@/backend/goal.ts";
import { readReview } from "@/backend/review-policy/read-review.ts";
import { blockersOf, findingsOf, refusalOf } from "@/backend/review-policy/verdict.ts";
import { type Billing, runFacts } from "@/core/spend.ts";
import { deliverRun } from "@/host/deliver-run.ts";
import { type Asked, readDelivery } from "@/host/deliver-text.ts";
import type { RunResult } from "@/host/headless.ts";
import type { Place } from "@/host/plan.ts";
import type { RunDeps } from "@/host/run.ts";
import { loggable } from "@/host/stderr.ts";
import { type HostStatus, REASON_MAX, type RunMessage } from "@/presence/run-wire.ts";

/** How a headless run ended (#256): what it printed, read into the status the host reports. */

type Extra = Pick<HostStatus, "failed" | "report" | "review" | "blockers" | "usage" | "billing" | "ranModel">;

/** PAID is what a person reads about who pays for a run. */
const PAID: Record<Billing, string> = {
  api_key: "paid with your API key",
  unknown: "wboard can't tell who pays",
};

/** ended is the status of a run that ended for `reason`. */
export const ended = (id: string, reason: string, extra: Extra = {}): HostStatus => ({
  type: "status",
  id,
  state: "ended",
  reason: reason.slice(0, REASON_MAX),
  ...extra,
});

/** delivered has the host deliver a run's work, and reports it as the run's own `WBOARD: DONE` would be. */
async function delivered(
  message: RunMessage,
  place: Place,
  asked: Asked,
  heldOpen: boolean | undefined,
  usage: Extra,
  deps: RunDeps,
): Promise<HostStatus> {
  const { id } = message;
  const outcome = await deliverRun(message, place, asked, heldOpen, deps);
  if ("reason" in outcome) return ended(id, outcome.reason, { failed: true, ...usage });
  deps.log(`${id} on ${place.task}: delivered ${outcome.url}`);
  return ended(id, "end_turn", { report: { kind: "done", detail: outcome.url }, ...usage });
}

/** finish reads what a run printed: a reviewer's verdict, whose findings it keeps here, or a writer's report. */
export function finish(
  message: RunMessage,
  place: Place,
  { code, stdout, stderr, signal, heldOpen }: RunResult,
  seconds: number,
  deps: RunDeps,
  changed?: string,
): HostStatus | Promise<HostStatus> {
  const { id, harness, role } = message;
  const out = agentFor(harness).readResult(stdout);
  const billing = agentFor(harness).billing({ command: deps.config.host?.runs?.[harness] ?? [], stdout });
  const price = out.listCents === undefined ? "" : `${dollars(out.listCents)} at list price, `;
  if (price || billing !== "unknown") deps.log(`${id} on ${place.task} ended: ${price}${PAID[billing]}`);
  // Every host run still costs wboard nothing: counting API key spend is a later part of #397.
  const counted = out.usage ? { usage: { activeSeconds: seconds, ...out.usage, cents: 0 } } : {};
  // What every ending of this run tells the server: its counts, who pays, and the model that ran.
  const usage = { ...counted, ...runFacts({ billing, ranModel: out.model }) };
  // A reviewer that changed its clone is not read at all: no verdict, and no findings for a fixer (#396).
  if (changed) {
    deps.log(`${id} on ${place.task}: ${changed}`);
    return ended(id, changed, usage);
  }
  const { text, spoiled } = out;
  if (role.kind === "reviewer") {
    const review = readReview(text);
    if (review?.verdict === "iterate") deps.findings.save(place.repoDir, id, findingsOf(text));
    const blockers = blockersOf(text);
    if (review) return ended(id, "end_turn", { review, ...(blockers !== undefined && { blockers }), ...usage });
  } else {
    const { delivers } = agentFor(harness).capabilities;
    const good = code === 0 && !out.failed && !spoiled;
    const asked = delivers || !good ? undefined : readDelivery(text);
    if (asked) return delivered(message, place, asked, heldOpen, usage, deps);
    const report = readReport(text);
    // An agent that only edits files cannot have opened a pull request, so only that it is blocked is believed.
    if (report && (delivers || report.kind === "blocked")) return ended(id, "end_turn", { report, ...usage });
  }
  const refused = role.kind === "reviewer" ? refusalOf(text) : undefined;
  if (code === 0 && !out.failed && !spoiled) return ended(id, refused ?? "end_turn", usage);
  const exit = signal ? `exit code ${code}, signal ${signal}` : `exit code ${code}`;
  // An agent may print its errors on stdout, so stderr alone may say nothing.
  const reason = spoiled ? SPOILED : out.reason && hostReason(out.reason);
  const said = loggable(redact(stderr.trim()));
  const why = [reason && `reason: ${reason}`, said && `stderr: ${said}`].filter(Boolean).join("; ");
  deps.log(`${id} on ${place.task} failed (${exit}); ${why || "stderr: none"}`);
  return ended(id, spoiled ? SPOILED : `${harness} ended in an error (exit code ${code})`, { failed: true, ...usage });
}
