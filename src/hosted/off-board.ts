import { githubUrl } from "@/core/scm/github.ts";
import { parseTask } from "@/backend/managed-agents-map.ts";
import type { CardReview } from "@/backend/review-policy/card.ts";
import { type Column, recordsOnCard } from "@/core/board.ts";
import type { WaiverView } from "@/core/seal/revocation.ts";
import type { CardEvidence } from "@/core/seal/view.ts";
import { type Displaced, shownIds } from "@/hosted/card-place.ts";

/**
 * A merge that closes its issue takes the card off the board, so a person's own decisions that can still be
 * overridden are listed apart (#439). Only the person the run acted for is sent one: it may name a private repository.
 */

/**
 * OffBoard is what no card shows: a decision the viewer may record an override of, or a record a shown card does not
 * show because a rename brought it another run's (#250).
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
  evidence?: CardEvidence;
  /** head is the live head of the card's pull request, which a displaced record is read against. */
  head?: string;
  /** waiver is the one a displaced review's merge relied on. */
  waiver?: WaiverView;
}

/** DISPLACED_NOTE says why a record is listed apart from its card. */
export const DISPLACED_NOTE = "This run isn't on the card: after a rename, the card shows another run.";

/** OFF_BOARD_MAX bounds the list: the newest are kept. */
export const OFF_BOARD_MAX = 10;

/** cardReviews is the reviews as a card may carry them: without whom a run acted for. */
export const cardReviews = (reviews: ReadonlyMap<string, CardReview>): Map<string, CardReview> =>
  new Map([...reviews].map(([task, { overrideFor: _server, ...review }]) => [task, review]));

const issueUrl = (task: string) => {
  const ref = parseTask(task);
  return ref && githubUrl(`${ref.owner}/${ref.repo}/issues/${ref.number}`);
};

/** Displacements are the records that placing left off their cards. */
export interface Displacements {
  reviews: { data: ReadonlyMap<string, CardReview>; displaced: Displaced<CardReview>[] };
  evidence: { data?: ReadonlyMap<string, CardEvidence>; displaced: Displaced<CardEvidence>[] };
}

/**
 * displacedOf lists each record a shown card does not show, one entry each, under that card's work item. Each goes
 * through the same steps as a record on the card.
 */
function displacedOf({ reviews, evidence }: Displacements, columns: readonly Column[]): OffBoard[] {
  const tasks = new Map(columns.flatMap((c) => c.cards.map(({ task }) => [task.id, task] as const)));
  const seals = [...(evidence.data?.values() ?? []), ...evidence.displaced.map(({ value }) => value)];
  const entry = (id: string, review?: CardReview, sealed?: CardEvidence): OffBoard[] => {
    const [url, task] = [issueUrl(id), tasks.get(id)];
    if (!url || !task) return [];
    const head = task.pull?.head;
    const waiver = review?.waiverId ? seals.find((s) => s.waiver?.id === review.waiverId)?.waiver : undefined;
    const records = recordsOnCard(task, review, sealed);
    return [{ task: id, url, note: DISPLACED_NOTE, ...records, ...(head && { head }), ...(waiver && { waiver }) }];
  };
  return [
    ...reviews.displaced.flatMap(({ task, value: { overrideFor: _server, ...review } }) => entry(task, review)),
    ...evidence.displaced.flatMap(({ task, value }) => entry(task, undefined, value)),
  ];
}

/** offBoard is the page's whole list: displaced records, then the viewer's overridable decisions no card shows. */
export function offBoard(placed: Displacements, columns: readonly Column[], userId: number | undefined): OffBoard[] {
  return [...displacedOf(placed, columns), ...offBoardOf(placed.reviews.data, columns, userId)];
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
