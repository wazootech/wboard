import { ACTIVITIES, EVENT_KINDS } from "@/core/log/enums.ts";
import type { ReadEvent } from "@/core/log/types.ts";
import type { SessionSpend } from "@/core/spend.ts";

/** RunProjection is one run's recorded transitions: its last state, and the terminal code once it ended. */
export interface RunProjection {
  run: string;
  task: string | null;
  state: "claimed" | "running" | "waiting" | "blocked" | "completed" | "failed" | "stopped" | "lost";
  terminal: boolean;
  /** The `seq` of the last event applied. */
  seq: number;
}

/** Rebuilt is a projection and how many events it skipped because their kind or code is one this reader does not know. */
export interface Rebuilt<T> {
  value: T;
  skipped: number;
}

const KNOWN = new Set<string>(EVENT_KINDS);
const ACTIVITY = new Set<string>(ACTIVITIES);
const RUN_END = /^run_(completed|failed|stopped|lost)$/;
const STATE: Record<string, RunProjection["state"]> = {
  run_claimed: "claimed",
  run_started: "running",
  run_waiting_recorded: "waiting",
};

/** rebuildRuns folds the log's run events into each run's recorded state. Unknown kinds and codes are skipped and counted. */
export function rebuildRuns(events: ReadonlyArray<ReadEvent>): Rebuilt<Map<string, RunProjection>> {
  const runs = new Map<string, RunProjection>();
  let skipped = 0;
  for (const event of events) {
    const { kind, subject } = event;
    if (typeof kind !== "string" || !KNOWN.has(kind)) {
      skipped++;
      continue;
    }
    const run = subject.run_id;
    if (run === null) continue;
    let state = STATE[kind];
    if (kind === "run_activity_changed") {
      if (typeof event.activity !== "string" || !ACTIVITY.has(event.activity)) {
        skipped++;
        continue;
      }
      if (event.activity === "blocked") state = "blocked";
    }
    const ended = RUN_END.exec(kind);
    if (ended) {
      // Only the run's own four codes count, and the code must agree with the kind.
      if (event.terminal_code !== ended[1]) {
        skipped++;
        continue;
      }
      state = ended[1] as RunProjection["state"];
    }
    if (!state) continue;
    runs.set(run, {
      run,
      task: subject.work_item,
      state,
      terminal: !STATE[kind] && kind !== "run_activity_changed",
      seq: event.seq,
    });
  }
  return { value: runs, skipped };
}

/** TaskSpendProjection is one task's settled spend from the log. `cents` is the known subtotal; unknown runs add to `unknown`, never to it. */
export interface TaskSpendProjection {
  cents: number;
  unknown: number;
}

/** SpendRebuild is spend per task, plus the subtotal and unknown count of sessions the log has not settled. */
export interface SpendRebuild {
  tasks: Map<string, TaskSpendProjection>;
  /** Live sessions (no `endedAt`) read from the usage snapshot, which the log does not yet settle. */
  live: TaskSpendProjection;
}

/**
 * rebuildSpend adds `spend_recorded` events from the log to the live readings in the usage snapshot. A null `cents`
 * is unknown, never zero. A snapshot session the log already settled is not counted twice. The log has no backfill:
 * a session that ended before the log began, or was recorded again after its first end, differs from the table.
 */
export function rebuildSpend(
  events: ReadonlyArray<ReadEvent>,
  usage: ReadonlyArray<SessionSpend>,
): Rebuilt<SpendRebuild> {
  const tasks = new Map<string, TaskSpendProjection>();
  const live: TaskSpendProjection = { cents: 0, unknown: 0 };
  const add = (into: TaskSpendProjection, cents: unknown) => {
    if (typeof cents === "number") into.cents += cents;
    else into.unknown++;
  };
  let skipped = 0;
  for (const event of events) {
    if (typeof event.kind !== "string" || !KNOWN.has(event.kind)) skipped++;
    else if (event.kind === "spend_recorded" && event.subject.work_item) {
      const task = tasks.get(event.subject.work_item) ?? { cents: 0, unknown: 0 };
      add(task, event.detail.cents);
      tasks.set(event.subject.work_item, task);
    }
  }
  for (const spend of usage) if (spend.endedAt === undefined) add(live, spend.unknown ? null : spend.cents);
  return { value: { tasks, live }, skipped };
}
