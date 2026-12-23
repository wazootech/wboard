import { runFacts } from "@/core/spend.ts";
import type { BackendAdapter } from "@/backend/contract.ts";
import { HOST_ADAPTER, hostPlace } from "@/backend/host-adapter.ts";
import { firstAttempt } from "@/core/attempt.ts";
import type { RunRecord } from "@/core/run.ts";
import type { Payer, SessionSpend } from "@/core/spend.ts";

/** SESSION_CAP_CENTS is each cloud session's hard spend cap: $5, as decided on #39 (caps per person and org are #81). */
export const SESSION_CAP_CENTS = 500;

/** CLOUD_HARNESS is how a cloud session shows on the board and in spend. */
export const CLOUD_HARNESS = "claude-managed";

/** Pilot is the signed-in person a cloud session acts for. */
export interface Pilot {
  userId: number;
  login: string;
}

/** CloudIntent is what a person asked a cloud Start for: who, which task and model, and who pays. */
export interface CloudIntent {
  pilot: Pilot;
  task: string;
  model: string;
  payer: Payer;
  /** The delegation the run sits under (#192). A start with none is refused at reserve. */
  delegation?: string;
}

/** newRecord is the registry record a cloud Start reserves, before the paid session exists. */
export function newRecord(intent: CloudIntent, adapter: BackendAdapter, now: number): RunRecord {
  const { pilot, task, model, payer, delegation } = intent;
  const run: Omit<RunRecord, "attempts"> = {
    id: `ws_${crypto.randomUUID()}`,
    task,
    userId: pilot.userId,
    pilot: pilot.login,
    githubActor: pilot.login,
    adapter: adapter.id,
    kind: adapter.id === HOST_ADAPTER ? "local" : "cloud",
    harness: "claude",
    model,
    payer,
    nativeId: "",
    ...(delegation && { delegation }),
    state: "starting",
    capabilities: adapter.capabilities,
    budgetCents: SESSION_CAP_CENTS,
    // One intent per person, task, payer, and minute: a double click or a retry within it starts nothing new (#91),
    // and a confirmed retry on another payer is a new intent, not the failed one (#93).
    intentKey: `${pilot.userId}|${task}|${payer}|${model}|${Math.floor(now / 60_000)}`,
    startedAt: now,
    heartbeatAt: now,
  };
  return { ...run, attempts: [firstAttempt(run)] };
}

/** openingSpend is a session's spend line at start, so the board shows its cap before any usage comes in. */
export function openingSpend(record: RunRecord, nativeId: string): SessionSpend {
  return {
    session: nativeId,
    task: record.task,
    userId: record.userId,
    login: record.pilot,
    payer: record.payer,
    model: record.model,
    // A host run shows the harness it ran on that host (#256); every other backend's is the cloud's.
    harness: record.adapter === HOST_ADAPTER ? (hostPlace(record.meta)?.harness ?? record.harness) : CLOUD_HARNESS,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    activeSeconds: 0,
    cents: 0,
    capCents: record.budgetCents,
    startedAt: record.startedAt,
    ...runFacts(record),
    ...(record.delegation ? { delegation: record.delegation } : { legacy: true as const }),
  };
}
