import { expect, test } from "bun:test";
import { type CachedTasks, FULL_MS, type Snapshot, STALE_MS, TaskCache, type TaskReader } from "@/core/task-cache.ts";
import type { Task } from "@/core/task.ts";
import { lastSnapshot } from "@/hosted/tasks.ts";
import { streamLines } from "@/web/ndjson.ts";

const task = (number: number): Task => ({
  id: `acme/app#${number}`,
  kind: "issue",
  repo: "acme/app",
  number,
  title: `Task ${number}`,
  url: `https://github.com/acme/app/issues/${number}`,
  state: "open",
  assignees: [],
  labels: [],
  updatedAt: "2026-12-13T00:00:00Z",
  sessions: [],
});

/** World is a fake clock, store and GitHub for one TaskCache, with a log of what the reader was asked. */
interface World {
  cache: TaskCache;
  log: string[];
  stored: () => CachedTasks | undefined;
  advance: (ms: number) => void;
  /** settle waits for background refreshes to finish. */
  settle: () => Promise<void>;
  reader: TaskReader;
}

function world(options: { bands?: number[][]; changed?: number[]; fail?: boolean } = {}): World {
  let now = 1_000_000;
  let stored: CachedTasks | undefined;
  const log: string[] = [];
  const work: Promise<unknown>[] = [];
  const cache = new TaskCache({
    now: () => now,
    load: () => stored,
    save: (tasks) => void (stored = tasks),
    background: (promise) => void work.push(promise),
    warn: (error) => void log.push(`warn ${String(error)}`),
  });
  const reader: TaskReader = {
    async full(onLists) {
      log.push("full");
      if (options.fail) throw new Error("GitHub is down");
      const lists: Task[][] = [];
      for (const band of options.bands ?? [[1]]) {
        lists.push(band.map(task));
        onLists(lists.map((list) => list.slice()));
        await Promise.resolve();
      }
      return lists;
    },
    async changed(lists, since) {
      log.push(`changed since ${since}`);
      return [...lists, (options.changed ?? []).map(task)];
    },
  };
  return {
    cache,
    log,
    reader,
    stored: () => stored,
    advance: (ms) => void (now += ms),
    settle: async () => void (await Promise.all(work)),
  };
}

const ids = (snapshot: Snapshot) => snapshot.tasks.map((item) => item.number);

test("a cold read sends each band, then a done snapshot, and keeps the result", async () => {
  const w = world({ bands: [[1], [2, 3]] });
  const seen: Snapshot[] = [];
  await w.cache.read("k", w.reader, (snapshot) => seen.push(snapshot));
  expect(seen.map((s) => [ids(s), s.done])).toEqual([
    [[1], false],
    [[1, 2, 3], false],
    [[1, 2, 3], true],
  ]);
  expect(w.stored()).toMatchObject({ key: "k", readAt: 1_000_000, fullAt: 1_000_000 });
});

test("requests during a cold read share it, and a late one starts from the latest band", async () => {
  const w = world({ bands: [[1], [2]] });
  const first: number[][] = [];
  const second: number[][] = [];
  let b: Promise<void> | undefined;
  const a = w.cache.read("k", w.reader, (s) => {
    first.push(ids(s));
    b ??= w.cache.read("k", w.reader, (late) => second.push(ids(late)));
  });
  await Promise.all([a, b]);
  expect(w.log).toEqual(["full"]);
  expect(second[0]).toEqual([1]);
  expect(second.at(-1)).toEqual([1, 2]);
});

test("a fresh cache answers without reading GitHub", async () => {
  const w = world();
  await w.cache.read("k", w.reader, () => {});
  w.advance(STALE_MS);
  const seen: Snapshot[] = [];
  await w.cache.read("k", w.reader, (s) => seen.push(s));
  await w.settle();
  expect(w.log).toEqual(["full"]);
  expect(seen).toEqual([{ tasks: [task(1)], readAt: 1_000_000, done: true }]);
});

test("a stale cache answers at once and reads only what changed in the background", async () => {
  const w = world({ changed: [9] });
  await w.cache.read("k", w.reader, () => {});
  w.advance(STALE_MS + 1);
  const seen: number[][] = [];
  await w.cache.read("k", w.reader, (s) => seen.push(ids(s)));
  await w.cache.read("k", w.reader, () => {});
  await w.settle();
  expect(seen).toEqual([[1]]);
  expect(w.log).toEqual(["full", "changed since 1000000"]);
  expect(w.stored()).toMatchObject({ readAt: 1_000_000 + STALE_MS + 1, fullAt: 1_000_000 });
  await w.cache.read("k", w.reader, (s) => seen.push(ids(s)));
  expect(seen.at(-1)).toEqual([1, 9]);
});

test("after FULL_MS a refresh reads everything again", async () => {
  const w = world();
  await w.cache.read("k", w.reader, () => {});
  w.advance(FULL_MS + 1);
  await w.cache.read("k", w.reader, () => {});
  await w.settle();
  expect(w.log).toEqual(["full", "full"]);
  expect(w.stored()?.fullAt).toBe(1_000_000 + FULL_MS + 1);
});

test("a stored cache survives a restart, and another config reads afresh", async () => {
  const w = world();
  await w.cache.read("k", w.reader, () => {});
  const restarted = new TaskCache({
    now: () => 1_000_000,
    load: w.stored,
    save() {},
    background() {},
    warn() {},
  });
  await restarted.read("k", w.reader, () => {});
  expect(w.log).toEqual(["full"]);
  await restarted.read("other", w.reader, () => {});
  expect(w.log).toEqual(["full", "full"]);
});

test("a failed read is not kept, and the stream ends with the error", async () => {
  const w = world({ fail: true });
  const response = streamLines<Snapshot>((emit) => w.cache.read("k", w.reader, emit));
  expect(await response.text()).toBe('{"error":"GitHub is down"}\n');
  expect(w.stored()).toBeUndefined();
  await expect(lastSnapshot(streamLines<Snapshot>((emit) => w.cache.read("k", w.reader, emit)))).rejects.toThrow(
    "down",
  );
  expect(w.log).toEqual(["full", "full"]);
});

test("lastSnapshot reads a stream to its done line", async () => {
  const w = world({ bands: [[1], [2]] });
  const snapshot = await lastSnapshot(streamLines<Snapshot>((emit) => w.cache.read("k", w.reader, emit)));
  expect([ids(snapshot), snapshot.done]).toEqual([[1, 2], true]);
});
