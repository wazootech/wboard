import type { PresenceStore } from "@/presence/store.ts";
import type { PresenceRecord } from "@/presence/types.ts";
import type { HubHost } from "@/worker/hub.ts";

/** RETRY_MS is how long to wait before telling the registry again of a lease that lapsed. */
const RETRY_MS = 30_000;

/** Lapsed is a task whose lease lapsed, and the one run it was, when that is known. */
export interface Lapsed {
  task: string;
  run?: string;
}

/**
 * lapsesOf drops the lapsed leases and says whose runs each one ends. A lease of a known repository ends only its own
 * run, and so does one whose name another lease holds now. Any other ends every run of its work item.
 */
export function lapsesOf(store: PresenceStore): Lapsed[] {
  const gone: PresenceRecord[] = [];
  store.expire((record) => gone.push(record));
  const held = store.list();
  return gone.map(({ task, repo, session }) => {
    const only = repo !== undefined || held.some((record) => record.task === task);
    return { task, ...(only && { run: session }) };
  });
}

/**
 * LeaseEndings tells the run registry that leases lapsed. An ending can throw, as when the log refuses an append,
 * so the tasks it failed for are told again at the next alarm. The list is in memory: an evicted object relies on the
 * cron's sync of live runs.
 */
export class LeaseEndings {
  private pending: Lapsed[] = [];

  /** tell tells the registry of these lapsed tasks and any left from before, and keeps those it could not tell. */
  tell(host: HubHost, lapsed: Lapsed[]): void {
    this.pending = [...this.pending, ...lapsed].filter(({ task, run }) => {
      try {
        host.ended?.(task, "lease-expiry", run);
        return false;
      } catch (error) {
        console.error("wboard lease end:", task, error instanceof Error ? error.message : String(error));
        return true;
      }
    });
  }

  /** wakeAt is the earlier of the next lease's lapse and the retry of an ending that failed. */
  wakeAt(next: number | undefined, now: number): number | undefined {
    const retry = this.pending.length ? now + RETRY_MS : undefined;
    return next === undefined || retry === undefined ? (next ?? retry) : Math.min(next, retry);
  }
}
