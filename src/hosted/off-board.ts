import { githubUrl } from "@/core/scm/github.ts";
import { parseTask } from "@/backend/managed-agents-map.ts";
import type { CardReview } from "@/backend/review-policy/card.ts";
import type { Column } from "@/core/board.ts";
import type { Moved } from "@/worker/placed.ts";
import type { CardEvidence } from "@/core/seal/view.ts";
import type { TaskSpend } from "@/core/spend.ts";

/**
 * A merge that closes its issue takes the card off the board, so a person's own decisions that can still be
 * overridden are listed apart (#439). Only the person the run acted for is sent one: it may name a private repository.
 */

/**
 * OffBoard is what no card shows: a decision the viewer may record an override of, or what a shown card's own name
 * said that the card no longer does (#250).
 */
export interface OffBoard {
  task: string;
  url: string;
  /** note says why the records are listed here; without one the entry is only an override to record. */
  note?: string;
  /**
   * review carries no reason on an entry with no note: it can name a private file, and the preview gives it after
   * reading the role.
   */
  review?: Partial<CardReview>;
  spend?: TaskSpend;
  evidence?: CardEvidence;
}

/** MOVED_NOTE says why records are listed apart from their card. */
export const MOVED_NOTE = "May be from a repository that had this name.";

/** OFF_BOARD_MAX bounds the list: the newest are kept. */
export const OFF_BOARD_MAX = 10;

/** cardReviews is the reviews as a card may carry them: without whom a run acted for. */
export const cardReviews = (reviews: ReadonlyMap<string, CardReview>): Map<string, CardReview> =>
  new Map([...reviews].map(([task, { overrideFor: _server, ...review }]) => [task, review]));

/** shownIds are the work items with a card on the page, which hides the done column. */
const shownIds = (columns: readonly Column[]) =>
  new Set(columns.flatMap((c) => (c.name === "done" ? [] : c.cards.map((card) => card.task.id))));

const issueUrl = (task: string) => {
  const ref = parseTask(task);
  return ref && githubUrl(`${ref.owner}/${ref.repo}/issues/${ref.number}`);
};

const sum = (a: TaskSpend | undefined, b: TaskSpend): TaskSpend =>
  a ? { cents: a.cents + b.cents, sessions: [...a.sessions, ...b.sessions] } : b;

/** Reads are the card reads, each with what moved off the card of its own name. */
export interface Reads {
  spend: { moved?: Moved<TaskSpend>[] };
  reviews: { data: ReadonlyMap<string, CardReview>; moved?: Moved<CardReview>[] };
  evidence: { moved?: Moved<CardEvidence>[] };
}

/**
 * movedOf lists what the viewer saw on a shown card's name and no shown card says now (#250). It is what that name's
 * card would have shown them, so it tells them nothing new.
 */
export function movedOf({ spend, reviews, evidence }: Reads, shown: ReadonlySet<string>): OffBoard[] {
  const items = new Map<string, OffBoard>();
  const each = <T>(moved: Moved<T>[] | undefined, add: (item: OffBoard, value: T) => void) => {
    for (const { task, on, value } of moved ?? []) {
      const url = issueUrl(task);
      if (!url || !shown.has(task) || (on !== undefined && shown.has(on))) continue;
      const item = items.get(task) ?? { task, url, note: MOVED_NOTE };
      items.set(task, item);
      add(item, value);
    }
  };
  each(spend.moved, (item, value) => (item.spend = sum(item.spend, value)));
  each(reviews.moved, (item, { overrideFor: _server, ...value }) => (item.review = value));
  each(evidence.moved, (item, value) => (item.evidence = value));
  return [...items.values()];
}

/** offBoard is the page's whole list: what moved, then the viewer's overridable decisions no card shows. */
export function offBoard(reads: Reads, columns: readonly Column[], userId: number | undefined): OffBoard[] {
  const moved = movedOf(reads, shownIds(columns));
  const listed = new Set(moved.map((item) => item.review?.override));
  // A decision that moved to a name with no card is still its owner's to override.
  const gone = new Map(
    (reads.reviews.moved ?? []).filter((m) => m.on === undefined).map((m) => [m.task, m.value] as const),
  );
  const decisions = [...offBoardOf(reads.reviews.data, columns, userId), ...offBoardOf(gone, columns, userId)];
  return [...moved, ...decisions.filter((item) => !listed.has(item.review?.override))];
}

/** offBoardOf picks the viewer's own decisions by account ID, never login, for work items no shown card has. */
export function offBoardOf(
  reviews: ReadonlyMap<string, CardReview>,
  columns: readonly Column[],
  userId: number | undefined,
): OffBoard[] {
  if (userId === undefined) return [];
  const shown = shownIds(columns);
  return [...reviews]
    .filter(([task, review]) => review.overrideFor?.userId === userId && !shown.has(task))
    .sort(([, a], [, b]) => b.overrideFor!.at - a.overrideFor!.at)
    .slice(0, OFF_BOARD_MAX)
    .flatMap(([task, { override, head }]) => {
      const url = issueUrl(task);
      return url ? [{ task, url, review: { override, head } }] : [];
    });
}
