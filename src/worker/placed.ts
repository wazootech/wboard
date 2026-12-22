/** Part is what the runs of one repository say under one work item's name (#250). */
export interface Part<T> {
  /** task is the work item as the runs name it. */
  task: string;
  /** repo is the registry's ID for the runs' repository, and keys its bindings, as the provider numbers it. */
  repo: string;
  keys: string[];
  /** at is when the run that `value` is read from started. */
  at: number;
  value: T;
  /** rest is what the other runs under the name say, without this part's. */
  rest?: T;
  restAt?: number;
}

/** Placed is each name's records as its runs say them, and the parts a card of the same repository may take. */
export interface Placed<T> {
  data: Record<string, T>;
  at: Record<string, number>;
  parts: Part<T>[];
}
