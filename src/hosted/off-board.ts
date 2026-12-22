import { githubUrl } from "@/core/scm/github.ts";
import { parseTask } from "@/backend/managed-agents-map.ts";
import type { CardReview } from "@/backend/review-policy/card.ts";
import type { Column } from "@/core/board.ts";

/**
 * A merge that closes its issue takes the card off the board, so a person's own decisions that can still be
 * overridden are listed apart (#439). Only the person the run acted for is sent one: it may name a private repository.
 */

/** OffBoard is a decision the viewer may record an override of, whose work item no card shows. */
export interface OffBoard {
  task: string;
  url: string;
  /** review carries no reason: it can name a private file, and the preview gives it after reading the role. */
  review: Pick<CardReview, "override" | "head">;
}

/** OFF_BOARD_MAX bounds the list: the newest are kept. */
export const OFF_BOARD_MAX = 10;

/** cardReviews is the reviews as a card may carry them: without whom a run acted for. */
export const cardReviews = (reviews: ReadonlyMap<string, CardReview>): Map<string, CardReview> =>
  new Map([...reviews].map(([task, { overrideFor: _server, ...review }]) => [task, review]));

/** offBoardOf picks the viewer's own decisions by account ID, never login, for work items no shown card has. */
export function offBoardOf(
  reviews: ReadonlyMap<string, CardReview>,
  columns: readonly Column[],
  userId: number | undefined,
): OffBoard[] {
  if (userId === undefined) return [];
  // The page hides the done column.
  const shown = new Set(columns.flatMap((c) => (c.name === "done" ? [] : c.cards.map((card) => card.task.id))));
  return [...reviews]
    .filter(([task, review]) => review.overrideFor?.userId === userId && !shown.has(task))
    .sort(([, a], [, b]) => b.overrideFor!.at - a.overrideFor!.at)
    .slice(0, OFF_BOARD_MAX)
    .flatMap(([task, { override, head }]) => {
      const ref = parseTask(task);
      if (!ref) return [];
      const url = githubUrl(`${ref.owner}/${ref.repo}/issues/${ref.number}`);
      return [{ task, url, review: { override, head } }];
    });
}
