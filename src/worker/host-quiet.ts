import type { HubSocket } from "@/worker/hub.ts";

/**
 * A restarted host is connected but no longer knows its old run (#536). A live run reports every 5 minutes, so a
 * connected host's run that says nothing is over. A sleeping computer's socket can stay open, so silence counts only
 * while the host is seen awake: after a wake, the run gets QUIET_GRACE_MS to report.
 */

/** QUIET_GRACE_MS is how long a host must be seen awake, and its silent run stay silent, before the run ends. */
export const QUIET_GRACE_MS = 10 * 60_000;

/** AWAKE_MS is how lately a host must have said something, a ping included, to be seen awake. It pings every 30s. */
export const AWAKE_MS = 2 * 60_000;

/** LOOK_GAP_MS is the longest between two reads that still counts as watching; the cron reads every minute. */
export const LOOK_GAP_MS = 3 * 60_000;

/** Quiet is since when a silent run's host has been seen awake, and when that was last seen, in ms. */
export interface Quiet {
  since: number;
  at: number;
}

/** heardFrom is when a host last said anything on its socket: its hello, a status, or a ping. */
export function heardFrom(socket: HubSocket): number | undefined {
  const tag = socket.tag();
  if (tag?.kind !== "runner") return undefined;
  return Math.max(tag.registeredAt ?? 0, tag.heardAt ?? 0, socket.pingedAt?.() ?? 0);
}

/** watch is the watch over a silent run after one more read, or undefined when its host is not seen awake. */
export function watch(quiet: Quiet | undefined, heard: number | undefined, now: number): Quiet | undefined {
  if (heard === undefined || now - heard > AWAKE_MS) return undefined;
  const watching = quiet && now - quiet.at <= LOOK_GAP_MS;
  return { since: watching ? quiet.since : now, at: now };
}
