/** Moved is what a name's own records say that the card of that name no longer shows (#250). */
export interface Moved<T> {
  /** task is the work item as the records name it. */
  task: string;
  /** on is the card that shows the same, when one does. */
  on?: string;
  value: T;
}

/** Placed is what each card shows, and what moved off the card of its own name. */
export interface Placed<T> {
  data: Record<string, T>;
  moved: Moved<T>[];
}
