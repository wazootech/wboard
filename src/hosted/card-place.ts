import type { CardReview } from "@/backend/review-policy/card.ts";
import { pullIn } from "@/backend/review-policy/pull.ts";
import type { Column } from "@/core/board.ts";
import { GITHUB, githubUrl } from "@/core/scm/github.ts";
import { bindingKey } from "@/core/scm/repository.ts";
import type { CardEvidence } from "@/core/seal/view.ts";
import type { TaskSpend } from "@/core/spend.ts";
import type { Part } from "@/worker/placed.ts";

/** Records is one card read: each name's records, and the parts a card of the same repository may take. */
export interface Records<T> {
  data: ReadonlyMap<string, T>;
  at?: Record<string, number>;
  parts?: Part<T>[];
}

/** Displaced is a record a card does not show because a rename brought it another run's. */
export interface Displaced<T> {
  task: string;
  value: T;
}

/** Cards finds the shown card of a part's repository and item, from this viewer's own read of the board. */
export type Cards = (part: Part<unknown>) => string | undefined;

const itemKey = (repo: string, task: string) => `${repo} ${task.split("#")[1]}`;

/** shownIds are the work items with a card on the page, which hides the done column. */
export const shownIds = (columns: readonly Column[]): Set<string> =>
  new Set(columns.flatMap((c) => (c.name === "done" ? [] : c.cards.map((card) => card.task.id))));

/**
 * cardsOf matches a part to a card by the provider's repository ID, which the board read for this viewer (#250). Only
 * that lets a record onto a card of another name: no stored name does.
 */
export function cardsOf(columns: readonly Column[]): Cards {
  const shown = shownIds(columns);
  const cards = new Map<string, string>();
  for (const { task } of columns.flatMap((c) => c.cards)) {
    if (task.repoId === undefined || !shown.has(task.id)) continue;
    cards.set(itemKey(bindingKey({ provider: GITHUB, id: task.repoId }), task.id), task.id);
  }
  return (part) => part.keys.map((key) => cards.get(itemKey(key, part.task))).find((id) => id !== undefined);
}

/** moving are the parts whose repository's card has another name than their runs gave. */
const moving = <T>(parts: readonly Part<T>[], cards: Cards) =>
  parts.flatMap((part) => {
    const to = cards(part);
    return to === undefined || to === part.task ? [] : [{ part, to }];
  });

/**
 * place moves each part to its repository's card and leaves everything else as its name says. A moved `open` objection
 * stays over anything newer that is not proven to be of the same repository; otherwise the latest run shows.
 */
export function place<T>(
  read: Records<T>,
  cards: Cards,
  open: (value: T) => boolean = () => false,
  renamed: (value: T, from: string, to: string) => T = (value) => value,
) {
  const data = new Map(read.data);
  const at = { ...read.at };
  const displaced: Displaced<T>[] = [];
  const moved = moving(read.parts ?? [], cards);
  // A name that showed the part that left shows only what is proven of its own card's repository. Never an older
  // record of an unproven or third repository, which the newer one had replaced.
  for (const { part } of moved) {
    const { task } = part;
    if (JSON.stringify(read.data.get(task)) !== JSON.stringify(part.value)) continue;
    const own = read.parts!.find((other) => other.task === task && cards(other) === task);
    if (own) {
      data.set(task, own.value);
      at[task] = own.at;
    } else data.delete(task);
  }
  for (const [to, arriving] of Map.groupBy(moved, (entry) => entry.to)) {
    const [first, ...older] = arriving.toSorted((a, b) => b.part.at - a.part.at) as typeof arriving;
    const { part } = first!;
    const value = renamed(part.value, part.task, to);
    displaced.push(...older.map((entry) => ({ task: to, value: renamed(entry.part.value, entry.part.task, to) })));
    const held = data.get(to);
    const proven = (read.parts ?? []).some((own) => own.task === to && own.repo === part.repo && own.at === at[to]);
    const wins = held === undefined || part.at >= at[to]! || (open(part.value) && !proven);
    if (wins) data.set(to, value);
    const lost = wins ? held : value;
    if (lost !== undefined && JSON.stringify(lost) !== JSON.stringify(data.get(to)))
      displaced.push({ task: to, value: lost });
  }
  return { data, displaced };
}

/**
 * onName is a moved review as its card reads it: its pull request under the card's repository name, so that a later push
 * shows on it. Only this shown copy changes: the run is found by its ID, and no stored record is touched.
 */
function onName(review: CardReview, from: string, to: string): CardReview {
  const pull = pullIn(from, review.pullRequest);
  return pull === undefined ? review : { ...review, pullRequest: githubUrl(`${to.split("#")[0]}/pull/${pull}`) };
}

/** placeSpend moves each part's sessions to its repository's card. */
export function placeSpend(read: Records<TaskSpend>, cards: Cards): Map<string, TaskSpend> {
  const data = new Map(read.data);
  for (const { part, to } of moving(read.parts ?? [], cards)) {
    const { cents, sessions } = part.value;
    const gone = new Set(sessions.map((line) => line.session));
    const from = data.get(part.task)!;
    const left = from.sessions.filter((line) => !gone.has(line.session));
    if (left.length === 0) data.delete(part.task);
    else data.set(part.task, { cents: from.cents - cents, sessions: left });
    const there = data.get(to) ?? { cents: 0, sessions: [] };
    data.set(to, { cents: there.cents + cents, sessions: [...there.sessions, ...sessions] });
  }
  return data;
}

/** open says whether a review asks something of a person, or offers them an override. */
const openReview = (review: CardReview) => review.status === "needs-you" || review.override !== undefined;

/** CardReads are the board's three card reads. */
export interface CardReads {
  spend: Records<TaskSpend>;
  reviews: Records<CardReview>;
  evidence: Records<CardEvidence>;
}

/** placeReads puts all three on the cards of one view of the board. */
export function placeReads({ spend, reviews, evidence }: CardReads, columns: readonly Column[]) {
  const cards = cardsOf(columns);
  return {
    spend: placeSpend(spend, cards),
    reviews: place(reviews, cards, openReview, onName),
    evidence: place(evidence, cards),
  };
}
