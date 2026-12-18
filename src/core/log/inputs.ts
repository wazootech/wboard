/** Inputs names what a projection read besides the log, so a reader knows what the answer depends on (#195 section 10). */
export interface Inputs {
  /** The lease and heartbeat snapshot (the runs live in it), and when it was evaluated, in ms. */
  presence?: { evaluatedAt: number; liveRuns: number };
  /** Provider usage: sessions reported, those whose usage or cost is unknown, and the known subtotal in cents. */
  spend?: { sessions: number; unknown: number; knownCents: number };
  /** The GitHub facts the board read, and when. */
  board?: { facts: string[]; readAt: number };
}

/** Projected is a read with the log position it reflects and the inputs it did not take from the log. */
export interface Projected<T> {
  /** The tail `seq` the read reflects, 0 for an empty log. */
  cursor: number;
  inputs: Inputs;
  data: T;
}
