import type { HostStatus } from "@/presence/run-wire.ts";

/** oneLine drops control characters, such as ESC, from model-written text before it reaches the operator's console. */
const oneLine = (text: string): string => text.replace(/\p{Cc}/gu, "");

/**
 * runLine is the host log line for an ended run: why it ended, then the run's result when it printed one. A reviewer's
 * verdict with its BLOCKERS count (left out only when the reviewer wrote no valid count line) and summary; a writer's or
 * fixer's DONE or BLOCKED line. These are the short fields already sent to the board, never transcript text.
 */
export function runLine(id: string, status: HostStatus): string {
  const head = `${id} ${status.failed ? "failed" : "ended"}: ${status.reason ?? status.state}`;
  const { review, report, blockers } = status;
  if (review) {
    const count = blockers === undefined ? "" : `, BLOCKERS ${blockers}`;
    const summary = oneLine(review.summary);
    return `${head}; verdict ${review.verdict}${count}${summary ? `: ${summary}` : ""}`;
  }
  if (report) return `${head}; ${report.kind === "done" ? "DONE" : "BLOCKED"} ${oneLine(report.detail)}`;
  return status.failed ? head : `${head}; no readable result line`;
}
