import { parseAttemptReason } from "@/core/attempt.ts";
import { isFinal } from "@/core/lifecycle.ts";
import type { EventKind } from "@/core/log/enums.ts";
import type { Actor, EventDraft } from "@/core/log/types.ts";
import { failureReasonOf } from "@/core/run-events.ts";
import type { RunRecord } from "@/core/run.ts";
import type { SessionSpend } from "@/core/spend.ts";
import type { EventLog } from "@/worker/event-log.ts";
import { runFields } from "@/worker/record-refs.ts";
import { type ReviewEvent, reviewEvents } from "@/worker/review-events.ts";
import { claimDetail, ENDS, type RunLog } from "@/worker/run-log.ts";

/** SYSTEM is the actor of an event nobody caused by hand. It names no person: `profile_id` is null for every system event. */
const SYSTEM: Actor = { kind: "system", profile_id: null, agent_profile_id: null };

/** RunEvents appends the run and spend events of #195 for today's cloud sessions. It keys people on profile IDs only. */
export class RunEvents implements RunLog {
  constructor(
    private readonly log: EventLog,
    /** The profile of a GitHub account, minted if it has none, so a person's act always names who is accountable. */
    private readonly profileOf: (userId: number, login: string) => string,
    /** The wboard run of a backend session ID, if one is registered. */
    private readonly runOf: (nativeId: string) => RunRecord | undefined,
  ) {}

  atomically<T>(work: () => T): T {
    return this.log.transactionSync(work);
  }

  private human(userId: number, login: string): Actor {
    return { kind: "human", profile_id: this.profileOf(userId, login), agent_profile_id: null };
  }

  private draft(
    kind: EventKind,
    run: string | null,
    task: string,
    at: number,
    over: ReviewEvent["over"],
    dlg = "",
    attempt: string | null = null,
  ) {
    const subject = { work_item: task, run_id: run, attempt_id: attempt, delegation_id: dlg || null, message_id: null };
    const none = { verdict_id: null, checkpoint_id: null, target_run_id: null, supersedes_seq: null };
    this.log.append({
      kind,
      actor: SYSTEM,
      terminal_code: null,
      failure_reason: null,
      activity: null,
      definition_hash: null,
      observed_at: at,
      detail: {},
      content_hashes: [],
      sensitive: null,
      ...over,
      subject: { ...subject, ...none, ...runFields(this.log.sql, run, task), ...over.subject },
    });
  }

  private lastDecision(run: string): number | null {
    const sql = "SELECT MAX(seq) AS seq FROM events WHERE kind = 'gate_decided' AND run_id = ?";
    return (this.log.sql.exec(sql, run).toArray()[0]?.seq as number | null) ?? null;
  }

  /** claimed logs a person's Start as `human`; the cron's reviewer and fixer reservations (#140, #158) are `system`. */
  claimed(run: RunRecord): void {
    const { id, task, userId, pilot, startedAt: at } = run;
    const actor = run.review || run.fixes ? SYSTEM : this.human(userId, pilot);
    const definition_hash = run.definition?.hash ?? null;
    this.draft(
      "run_claimed",
      id,
      task,
      at,
      {
        actor,
        definition_hash,
        detail: claimDetail(run),
      },
      run.delegation,
    );
    const reserved = { actor, definition_hash, detail: { cents: run.budgetCents, payer: run.payer } };
    this.draft("budget_reserved", id, task, at, reserved, run.delegation);
    const first = (run.attempts ?? [])[0];
    if (!first) return;
    const detail = { ordinal: first.ordinal, start_reason: parseAttemptReason(first.reason) };
    this.draft("attempt_started", id, task, at, { actor, definition_hash, detail }, run.delegation, first.id);
  }

  moved(before: RunRecord, after: RunRecord): void {
    const { id, task, state } = after;
    const at = after.endedAt ?? after.heartbeatAt;
    const definition_hash = after.definition?.hash ?? null;
    const emit = (kind: EventKind, over: Partial<EventDraft> = {}) =>
      this.draft(kind, id, task, at, { detail: { state }, definition_hash, ...over }, after.delegation);
    // A run starts when its backend session first shows, and again at each move back into running. The start is
    // not logged twice: a backend ID that arrives after the move to running, or a move after the ID, adds nothing.
    const first = before.state === "starting" && !before.nativeId && Boolean(after.nativeId);
    const resumed =
      state === "running" && before.state !== "running" && !(before.state === "starting" && before.nativeId);
    if ((first || resumed) && !isFinal(state)) emit("run_started");
    // The gate and the merge happen after the reviewer ended, at this update's time, not at its `endedAt`.
    for (const event of reviewEvents(before, after)) {
      // A decision after one that waited for checks supersedes it (#140).
      const waited = event.kind === "gate_decided" && before.review?.waiting;
      const subject = { ...event.over.subject, ...(waited && { supersedes_seq: this.lastDecision(id) }) };
      const over = { detail: { state }, definition_hash, ...event.over };
      this.draft(event.kind, id, task, after.heartbeatAt, { ...over, subject }, after.delegation);
    }
    if (before.state === state) return;
    if (state === "waiting") emit("run_waiting_recorded");
    else if (state === "blocked") emit("run_activity_changed", { activity: "blocked" });
    else if (ENDS[state]) {
      const { endedBy, cause } = after;
      const actor = endedBy === "stop" ? this.human(after.userId, after.pilot) : SYSTEM;
      const failure_reason = failureReasonOf(endedBy, cause);
      const over = { terminal_code: state as "completed", failure_reason, actor };
      emit(ENDS[state], over);
      const last = after.attempts[after.attempts.length - 1];
      if (!last) return;
      const kind = state === "completed" ? "attempt_completed" : "attempt_failed";
      this.draft(
        kind,
        id,
        task,
        at,
        { ...over, definition_hash, detail: { ordinal: last.ordinal } },
        after.delegation,
        last.id,
      );
    }
  }

  /** settled logs a run's final spend. What the harness did not report is null, never zero (ARCHITECTURE §5). */
  settled(spend: SessionSpend): void {
    const { session, task, payer, unknown } = spend;
    const found = this.runOf(session);
    const run = found?.id ?? null;
    const definition_hash = found?.definition?.hash ?? null;
    const at = spend.endedAt ?? spend.startedAt;
    const cents = unknown ? null : spend.cents;
    this.draft("budget_settled", run, task, at, { definition_hash, detail: { cents, payer } });
    const [input_tokens, output_tokens] = unknown === "usage" ? [null, null] : [spend.inputTokens, spend.outputTokens];
    // A key is written only for what the run proved, so a run without it logs as it did before.
    const { billing, ranModel } = spend;
    const proved = { ...(billing && { billing }), ...(ranModel && { ran_model: ranModel }) };
    this.draft("spend_recorded", run, task, at, {
      definition_hash,
      detail: { cents, payer, model: spend.model, input_tokens, output_tokens, ...proved },
    });
  }
}
