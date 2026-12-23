import type Anthropic from "@anthropic-ai/sdk";
import type { NativeStatus } from "@/backend/contract.ts";
import { readReport, type SessionReport } from "@/backend/goal.ts";
import { statusOf } from "@/backend/managed-agents-map.ts";
import { readReview } from "@/backend/review-policy/read-review.ts";
import { findingsOf, readVerdict, refusalOf } from "@/backend/review-policy/verdict.ts";

/** Reading what a Managed Agents session said: its status and report, and a reviewer's findings. */

/**
 * readStatus reads the session, and once a turn has ended, the report line of the agent's last message and, for a
 * reviewer, the verdict line of its very last one. The message text itself is never kept.
 */
export async function readStatus(beta: Anthropic["beta"], nativeId: string): Promise<NativeStatus> {
  const session = await beta.sessions.retrieve(nativeId);
  if (session.status !== "idle") return statusOf(session);
  let reason: string | undefined;
  let report: SessionReport | undefined;
  let last: string | undefined;
  for await (const event of beta.sessions.events.list(nativeId, { order: "desc", limit: 50 })) {
    if (event.type === "agent.message" && !report) {
      const text = event.content.map((block) => (block.type === "text" ? block.text : "")).join("\n");
      last ??= text;
      report = readReport(text);
    }
    if (event.type === "session.status_idle") reason ??= event.stop_reason.type;
    if (reason && (report || event.type === "agent.message")) break;
  }
  const status = statusOf(session, reason);
  if (reason !== "end_turn") return status;
  const review = last === undefined ? undefined : readReview(last);
  const refused = review || last === undefined ? undefined : refusalOf(last);
  return { ...status, ...(refused && { reason: refused }), ...(report && { report }), ...(review && { review }) };
}

/** readFindings reads a reviewer's last message again and returns its findings, when it ends in an ITERATE verdict. */
export async function readFindings(beta: Anthropic["beta"], nativeId: string): Promise<string | undefined> {
  for await (const event of beta.sessions.events.list(nativeId, { order: "desc", limit: 50 })) {
    if (event.type !== "agent.message") continue;
    const text = event.content.map((block) => (block.type === "text" ? block.text : "")).join("\n");
    return readVerdict(text)?.verdict === "iterate" ? findingsOf(text) : undefined;
  }
  return undefined;
}
