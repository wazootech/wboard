import type Anthropic from "@anthropic-ai/sdk";
import type { NativeStatus, Usage } from "@/backend/contract.ts";

type Session = Anthropic.Beta.Sessions.BetaManagedAgentsSession;

/** TaskRef is a task split into the parts a GitHub URL needs. */
export interface TaskRef {
  owner: string;
  repo: string;
  number: number;
}

/** parseTask splits a lower-case `owner/repo#123`, or returns undefined for anything else. */
export function parseTask(task: string): TaskRef | undefined {
  const match = /^([a-z0-9][a-z0-9-]*)\/([a-z0-9._-]+)#(\d+)$/.exec(task);
  if (!match) return undefined;
  return { owner: match[1]!, repo: match[2]!, number: Number(match[3]) };
}

/**
 * statusOf reads a Managed Agents session as a NativeStatus. Managed Agents never reports a session done on its own:
 * it idles after its work. `idleReason` is the last `session.status_idle` stop reason, which tells waiting from blocked.
 */
export function statusOf(session: Pick<Session, "status">, idleReason?: string): NativeStatus {
  switch (session.status) {
    case "rescheduling":
      return { state: "starting", reason: "rescheduling" };
    case "running":
      return { state: "running" };
    case "idle":
      return { state: "idle", reason: idleReason, ...(idleReason === "refusal" && { failed: true }) };
    case "terminated":
      return { state: "ended" };
  }
}

const whole = (value: number | null | undefined) => Math.max(0, Math.round(value ?? 0));

/** usageOf reads a session's cumulative usage. Cost is the list cost in cents, which Managed Agents rounds to a cent. */
export function usageOf(session: Pick<Session, "usage">): Usage {
  const usage = session.usage;
  const cache = usage.cache_creation;
  const cents = Number(usage.list_cost?.amount);
  return {
    inputTokens: whole(usage.input_tokens),
    outputTokens: whole(usage.output_tokens),
    cacheReadTokens: whole(usage.cache_read_input_tokens),
    cacheWriteTokens: whole(cache?.ephemeral_1h_input_tokens) + whole(cache?.ephemeral_5m_input_tokens),
    activeSeconds: whole(usage.active_seconds),
    ...(Number.isFinite(cents) && usage.list_cost && { cents: whole(cents) }),
  };
}

/** sessionUrl is where a person can watch a session in the Claude Console. */
export const sessionUrl = (id: string): string =>
  `https://platform.claude.com/workspaces/default/agents/sessions/${encodeURIComponent(id)}`;
