/** PresenceInput is the lease and heartbeat snapshot a read used (the runs live in it), and when it was evaluated, in ms. */
export interface PresenceInput {
  evaluatedAt: number;
  /** records is how many presence records (people's leases and runs) the snapshot held. */
  records: number;
}

/** RegistryInput is the session registry snapshot a read used: the tasks it covers, and when it was read, in ms. */
export interface RegistryInput {
  evaluatedAt: number;
  tasks: number;
}

/** SpendInput is provider usage: sessions reported, those whose usage or cost is unknown, and the known subtotal in cents. */
export interface SpendInput {
  sessions: number;
  unknown: number;
  knownCents: number;
}

/** BoardInput is the GitHub facts the board read, and when. */
export interface BoardInput {
  /** facts is a placeholder (tasks) until the projection slice names issues, pull requests, and fields. */
  facts: string[];
  readAt: number;
}

/** Inputs names what a projection read besides the log, so a reader knows what the answer depends on (#195 section 10). */
export interface Inputs {
  presence?: PresenceInput;
  registry?: RegistryInput;
  spend?: SpendInput;
  board?: BoardInput;
  /** failed names the reads that failed, so a missing input is not mistaken for an empty one. */
  failed?: string[];
}

/** Projected is a read with the log position it reflects and the inputs it did not take from the log. */
export interface Projected<T> {
  /** The tail `seq` the read reflects, 0 for an empty log. */
  cursor: number;
  inputs: Inputs;
  data: T;
}
