import { mergeTasks } from "@/core/merge.ts";
import type { Task } from "@/core/task.ts";

/** STALE_MS is how old cached tasks may be before a board request refreshes them in the background. */
export const STALE_MS = 30_000;

/** FULL_MS is how often a refresh reads everything, instead of only what changed, to catch removed items. */
export const FULL_MS = 10 * 60_000;

/** CachedTasks is a person's tasks as last read, one list per source, and when. */
export interface CachedTasks {
  /** key names the config they were read with; a request with another key reads afresh. */
  key: string;
  lists: Task[][];
  /** readAt is when the last read started, full or changed-only. */
  readAt: number;
  /** fullAt is when the last full read started. */
  fullAt: number;
}

/** TaskReader reads one person's tasks from GitHub. */
export interface TaskReader {
  /** full reads every source, calling `onLists` with the lists so far after each band. */
  full(onLists: (lists: Task[][]) => void): Promise<Task[][]>;
  /** changed brings `lists` up to date with what changed since `since`. */
  changed(lists: Task[][], since: number): Promise<Task[][]>;
}

/** Snapshot is one answer to a board request: the tasks so far, when they were read, and whether more are coming. */
export interface Snapshot {
  tasks: Task[];
  readAt: number;
  done: boolean;
}

/** CacheDeps is where a TaskCache keeps its tasks and runs work that outlives a request. */
export interface CacheDeps {
  now(): number;
  load(): CachedTasks | undefined;
  save(tasks: CachedTasks): void;
  /** background keeps a refresh running after the request that started it has been answered. */
  background(work: Promise<unknown>): void;
  warn(error: unknown): void;
}

/** ColdRead is a full read in progress that several requests may be waiting on. */
interface ColdRead {
  key: string;
  latest?: Snapshot;
  listeners: Set<(snapshot: Snapshot) => void>;
  finished: Promise<void>;
}

/**
 * TaskCache answers board requests for one person. A cached answer comes at once and, when stale, starts a refresh in
 * the background. Without one, a full read starts, and every request waiting on it gets each band as it arrives.
 */
export class TaskCache {
  private state?: CachedTasks;
  private loaded = false;
  private cold?: ColdRead;
  private refreshing = false;

  constructor(private readonly deps: CacheDeps) {}

  /** read sends `emit` snapshots until one is done, for tasks read with the config `key` names. */
  read(key: string, reader: TaskReader, emit: (snapshot: Snapshot) => void): Promise<void> {
    if (!this.loaded) [this.state, this.loaded] = [this.deps.load(), true];
    const state = this.state;
    if (state?.key !== key) return this.join(key, reader, emit);
    emit({ tasks: mergeTasks(state.lists), readAt: state.readAt, done: true });
    if (this.deps.now() - state.readAt > STALE_MS && !this.refreshing)
      this.deps.background(this.refresh(state, reader));
    return Promise.resolve();
  }

  private join(key: string, reader: TaskReader, emit: (snapshot: Snapshot) => void): Promise<void> {
    if (this.cold?.key !== key) this.cold = this.startCold(key, reader);
    const cold = this.cold;
    if (cold.latest) emit(cold.latest);
    cold.listeners.add(emit);
    return cold.finished.finally(() => cold.listeners.delete(emit));
  }

  private startCold(key: string, reader: TaskReader): ColdRead {
    const readAt = this.deps.now();
    const cold: ColdRead = { key, listeners: new Set(), finished: Promise.resolve() };
    const send = (snapshot: Snapshot) => {
      cold.latest = snapshot;
      for (const listener of cold.listeners) listener(snapshot);
    };
    cold.finished = reader
      .full((lists) => send({ tasks: mergeTasks(lists), readAt, done: false }))
      .then((lists) => {
        this.keep({ key, lists, readAt, fullAt: readAt });
        send({ tasks: mergeTasks(lists), readAt, done: true });
      })
      .finally(() => this.cold === cold && (this.cold = undefined));
    return cold;
  }

  private async refresh(state: CachedTasks, reader: TaskReader): Promise<void> {
    this.refreshing = true;
    const readAt = this.deps.now();
    const full = readAt - state.fullAt > FULL_MS;
    try {
      const lists = full ? await reader.full(() => {}) : await reader.changed(state.lists, state.readAt);
      // A cold read for another config may have replaced the state meanwhile; keep the newer one.
      if (this.state === state) this.keep({ ...state, lists, readAt, fullAt: full ? readAt : state.fullAt });
    } catch (error) {
      this.deps.warn(error);
    } finally {
      this.refreshing = false;
    }
  }

  private keep(state: CachedTasks): void {
    this.state = state;
    try {
      this.deps.save(state);
    } catch (error) {
      // The cache still works from memory; only a restart loses it.
      this.deps.warn(error);
    }
  }
}
