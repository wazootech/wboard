import { expect, test } from "bun:test";
import { rebuildRuns, rebuildSpend } from "@/core/log/project.ts";
import type { ReadEvent } from "@/core/log/types.ts";
import { cursorOf } from "@/worker/cursor.ts";
import { draft } from "./fixtures/event-draft.ts";
import { session, spent, world } from "./fixtures/run-world.ts";

const all = (w: ReturnType<typeof world>): ReadEvent[] => w.log.range(0, 1000);

test("the run rebuild matches the live session table", () => {
  const w = world();
  w.sessions.add(session({ state: "starting" }));
  w.sessions.update("ws_1", { move: { state: "running" } });
  w.sessions.update("ws_1", { move: { state: "waiting" } });
  w.sessions.update("ws_1", { move: { state: "running" } });
  w.sessions.update("ws_1", { move: { state: "completed" } });
  const { value, skipped } = rebuildRuns(all(w));
  expect(skipped).toBe(0);
  expect(value.get("ws_1")?.state as string).toBe(w.sessions.get("ws_1")?.state as string);
  expect(value.get("ws_1")?.terminal).toBe(true);
});

test("each ended state rebuilds as the table's state", () => {
  for (const end of ["completed", "failed", "stopped", "lost"] as const) {
    const w = world();
    w.sessions.add(session({ state: "starting" }));
    w.sessions.update("ws_1", { move: { state: "running" } });
    w.sessions.update("ws_1", { move: { state: end } });
    const run = rebuildRuns(all(w)).value.get("ws_1");
    expect(w.sessions.get("ws_1")?.state).toBe(end);
    expect([run?.state, run?.terminal]).toEqual([end, true]);
  }
});

test("a run still going rebuilds as not terminal", () => {
  const w = world();
  w.sessions.add(session({ state: "starting" }));
  w.sessions.update("ws_1", { move: { state: "running" } });
  const run = rebuildRuns(all(w)).value.get("ws_1");
  expect([run?.state, run?.terminal]).toEqual(["running", false]);
});

test("an unknown kind or terminal code is skipped and counted, never an error", () => {
  const w = world();
  w.log.append(draft());
  const known = all(w);
  const odd = [
    ...known,
    { ...known[0]!, seq: 2, kind: { unknown: "run_teleported" } },
    { ...known[0]!, seq: 3, kind: "run_completed", terminal_code: { unknown: "vanished" } },
    { ...known[0]!, seq: 4, kind: "run_activity_changed", activity: { unknown: "levitating" } },
    { ...known[0]!, seq: 5, kind: "run_completed", terminal_code: "expired" },
    { ...known[0]!, seq: 6, kind: "run_failed", terminal_code: "completed" },
  ] as ReadEvent[];
  const { value, skipped } = rebuildRuns(odd);
  expect(skipped).toBe(5);
  expect(value.get("ws_1")?.state).toBe("running");
});

test("the spend rebuild matches the live table and never turns unknown into zero", () => {
  const w = world();
  w.spend.record(spent({ session: "sesn_1", cents: 42, endedAt: 1 }));
  w.spend.record(spent({ session: "sesn_2", cents: 0, unknown: "usage", endedAt: 1 }));
  w.spend.record(spent({ session: "sesn_3", task: "acme/app#8", cents: 7, endedAt: 1 }));
  const live = spent({ session: "sesn_4", cents: 5 });
  w.spend.record(live);
  const { value, skipped } = rebuildSpend(all(w), w.spend.recent());
  expect(skipped).toBe(0);
  expect(value.tasks.get("acme/app#7")).toEqual({ cents: 42, unknown: 1 });
  expect(value.tasks.get("acme/app#8")).toEqual({ cents: 7, unknown: 0 });
  expect(value.live).toEqual({ cents: 5, unknown: 0 });
  // The table's own per-task figures, from the same rows, are the rebuilt ones.
  const ended = w.spend.recent().filter((row) => row.endedAt !== undefined);
  for (const [task, projected] of value.tasks) {
    const rows = ended.filter((row) => row.task === task);
    expect(projected.cents).toBe(rows.filter((row) => !row.unknown).reduce((sum, row) => sum + row.cents, 0));
    expect(projected.unknown).toBe(rows.filter((row) => row.unknown).length);
  }
  const liveRows = w.spend.recent().filter((row) => row.endedAt === undefined);
  expect(value.live).toEqual({ cents: liveRows.reduce((sum, row) => sum + row.cents, 0), unknown: 0 });
});

test("spend rebuild skips unknown kinds and counts them", () => {
  const w = world();
  w.spend.record(spent({ endedAt: 1 }));
  const odd = [...all(w), { ...all(w)[0]!, kind: { unknown: "later_kind" } }] as ReadEvent[];
  expect(rebuildSpend(odd, []).skipped).toBe(1);
});

test("the log tail is the cursor", () => {
  const w = world();
  expect(cursorOf(w.log)).toBe(0);
  w.spend.record(spent({ endedAt: 1 }));
  expect(cursorOf(w.log)).toBe(2);
});
