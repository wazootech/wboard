import { describe, expect, test } from "bun:test";
import type { RunRecord } from "@/core/run.ts";
import { buildBoard } from "@/core/board.ts";
import type { Task } from "@/core/task.ts";
import { placeReads } from "@/hosted/card-place.ts";
import type { DelegationStore } from "@/worker/delegations.ts";
import { EventLog } from "@/worker/event-log.ts";
import { runsAt } from "@/worker/seal-route.ts";
import { RunStore } from "@/worker/runs.ts";
import { handleSpend, SpendStore } from "@/worker/spend.ts";
import { APP, item, reads, WEB, world } from "./fixtures/card-world.ts";

const PULL = "https://github.com/acme/app/pull/9";
const review = { writer: "ws_w", round: 1, pullRequest: PULL, head: "a" };
const ended = (outcome: "human" | "merge", round = 1) => {
  const action = { stage: "done", outcome, reason: outcome, verdictId: "vd_0" } as never;
  // Round 2 names no writer with a row, so a run given no repository has none to copy.
  const writer = round === 1 ? "ws_w" : "ws_none";
  return { state: "completed" as const, review: { ...review, writer, round, action } };
};

type World = ReturnType<typeof world>;

/** on places what the Worker reads on a board of these tasks. */
const on = async (w: World, tasks: Task[], spent: string[] = []) =>
  placeReads(await reads(w, spent.map(w.spend)), buildBoard(tasks));

const keys = (placed: Awaited<ReturnType<typeof on>>) => ({
  reviews: [...placed.reviews.data.keys()],
  evidence: [...placed.evidence.data.keys()],
  spend: [...placed.spend.keys()],
});
const all = (task: string) => ({ reviews: [task], evidence: [task], spend: [task] });

/** renamedWorld has a writer, its review and their spend under `acme/app`, of repository 1. */
function renamedWorld() {
  const w = world();
  w.run("ws_w", { state: "completed" }, w.one);
  w.run("ws_r", ended("human"), w.one);
  return w;
}

describe("a card's records follow its repository (#250)", () => {
  test("they move to the card that the board's own read gives the same repository ID, seen or unseen", async () => {
    const placed = await on(renamedWorld(), [item(WEB, "1")], ["ws_w"]);
    expect(keys(placed)).toEqual(all(WEB));
  });

  test.each([
    ["another repository's ID", [item(WEB, "2")]],
    ["no repository ID", [item(WEB)]],
    ["a hidden card", [item(WEB, "1", "closed")]],
    ["another item's card", [item("acme/web#8", "1")]],
  ])("a card with %s takes nothing, whatever was seen under its name", async (_, tasks) => {
    const w = renamedWorld();
    w.renamed();
    expect(keys(await on(w, tasks, ["ws_w"]))).toEqual(all(APP));
  });

  test("a renamed repository's records leave the name another repository took, and that one's stay", async () => {
    const w = renamedWorld();
    const two = w.reused();
    w.run("ws_w2", { state: "completed", startedAt: Date.now() - 1000 }, two);
    const placed = await on(w, [item(APP, "2"), item(WEB, "1")]);
    expect(placed.evidence.data.get(WEB)?.runId).toBe("ws_w");
    expect(placed.evidence.data.get(APP)?.runId).toBe("ws_w2");
    expect([...placed.reviews.data.keys()]).toEqual([WEB]);
  });

  test("two repositories that both left a name keep it whole, whose runs are interleaved", async () => {
    const w = world();
    const writer = (id: string, ago: number, repo: typeof w.one) =>
      w.run(id, { state: "completed", startedAt: Date.now() - ago }, repo);
    writer("ws_old", 3000, w.one);
    writer("ws_w2", 2000, w.reused());
    writer("ws_w", 1000, w.one);
    const placed = await on(w, [item(APP, "3"), item(WEB, "1"), item("acme/new#7", "2")]);
    expect(Object.fromEntries([...placed.evidence.data].map(([task, e]) => [task, e.runId]))).toEqual({
      [APP]: "ws_w",
      [WEB]: "ws_w",
      "acme/new#7": "ws_w2",
    });
  });

  test("a later review with no registry row replaces an objection when nothing was renamed", async () => {
    const w = renamedWorld();
    w.run("ws_new", { ...ended("merge", 2), startedAt: Date.now() + 1 });
    const placed = await on(w, [item(APP, "1")]);
    expect(placed.reviews.data.get(APP)).toMatchObject({ runId: "ws_new", status: "merged" });
    expect(placed.reviews.displaced).toEqual([]);
  });

  test.each([
    ["no registry row", false, "ws_r", "ws_new"],
    ["a row of the same repository", true, "ws_new", "ws_r"],
  ])("a moved objection, against a newer review with %s", async (_, rowed, shown, listed) => {
    const w = renamedWorld();
    const repo = rowed ? w.one : undefined;
    w.run("ws_new", { task: WEB, ...ended("merge", 2), startedAt: Date.now() + 1 }, repo);
    const placed = await on(w, [item(WEB, "1")]);
    expect(placed.reviews.data.get(WEB)?.runId).toBe(shown);
    expect(placed.reviews.displaced.map((d) => [d.task, d.value.runId])).toEqual([[WEB, listed]]);
  });

  test("one harness session ID on two work items moves only the spend of the run that was on that item", async () => {
    const w = world();
    const other = w.see("3", "acme/lib", 10);
    w.run("ws_1", { nativeId: "shared" }, w.one);
    w.run("ws_2", { nativeId: "shared", task: "acme/lib#7" }, other);
    const spent = { ...w.spend("ws_1"), session: "shared" };
    const read = await reads(w, [spent, { ...spent, task: "acme/lib#7", cents: 7 }]);
    const placed = placeReads(read, buildBoard([item(WEB, "1"), item("acme/kit#7", "3")]));
    expect(Object.fromEntries([...placed.spend].map(([task, t]) => [task, t.cents]))).toEqual({
      [WEB]: 5,
      "acme/kit#7": 7,
    });
  });

  test("moved spend is added to the card's own and counted once", async () => {
    const w = renamedWorld();
    w.run("ws_hook", { task: WEB });
    const placed = await on(w, [item(WEB, "1"), item(APP, "2")], ["ws_w"]);
    const read = await reads(w, [w.spend("ws_w"), { ...w.spend("ws_hook"), task: WEB }]);
    const both = placeReads(read, buildBoard([item(WEB, "1")])).spend;
    expect([...placed.spend.keys()]).toEqual([WEB]);
    expect([...both.entries()].map(([task, t]) => [task, t.cents, t.sessions.length])).toEqual([[WEB, 10, 2]]);
  });

  test("a card's verdict record is read under the name its run started with, once", async () => {
    const asked: string[] = [];
    const record = (task: string, pull: string) => void asked.push(`${task} ${pull}`);
    await reads(renamedWorld(), [], record);
    expect(asked).toEqual([`${APP} acme/app#9`]);
  });
});

test("the board's spend and runs routes say which repository each name's records are of", async () => {
  const w = world();
  w.run("ws_1", { state: "completed" }, w.one);
  const store = new SpendStore(w.sql);
  store.record({ ...w.spend("ws_1"), userId: 42, payer: "org" });
  const spent = await handleSpend(new Request("https://p/internal/spend/sessions"), store);
  const log = new EventLog(w.sql, () => "acme");
  const storage = { sql: w.sql, kv: { get: () => undefined, put() {}, delete: () => false, list: () => [] } };
  const request = new Request("https://p/internal/runs/?evidence");
  const delegations = undefined as unknown as DelegationStore;
  const answer = await runsAt(request, new RunStore(w.sql), log, delegations, storage);
  const part = { task: APP, repo: w.one, keys: [expect.stringContaining('"1"')] };
  for (const response of [spent, answer])
    expect(((await response.json()) as { parts: RunRecord[] }).parts).toMatchObject([part]);
});
