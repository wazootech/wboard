import type { Activity } from "@/core/activity.ts";
import type { ProfileId } from "@/core/profile.ts";
import type { RepoId } from "@/core/scm/types.ts";
import type { Payer } from "@/core/spend.ts";

/** LEASE_MS is how long a claim lasts without a heartbeat before anyone may take the task. */
export const LEASE_MS = 10 * 60_000;

/** STALE_MS is how long without a heartbeat before the board marks a holder stale. */
export const STALE_MS = 2 * 60_000;

/** PresenceInput is what a holder sends to claim a task or renew its claim. */
export interface PresenceInput {
  /** Lower-case `owner/repo#123`. */
  task: string;
  /** Names one session of the holder, so two sessions of one person cannot hold one task. */
  session: string;
  /** `claude-code`, `codex`, `human`, or another harness name. */
  harness: string;
  /** The agent acting for the login, such as `claude`; absent for a person. */
  agent?: string;
  /** The machine the session runs on. */
  machine?: string;
  /** The live session's claude.ai link, when the harness has one. */
  url?: string;
  activity: Activity;
  /** One line on what is happening now, at most NOTE_MAX characters. */
  note?: string;
  /** Who the session says pays for it (#156). wboard cannot check it, so it never counts toward spend. */
  payer?: Payer;
}

/** PresenceRecord is one held task, as the server keeps it. */
export interface PresenceRecord extends PresenceInput {
  /** The GitHub login the server verified from the token. */
  login: string;
  /** The holder's profile, stamped when the lease is claimed. Absent on a lease claimed before profiles. */
  profile?: ProfileId;
  /** The repository of the run that holds it (#250), from the run's registry row and never from the client. */
  repo?: RepoId;
  /** Whether a run wboard started holds it, from the registry and never from the client. Its payer is on the run. */
  run?: true;
  claimedAt: number;
  seenAt: number;
  expiresAt: number;
}

/** NOTE_MAX caps a note's length, so a note stays one line and never carries a transcript. */
export const NOTE_MAX = 200;

/** PresenceEvent is one change the server broadcasts to watchers. */
export type PresenceEvent =
  | { type: "snapshot"; records: PresenceRecord[] }
  | { type: "put"; record: PresenceRecord }
  | { type: "release"; task: string };
