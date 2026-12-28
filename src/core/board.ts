import { type CardReview, current } from "@/backend/review-policy/card.ts";
import { type CardEvidence, evidenceOnCard } from "@/core/seal/view.ts";
import type { Payer, TaskSpend } from "@/core/spend.ts";
import type { Activity } from "@/core/activity.ts";
import { bindingKey } from "@/core/scm/check.ts";
import { GITHUB } from "@/core/scm/github.ts";
import { boardColumn, COLUMNS, type ColumnName } from "@/core/column.ts";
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
  activity: Activity;
  note?: string;
  /** Who the session says pays, or `unreported`. Absent for a person, and for a run, whose payer wboard recorded. */
  payer?: Payer | "unreported";
  /** When the holder last sent a heartbeat, in milliseconds since the epoch. */
  seenAt: number;
  /** Whether the heartbeat is late enough that the holder may be gone. */
  stale: boolean;
}

/** Stop is what a card offers the person who may stop its live runs (#537). Only they are sent one. */
export interface Stop {
  /** delegation is the approval a Stop withdraws, which ends every run under it. */
  delegation: string;
  /** runs is how many runs under it are live. */
  runs: number;
  /** host is the machine a host run is on; absent for a cloud run. */
  host?: string;
  /** stopping is true once the approval is withdrawn while a run has not ended. */
  stopping?: boolean;
}

/** Failure is why a work item's latest writer run failed, and its repository's keys when the run has them. */
export interface Failure {
  why: string;
  keys?: string[];
}

/** Card is one task with its column and holder. */
export interface Card {
  task: Task;
  column: ColumnName;
  holder?: Holder;
  /** What recorded sessions on this task cost, at list price; absent when none were recorded. */
  spend?: TaskSpend;
  /** The task's latest review or fix (#158): where it stands, and why a person must decide when one must. */
  review?: CardReview;
  /** The task's latest writer's evidence (#313), with its line worded against the pull request's live head. */
  evidence?: CardEvidence & { line?: string };
  /** What the viewer may stop here; only on a hosted board, for whoever started the run and org owners. */
  stop?: Stop;
  /** failed is why the latest writer run failed, in words anyone who sees the card may read (#536). */
  failed?: string;
}

/** Column is the cards in one board column. */
export interface Column {
  name: ColumnName;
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

/** ofRepository is false only for a failure known to be of another repository that had the card's name before. */
function ofRepository({ keys }: Failure, repoId?: string): boolean {
  return !keys || repoId === undefined || keys.includes(bindingKey({ provider: GITHUB, id: repoId }));
}

/** withFailures puts each work item's failure line on its card, unless the work already has a pull request. */
export function withFailures(columns: Column[], failed: ReadonlyMap<string, Failure>): Column[] {
  return columns.map(({ name, cards }) => ({
    name,
    cards: cards.map((card) => {
      const found = card.task.pull ? undefined : failed.get(card.task.id.toLowerCase());
      return found && ofRepository(found, card.task.repoId) ? { ...card, failed: found.why } : card;
    }),
  }));
}

/** recordsOnCard is a review and evidence as they show for a task, against its live pull request. */
export function recordsOnCard(
  task: Task,
  review?: CardReview,
  sealed?: CardEvidence,
): Pick<Card, "review" | "evidence"> {
  return {
    ...(review && { review: current(review, task.pull) }),
    ...(sealed && { evidence: evidenceOnCard(sealed, task.pull?.head) }),
  };
}

/** buildBoard groups tasks into columns, in board order, applying presence, recorded spend and reviews. */
export function buildBoard(
  tasks: Task[],
  holders: ReadonlyMap<string, Holder> = new Map(),
  spend: ReadonlyMap<string, TaskSpend> = new Map(),
  reviews: ReadonlyMap<string, CardReview> = new Map(),
  evidence: ReadonlyMap<string, CardEvidence> = new Map(),
): Column[] {
  const cards = tasks.toSorted(byPriority).map((task): Card => {
    const holder = holders.get(task.id);
    return {
      task,
      column: boardColumn(task, holder?.activity),
      holder,
      spend: spend.get(task.id),
      ...recordsOnCard(task, reviews.get(task.id), evidence.get(task.id)),
    };
  });
  return COLUMNS.map((name) => ({ name, cards: cards.filter((card) => card.column === name) }));
}
