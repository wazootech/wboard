import { CHECK_AGENT, type HostStatus, type RunMessage } from "@/presence/run-wire.ts";
import type { HostRunEntry, HostRunReading } from "@/worker/host-entry.ts";
import { keepListed, listed } from "@/worker/host-lists.ts";
import { AWAKE_MS, QUIET_GRACE_MS, watch } from "@/worker/host-quiet.ts";
import type { VaultStorage } from "@/worker/vault.ts";

export type { HostRunEntry, HostRunReading };

/** HOST_SILENT_MS is how long a run may go unheard while its host is disconnected before it ends failed (#256). */
export const HOST_SILENT_MS = 30 * 60_000;

/**
 * HOST_NO_SHOW_MS is how long a run may go without any status after it was sent before it is sent once more, and
 * then before it ends failed (#259). A host reports `running` as soon as it takes a run, so silence means a lost send.
 */
export const HOST_NO_SHOW_MS = 3 * 60_000;

/** NEVER_TAKEN is the reason a run fails when its host never reported on it. */
export const NEVER_TAKEN = "the host never took the run";

/** NOT_CONNECTED is what a refused send says of a host that is not connected. */
export const NOT_CONNECTED = "is not connected";

/** PREPARE_SILENT_MS is how long a reviewer that has not launched may say nothing before it counts as never taken. */
export const PREPARE_SILENT_MS = 10 * 60_000;

/** STALLED is why a reviewer that went quiet while preparing fails: it is a no-show, so it is started again (#388). */
export const STALLED = `the host went silent while preparing the review: ${NEVER_TAKEN}`;

/** WENT_QUIET is why a run fails when its host is awake and connected but the run stopped reporting (#536). */
export const WENT_QUIET = `the run reported nothing for ${HOST_SILENT_MS / 60_000} minutes while its host was connected; ${CHECK_AGENT}`;

/** UNSENT is wboard's own refusal of a send to a host that is away, alone or as a review's failure reason. */
const UNSENT = new RegExp(`^(the review did not start: )?the host \\S+ ${NOT_CONNECTED}$`);

/** isNoShow says whether a failure reason means the host never reported on the run (#374): never taken, or no host. */
export function isNoShow(reason: string | undefined): boolean {
  return !!reason && (reason.endsWith(NEVER_TAKEN) || UNSENT.test(reason));
}

const key = (id: string) => `hostrun:${id}`;

/**
 * HostRuns keeps the latest status of each run sent to a person's host, in the org's Durable Object storage. Only the
 * login and machine a run was sent to can report on it, and a run that ended stays ended. Until a host first reports
 * on a run, the run is kept so it can be sent again (#259).
 */
export class HostRuns {
  constructor(
    private readonly storage: VaultStorage,
    private readonly now: () => number = Date.now,
  ) {}

  /** sent records that `run` went to its pilot's host `machine`. */
  sent(run: RunMessage, machine: string): void {
    const at = this.now();
    this.storage.put<HostRunEntry>(key(run.id), { login: run.by, machine, lastAt: at, run, sentAt: at });
    keepListed(this.storage, "hostpending", { login: run.by, machine }, run.id, true);
  }

  /** report stores a status from `login`'s host `machine`, and says whether that host may report on the run. */
  report(login: string, machine: string, status: HostStatus): boolean {
    const entry = this.storage.get<HostRunEntry>(key(status.id));
    if (!entry || entry.login !== login || entry.machine !== machine) return false;
    // A run that ended stays ended; a host repeating its last status after a reconnect changes nothing.
    if (entry.status?.state === "ended" || this.lost(entry)) return true;
    const { type: _type, id: _id, ...rest } = status;
    // A reviewer that ended without ever launching was never taken (#388).
    if (rest.state === "ended" && rest.preparing) rest.reason = `${rest.reason}: ${NEVER_TAKEN}`;
    const { run: _run, sentAt: _sentAt, again: _again, quiet: _quiet, ...kept } = entry;
    this.storage.put<HostRunEntry>(key(status.id), { ...kept, status: rest, lastAt: this.now() });
    keepListed(this.storage, "hostpending", entry, status.id, false);
    if (rest.state === "ended") keepListed(this.storage, "hoststops", entry, status.id, false);
    return true;
  }

  /** stops lists the stopped runs `login`'s host `machine` has not yet confirmed, so a hello can send their stops. */
  stops(login: string, machine: string): string[] {
    return listed(this.storage, "hoststops", { login, machine });
  }

  /** entry reads what is kept about a run, or undefined when there is no such run. */
  entry(id: string): HostRunEntry | undefined {
    return this.storage.get<HostRunEntry>(key(id));
  }

  /** awake says whether a host last heard at `heard` is seen awake: a sleeping computer's socket can stay open. */
  awake(heard: number | undefined): boolean {
    return heard !== undefined && this.now() - heard <= AWAKE_MS;
  }

  /**
   * sendAgain lists the runs sent to `login`'s host `machine` that it never reported on. Their clocks keep running, so
   * a host that reconnects often still fails fast.
   */
  sendAgain(login: string, machine: string): RunMessage[] {
    const entries = listed(this.storage, "hostpending", { login, machine }).map((id) => this.entry(id));
    return entries.flatMap((entry) => (entry?.run && !entry.status && !this.neverTaken(entry) ? [entry.run] : []));
  }

  /**
   * giveUp ends failed a run its host never took, and says whether it did just now, so the caller can tell the host
   * to stop it. Any status the host sends later changes nothing.
   */
  giveUp(id: string): boolean {
    const entry = this.entry(id);
    const reason = entry && this.lost(entry);
    if (!entry || !reason) return false;
    this.fail(id, entry, reason);
    return true;
  }

  /**
   * quieted ends failed a run silent for HOST_SILENT_MS whose host, last heard at `heard`, has been seen awake for
   * QUIET_GRACE_MS since, and says whether it did just now. A status, or a host not seen awake, starts the watch over.
   */
  quieted(id: string, heard: number | undefined): boolean {
    const entry = this.entry(id);
    if (!entry?.status || entry.status.state === "ended" || this.now() - entry.lastAt <= HOST_SILENT_MS) return false;
    const quiet = watch(entry.quiet, heard, this.now());
    if (quiet && quiet.at - quiet.since >= QUIET_GRACE_MS) {
      this.fail(id, entry, WENT_QUIET);
      return true;
    }
    this.storage.put<HostRunEntry>(key(id), { ...entry, quiet });
    return false;
  }

  /** due returns a run to send once more when its connected host has said nothing for HOST_NO_SHOW_MS, and marks it. */
  due(id: string): RunMessage | undefined {
    const entry = this.entry(id);
    if (!entry?.run || entry.status || entry.again || this.now() - (entry.sentAt ?? entry.lastAt) <= HOST_NO_SHOW_MS)
      return undefined;
    this.storage.put<HostRunEntry>(key(id), { ...entry, sentAt: this.now(), again: true });
    return entry.run;
  }

  /**
   * read is a run's status and usage, or undefined when there is no such run. A run sent twice with no status for
   * HOST_NO_SHOW_MS after the second send reads as failed, as does a run not ended whose host is not connected and has
   * said nothing for HOST_SILENT_MS.
   */
  read(id: string, connected: boolean): HostRunReading | undefined {
    const entry = this.entry(id);
    if (!entry) return undefined;
    const reason = this.lost(entry);
    if (reason) return { status: { state: "ended", failed: true, reason } };
    const { usage, preparing: _preparing, ...status } = entry.status ?? { state: "starting" as const };
    const silent = !connected && this.now() - entry.lastAt > HOST_SILENT_MS;
    if (status.state !== "ended" && silent) {
      const gone = `the host ${entry.machine} was gone for ${HOST_SILENT_MS / 60_000} minutes without a word`;
      // A run the host never reported on is a no-show all the same (#374).
      const why = entry.status ? gone : `${gone}: ${NEVER_TAKEN}`;
      return { status: { state: "ended", failed: true, reason: why }, ...(usage && { usage }) };
    }
    return { status, ...(usage && { usage }) };
  }

  /** forget drops a run that has ended, once its session is stopped; a live one keeps its stop until the host confirms. */
  forget(id: string): void {
    const entry = this.entry(id);
    if (!entry) return;
    keepListed(this.storage, "hostpending", entry, id, false);
    if (entry.status?.state === "ended") return void this.storage.delete(key(id));
    const { run: _run, ...kept } = entry;
    this.storage.put<HostRunEntry>(key(id), { ...kept, dropped: true });
    keepListed(this.storage, "hoststops", entry, id, true);
  }

  /** lost is why a run not ended counts as never taken, or undefined while it may still be. */
  private lost(entry: HostRunEntry): string | undefined {
    if (this.neverTaken(entry)) return NEVER_TAKEN;
    const stalled = entry.status?.preparing && entry.status.state !== "ended";
    return stalled && this.now() - entry.lastAt > PREPARE_SILENT_MS ? STALLED : undefined;
  }

  /** fail ends a run for `reason`, keeping the usage it reported. */
  private fail(id: string, entry: HostRunEntry, reason: string): void {
    const { run: _run, quiet: _quiet, status: last, ...kept } = entry;
    const usage = last?.usage && { usage: last.usage };
    const status = { state: "ended" as const, failed: true, reason, ...usage };
    this.storage.put<HostRunEntry>(key(id), { ...kept, status, lastAt: this.now() });
    keepListed(this.storage, "hostpending", entry, id, false);
    keepListed(this.storage, "hoststops", entry, id, false);
  }

  private neverTaken(entry: HostRunEntry): boolean {
    return !entry.status && entry.again === true && this.now() - (entry.sentAt ?? entry.lastAt) > HOST_NO_SHOW_MS;
  }
}
