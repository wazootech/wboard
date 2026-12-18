import type { NativeStatus, Usage } from "@/backend/contract.ts";
import type { HostStatus } from "@/presence/run-wire.ts";
import type { VaultStorage } from "@/worker/vault.ts";

/** HOST_SILENT_MS is how long a run may go unheard while its host is disconnected before it ends failed (#256). */
export const HOST_SILENT_MS = 30 * 60_000;

/** HostRunEntry is what the org keeps about one host run: where it was sent, and the latest status from there. */
export interface HostRunEntry {
  login: string;
  machine: string;
  /** lastAt is when the run was sent or last reported, in ms since the epoch. */
  lastAt: number;
  status?: Omit<HostStatus, "type" | "id">;
}

/** HostRunReading is a host run's state and usage as the adapter reads them. */
export interface HostRunReading {
  status: NativeStatus;
  usage?: Usage;
}

const key = (id: string) => `hostrun:${id}`;

/**
 * HostRuns keeps the latest status of each run sent to a person's host, in the org's Durable Object storage. Only the
 * login and machine a run was sent to can report on it, and a run that ended stays ended.
 */
export class HostRuns {
  constructor(
    private readonly storage: VaultStorage,
    private readonly now: () => number = Date.now,
  ) {}

  /** sent records that a run went to `login`'s host `machine`. */
  sent(id: string, login: string, machine: string): void {
    this.storage.put<HostRunEntry>(key(id), { login, machine, lastAt: this.now() });
  }

  /** report stores a status from `login`'s host `machine`, and says whether that host may report on the run. */
  report(login: string, machine: string, status: HostStatus): boolean {
    const entry = this.storage.get<HostRunEntry>(key(status.id));
    if (!entry || entry.login !== login || entry.machine !== machine) return false;
    // A run that ended stays ended; a host repeating its last status after a reconnect changes nothing.
    if (entry.status?.state === "ended") return true;
    const { type: _type, id: _id, ...rest } = status;
    this.storage.put<HostRunEntry>(key(status.id), { ...entry, status: rest, lastAt: this.now() });
    return true;
  }

  /** entry reads what is kept about a run, or undefined when there is no such run. */
  entry(id: string): HostRunEntry | undefined {
    return this.storage.get<HostRunEntry>(key(id));
  }

  /**
   * read is a run's status and usage, or undefined when there is no such run. A run not ended whose host is not
   * connected and has said nothing for HOST_SILENT_MS reads as failed.
   */
  read(id: string, connected: boolean): HostRunReading | undefined {
    const entry = this.entry(id);
    if (!entry) return undefined;
    const { usage, ...status } = entry.status ?? { state: "starting" as const };
    const silent = !connected && this.now() - entry.lastAt > HOST_SILENT_MS;
    if (status.state !== "ended" && silent) {
      const reason = `the host ${entry.machine} was gone for ${HOST_SILENT_MS / 60_000} minutes without a word`;
      return { status: { state: "ended", failed: true, reason }, ...(usage && { usage }) };
    }
    return { status, ...(usage && { usage }) };
  }

  /** forget drops a run that has ended, once its session is stopped; a live run is kept. */
  forget(id: string): void {
    if (this.entry(id)?.status?.state === "ended") this.storage.delete(key(id));
  }
}
