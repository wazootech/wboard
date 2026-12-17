import { isFinal, type SessionState } from "@/core/lifecycle.ts";
import type { EventKind } from "@/core/log/enums.ts";
import type { EventDraft } from "@/core/log/types.ts";
import { failureReasonOf } from "@/core/run-events.ts";
import type { SessionRecord } from "@/core/session.ts";
import type { SessionSpend } from "@/core/spend.ts";
import type { EventLog } from "@/worker/event-log.ts";

/** RunLog is what the session and spend stores tell the log, inside the transaction of the write they record. */
export interface RunLog {
  /** atomically runs a store's write and its appends together, so a failed append rolls the write back. */
  atomically<T>(work: () => T): T;
  /** claimed records a new run and the budget reserved for it. */
  claimed(record: SessionRecord): void;
  /** moved records what changed between two readings of one run. */
  moved(before: SessionRecord, after: SessionRecord): void;
  /** settled records a run's final spend, once. */
  settled(spend: SessionSpend): void;
}

/** quietLog records nothing, for a store with no log. */
export const quietLog: RunLog = { atomically: (work) => work(), claimed() {}, moved() {}, settled() {} };

const ENDS: Partial<Record<SessionState, EventKind>> = {
  completed: "run_completed",
  failed: "run_failed",
  stopped: "run_stopped",
  lost: "run_lost",
};

/** RunEvents appends the run and spend events of #195 for today's cloud sessions. It keys people on profile IDs only. */
export class RunEvents implements RunLog {
  constructor(
    private readonly log: EventLog,
    /** The profile minted for a GitHub account ID here, if any. */
    private readonly profileOf: (userId: number) => string | undefined,
    /** The wboard run ID of a backend session ID, if one is registered. */
    private readonly runOf: (nativeId: string) => string | undefined,
  ) {}

  atomically<T>(work: () => T): T {
    return this.log.transactionSync(work);
  }

  private draft(kind: EventKind, who: number, run: string | null, task: string, at: number, over: Partial<EventDraft>) {
    const draft: EventDraft = {
      kind,
      actor: { kind: "system", profile_id: this.profileOf(who) ?? null, agent_profile_id: null },
      subject: {
        work_item: task,
        run_id: run,
        attempt_id: null,
        delegation_id: null,
        message_id: null,
        verdict_id: null,
        checkpoint_id: null,
        target_run_id: null,
        supersedes_seq: null,
      },
      terminal_code: null,
      failure_reason: null,
      activity: null,
      definition_hash: null,
      observed_at: at,
      detail: {},
      content_hashes: [],
      sensitive: null,
      ...over,
    };
    this.log.append(draft);
  }

  claimed(run: SessionRecord): void {
    const { id, task, userId, startedAt: at } = run;
    const human = {
      actor: { kind: "human" as const, profile_id: this.profileOf(userId) ?? null, agent_profile_id: null },
    };
    this.draft("run_claimed", userId, id, task, at, { ...human, detail: { adapter: run.adapter } });
    const detail = { cents: run.budgetCents, payer: run.payer };
    this.draft("budget_reserved", userId, id, task, at, { ...human, detail });
  }

  moved(before: SessionRecord, after: SessionRecord): void {
    const { id, task, userId, state } = after;
    const at = after.endedAt ?? after.heartbeatAt;
    const emit = (kind: EventKind, over: Partial<EventDraft> = {}) =>
      this.draft(kind, userId, id, task, at, { detail: { state }, ...over });
    // A run starts once: when its backend session first shows, or it first runs, while it is still starting.
    const starts = before.state === "starting" && !before.nativeId && (after.nativeId || state === "running");
    if (starts && !isFinal(state)) emit("run_started");
    if (before.state === state) return;
    if (state === "waiting") emit("run_waiting_recorded");
    else if (state === "blocked") emit("run_activity_changed", { activity: "blocked" });
    else if (ENDS[state]) {
      const { endedBy, reason } = after;
      const failure = failureReasonOf(state, endedBy, reason);
      const actor = {
        kind: endedBy === "stop" ? ("human" as const) : ("system" as const),
        profile_id: this.profileOf(userId) ?? null,
        agent_profile_id: null,
      };
      emit(ENDS[state], { terminal_code: state as "completed", failure_reason: failure, actor });
    }
  }

  settled(spend: SessionSpend): void {
    const { session, task, userId, payer, cents } = spend;
    const run = this.runOf(session) ?? null;
    const at = spend.endedAt ?? spend.startedAt;
    this.draft("budget_settled", userId, run, task, at, { detail: { cents, payer } });
    const { model, inputTokens: input_tokens, outputTokens: output_tokens } = spend;
    this.draft("spend_recorded", userId, run, task, at, {
      detail: { cents, payer, model, input_tokens, output_tokens },
    });
  }
}
