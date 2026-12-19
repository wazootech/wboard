import { firstAttempt } from "@/core/attempt.ts";
import type { RunRecord } from "@/core/run.ts";
import type { SessionSpend } from "@/core/spend.ts";
import { EventLog } from "@/worker/event-log.ts";
import { RunEvents } from "@/worker/run-events.ts";
import { RunStore } from "@/worker/runs.ts";
import { SpendStore } from "@/worker/spend.ts";
import { NOW } from "./event-draft.ts";
import { FakeAdapter } from "./fake-adapter.ts";
import { memorySql, SEEDED } from "./memory-sql.ts";

export const PROFILE = "prof_00000000-0000-4000-8000-000000000042";

/** world is a session store, a spend store, and a log on one in-memory database. Profiles are minted on first use. */
export function world() {
  const sql = memorySql();
  const log = new EventLog(
    sql,
    () => "acme",
    () => NOW,
  );
  const minted: number[] = [];
  const profileOf = (userId: number) => {
    minted.push(userId);
    return userId === 42 ? PROFILE : `prof_00000000-0000-4000-8000-${String(userId).padStart(12, "0")}`;
  };
  const events = new RunEvents(log, profileOf, (id) => sessions.byNativeId(id)?.id);
  const sessions = new RunStore(sql, () => NOW, events);
  const spend = new SpendStore(sql, () => NOW, events);
  return { sql, log, sessions, spend, minted };
}

export const session = (over: Partial<RunRecord> = {}): RunRecord => {
  const run = sessionBase(over);
  return over.attempts ? run : { ...run, attempts: [firstAttempt(run)] };
};

const sessionBase = (over: Partial<RunRecord>): RunRecord => ({
  id: "ws_1",
  task: "acme/app#7",
  userId: 42,
  pilot: "ada",
  adapter: "fake",
  kind: "cloud",
  attempts: [],
  harness: "claude",
  model: "model-a",
  payer: "org",
  delegation: SEEDED,
  nativeId: "",
  githubActor: "ada",
  state: "starting",
  capabilities: new FakeAdapter().capabilities,
  budgetCents: 500,
  intentKey: "intent-1",
  startedAt: NOW,
  heartbeatAt: NOW,
  ...over,
});

export const spent = (over: Partial<SessionSpend> = {}): SessionSpend => ({
  session: "sesn_1",
  task: "acme/app#7",
  userId: 42,
  login: "ada",
  payer: "org",
  model: "model-a",
  harness: "claude",
  inputTokens: 10,
  outputTokens: 20,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  activeSeconds: 3,
  cents: 42,
  startedAt: NOW,
  ...over,
});
