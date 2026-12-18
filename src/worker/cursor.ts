import type { EventLog } from "@/worker/event-log.ts";

/** cursorOf is the tail `seq` a projection read reflects: the log's last sequence, which has no gaps, so it is the count. */
export function cursorOf(log: EventLog | undefined): number {
  return log?.stats().count ?? 0;
}
