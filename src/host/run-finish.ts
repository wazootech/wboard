import { hostReason, redact, SPOILED } from "@/agent/reason.ts";
import { agentFor } from "@/agent/registry.ts";
import { dollars, readReport } from "@/backend/goal.ts";
import { readReview } from "@/backend/review-policy/read-review.ts";
import { blockersOf, findingsOf, refusalOf } from "@/backend/review-policy/verdict.ts";
import type { RunResult } from "@/host/headless.ts";
import type { Place } from "@/host/plan.ts";
import type { RunDeps } from "@/host/run.ts";
import { loggable } from "@/host/stderr.ts";
import { type HostStatus, REASON_MAX, type RunMessage } from "@/presence/run-wire.ts";

/** How a headless run ended (#256): what it printed, read into the status the host reports. */

type Extra = Pick<HostStatus, "failed" | "report" | "review" | "blockers" | "usage">;

/** ended is the status of a run that ended for `reason`. */
export const ended = (id: string, reason: string, extra: Extra = {}): HostStatus => ({
  type: "status",
  id,
  state: "ended",
  reason: reason.slice(0, REASON_MAX),
  ...extra,
});

/** finish reads what a run printed: a reviewer's verdict, whose findings it keeps here, or a writer's report. */
export function finish(
  message: RunMessage,
  place: Place,
  { code, stdout, stderr, signal }: RunResult,
  seconds: number,
  deps: RunDeps,
  changed?: string,
): HostStatus {
  const { id, harness, role } = message;
  const out = agentFor(harness).readResult(stdout);
  if (out.listCents !== undefined)
    deps.log(`${id} on ${place.task} ended: ${dollars(out.listCents)} at list price, paid by your subscription`);
  // Every host run counts as a subscription's, so it costs wboard nothing, until #397 records who paid.
  const usage = out.usage ? { usage: { activeSeconds: seconds, ...out.usage, cents: 0 } } : {};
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
    const report = readReport(text);
    if (report) return ended(id, "end_turn", { report, ...usage });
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
