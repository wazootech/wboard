import type { Activity } from "@/core/activity.ts";
import type { ProfileId } from "@/core/profile.ts";
import type { RepoId } from "@/core/scm/types.ts";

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
}

/** PresenceRecord is one held task, as the server keeps it. */
export interface PresenceRecord extends PresenceInput {
  /** The GitHub login the server verified from the token. */
  login: string;
  /** The holder's profile, stamped when the lease is claimed. Absent on a lease claimed before profiles. */
  profile?: ProfileId;
  /** The repository of the run that holds it (#250), from the run's registry row and never from the client. */
  repo?: RepoId;
  claimedAt: number;
  seenAt: number;
  expiresAt: number;
}

/**
 * readRecord reads a record in either shape: records saved, or sent by a server, before #189 call the activity `phase`.
 * Presence is a lease, so the old shape ages out on its own.
 */
export function readRecord(raw: PresenceRecord): PresenceRecord {
  const { phase, ...record } = raw as PresenceRecord & { phase?: Activity };
  return { ...record, activity: record.activity ?? phase ?? "claimed" };
}

/** readEvent reads an event whose records may be in the old shape. */
export function readEvent(event: PresenceEvent): PresenceEvent {
  if (event.type === "snapshot") return { ...event, records: event.records.map(readRecord) };
  if (event.type === "put") return { ...event, record: readRecord(event.record) };
  return event;
}

/**
 * onWire returns a record as the server sends it: `phase` repeats `activity` for one release, so a client older than
 * #189 still reads the activity of a held task.
 */
export function onWire(record: PresenceRecord): PresenceRecord & { phase: Activity } {
  return { ...record, phase: record.activity };
}

/** eventOnWire returns an event as the server broadcasts it, with its records in the shape onWire gives. */
export function eventOnWire(event: PresenceEvent): unknown {
  if (event.type === "snapshot") return { ...event, records: event.records.map(onWire) };
  if (event.type === "put") return { ...event, record: onWire(event.record) };
  return event;
}

/** NOTE_MAX caps a note's length, so a note stays one line and never carries a transcript. */
export const NOTE_MAX = 200;

/** PresenceEvent is one change the server broadcasts to watchers. */
export type PresenceEvent =
  | { type: "snapshot"; records: PresenceRecord[] }
  | { type: "put"; record: PresenceRecord }
  | { type: "release"; task: string };
