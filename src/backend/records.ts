import type { BackendAdapter } from "@/backend/contract.ts";
import type { SessionRecord } from "@/core/session.ts";
import type { SessionSpend } from "@/core/spend.ts";

/** SESSION_CAP_CENTS is each cloud session's hard spend cap: $5, as decided on #39 (caps per person and org are #81). */
export const SESSION_CAP_CENTS = 500;

/** CLOUD_HARNESS is how a cloud session shows on the board and in spend. */
export const CLOUD_HARNESS = "claude-managed";

/** Pilot is the signed-in person a cloud session acts for. */
export interface Pilot {
  userId: number;
  login: string;
}

/** newRecord is the registry record a cloud Start reserves, before the paid session exists. */
export function newRecord(
  pilot: Pilot,
  adapter: BackendAdapter,
  task: string,
  model: string,
  now: number,
): SessionRecord {
  return {
    id: `ws_${crypto.randomUUID()}`,
    task,
    userId: pilot.userId,
    pilot: pilot.login,
    githubActor: pilot.login,
    adapter: adapter.id,
    harness: "claude",
    model,
    payer: "org",
    nativeId: "",
    state: "starting",
    capabilities: adapter.capabilities,
    budgetCents: SESSION_CAP_CENTS,
    // One intent per person, task, and minute: a double click or a retry within it starts nothing new (#91).
    intentKey: `${pilot.userId}|${task}|${Math.floor(now / 60_000)}`,
    startedAt: now,
    heartbeatAt: now,
  };
}

/** openingSpend is a session's spend line at start, so the board shows its cap before any usage comes in. */
export function openingSpend(record: SessionRecord, nativeId: string): SessionSpend {
  return {
    session: nativeId,
    task: record.task,
    userId: record.userId,
    login: record.pilot,
    payer: record.payer,
    model: record.model,
    harness: CLOUD_HARNESS,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    activeSeconds: 0,
    cents: 0,
    capCents: record.budgetCents,
    startedAt: record.startedAt,
  };
}
