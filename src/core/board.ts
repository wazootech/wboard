import { type CardReview, current } from "@/backend/review-policy/card.ts";
import type { TaskSpend } from "@/core/spend.ts";
import { boardStage, STAGES, type PresencePhase, type Stage } from "@/core/stage.ts";
import type { Task } from "@/core/task.ts";

/** Holder is who holds a task, as the board shows it. */
export interface Holder {
  login: string;
  /** The agent acting for the login, such as `codex`; absent for a person. */
  agent?: string;
  harness: string;
  /** The machine the session runs on. */
  machine?: string;
  /** The holder's session name, as it sent it. */
  session?: string;
  /** The live session's claude.ai link, when the holder sent one. */
  url?: string;
  phase: PresencePhase;
  note?: string;
  /** When the holder last sent a heartbeat, in milliseconds since the epoch. */
  seenAt: number;
  /** Whether the heartbeat is late enough that the holder may be gone. */
  stale: boolean;
}

/** Card is one task with its stage and holder. */
export interface Card {
  task: Task;
  stage: Stage;
  holder?: Holder;
  /** What recorded sessions on this task cost, at list price; absent when none were recorded. */
  spend?: TaskSpend;
  /** The task's latest review or fix (#158): where it stands, and why a person must decide when one must. */
  review?: CardReview;
}

/** Column is the cards in one stage. */
export interface Column {
  stage: Stage;
  cards: Card[];
}

const rank = (priority?: string) => {
  const match = /([0-9])/.exec(priority ?? "");
  return match ? Number(match[1]) : 9;
};

/** byPriority sorts P0 first, then the most recently updated. */
export function byPriority(a: Task, b: Task): number {
  return rank(a.priority) - rank(b.priority) || b.updatedAt.localeCompare(a.updatedAt);
}

/** buildBoard groups tasks into stage columns, in board order, applying presence, recorded spend and reviews. */
export function buildBoard(
  tasks: Task[],
  holders: ReadonlyMap<string, Holder> = new Map(),
  spend: ReadonlyMap<string, TaskSpend> = new Map(),
  reviews: ReadonlyMap<string, CardReview> = new Map(),
): Column[] {
  const cards = tasks.toSorted(byPriority).map((task): Card => {
    const holder = holders.get(task.id);
    const found = reviews.get(task.id);
    const review = found && current(found, task.pull?.head);
    return {
      task,
      stage: boardStage(task, holder?.phase),
      holder,
      spend: spend.get(task.id),
      ...(review && { review }),
    };
  });
  return STAGES.map((stage) => ({ stage, cards: cards.filter((card) => card.stage === stage) }));
}
