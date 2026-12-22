import { describe, expect, test } from "bun:test";
import type { RunRecord } from "@/core/run.ts";
import type { CardEvidence } from "@/core/seal/view.ts";
import { cardKeys } from "@/worker/card-key.ts";
import { spendOnCards } from "@/worker/card-spend.ts";
import type { DelegationStore } from "@/worker/delegations.ts";
import { EventLog } from "@/worker/event-log.ts";
import { handleRuns } from "@/worker/runs-route.ts";
import { runsAt } from "@/worker/seal-route.ts";
import { RunStore } from "@/worker/runs.ts";
import { handleSpend, SpendStore } from "@/worker/spend.ts";
import { APP, WEB, world } from "./fixtures/card-world.ts";

describe("a card's records follow its repository (#250)", () => {
  test("one harness session ID on two work items moves only the spend of the run that was on that item", () => {
    const w = world();
    const other = w.see("3", "acme/lib", 10);
    w.run("ws_1", { nativeId: "shared" }, w.one);
    w.run("ws_2", { nativeId: "shared", task: "acme/lib#7" }, other);
    w.see("3", "acme/kit", 40);
    const spent = { ...w.spend("ws_1"), session: "shared" };
    expect(Object.keys(spendOnCards(w.sql, [spent]).data)).toEqual([APP]);
    expect(Object.keys(spendOnCards(w.sql, [{ ...spent, task: "acme/lib#7" }]).data)).toEqual(["acme/kit#7"]);
  });

  test("evidence of a run with no certain card is on none, and listed as moved", async () => {
    const w = world();
    w.run("ws_w", {}, w.one);
    w.reused();
    const evidence = (run: RunRecord) => ({ runId: run.id }) as CardEvidence;
    const request = new Request("https://p/internal/runs/?evidence");
    const store = new RunStore(w.sql);
    const answer = await handleRuns(request, store, undefined, undefined, evidence, undefined, cardKeys(w.sql));
    const body = (await answer.json()) as { data: object; moved: unknown[] };
    expect(body.data).toEqual({});
    expect(body.moved).toEqual([{ task: APP, value: { runId: "ws_w" } }]);
  });

  test.each(["needs-you", "offer"])(
    "a newer review with no registry row does not replace a proven %s",
    async (kind) => {
      const w = world();
      const review = { writer: "ws_w", round: 1, pullRequest: "https://github.com/acme/app/pull/9", head: "a" };
      const action = { stage: "done", outcome: "human", reason: "two findings", verdictId: "vd_0" } as const;
      const held = { ...review, verdict: "request_changes" as never, action: action as never };
      const open =
        kind === "offer" ? { state: "running" as const, review: held } : { state: "failed" as const, review };
      w.run("ws_r", open, w.one);
      w.renamed();
      const merged = { ...review, action: { stage: "done", outcome: "merge", reason: "clean" } as never };
      w.run("ws_new", { task: WEB, state: "completed", review: merged, startedAt: Date.now() + 1 });
      const request = new Request("https://p/internal/runs/?reviews");
      const store = new RunStore(w.sql);
      const answer = await handleRuns(request, store, undefined, undefined, undefined, undefined, cardKeys(w.sql));
      type Body = { data: Record<string, { runId: string }>; moved: { task: string; value: { runId: string } }[] };
      const { data, moved } = (await answer.json()) as Body;
      expect(data[WEB]?.runId).toBe("ws_r");
      expect(moved.map((m) => [m.task, m.value.runId])).toContainEqual([WEB, "ws_new"]);
    },
  );

  test("a run's key is its repository's last seen name, until another repository has that name", () => {
    const w = world();
    w.run("ws_1", {}, w.one);
    w.run("ws_old");
    const key = (id: string) => cardKeys(w.sql).key(id, APP);
    expect([key("ws_1"), key("ws_old")]).toEqual([APP, APP]);
    w.renamed();
    expect([key("ws_1"), key("ws_old")]).toEqual([WEB, APP]);
    w.reused();
    expect(key("ws_1")).toBe(WEB);
  });

  test("a repository whose last name another took has no card", () => {
    const w = world();
    w.run("ws_1", {}, w.one);
    w.reused();
    expect(cardKeys(w.sql).key("ws_1", APP)).toBeUndefined();
    const spent = spendOnCards(w.sql, [w.spend("ws_1")]);
    expect(spent.data).toEqual({});
    expect(spent.moved.map((m) => [m.task, m.on, m.value.cents])).toEqual([[APP, undefined, 5]]);
  });

  test("spend moves with its run, and a session that is no run's stays", () => {
    const w = world();
    w.run("ws_1", {}, w.one);
    w.renamed();
    const { data, moved } = spendOnCards(w.sql, [w.spend("ws_1"), w.spend("hook")]);
    expect(Object.entries(data).map(([task, t]) => [task, t.sessions.map((s) => s.session)])).toEqual([
      [WEB, ["sesn_ws_1"]],
      [APP, ["sesn_hook"]],
    ]);
    expect(moved.map((m) => [m.task, m.on])).toEqual([[APP, WEB]]);
    const store = new SpendStore(w.sql);
    expect(Object.keys(store.onCards([w.spend("ws_1")]).data)).toEqual([WEB]);
  });

  test("evidence and reviews show on the new name, and another repository's under the old one stay apart", async () => {
    const w = world();
    const review = { writer: "ws_w", round: 1, pullRequest: "https://github.com/acme/app/pull/9", head: "a" };
    w.run("ws_w", { state: "completed" }, w.one);
    w.run("ws_r", { state: "completed", review }, w.one);
    w.renamed();
    const two = w.reused();
    w.run("ws_w2", { state: "completed", startedAt: Date.now() + 1 }, two);
    const store = new RunStore(w.sql);
    const asked: string[] = [];
    const get = async (query: string) => {
      const evidence = (run: RunRecord) => ({ runId: run.id }) as CardEvidence;
      const record = (task: string, pull: string) => void asked.push(task, pull);
      const request = new Request(`https://p/internal/runs/?${query}`);
      const answer = await handleRuns(request, store, undefined, undefined, evidence, record, cardKeys(w.sql));
      return ((await answer.json()) as { data: Record<string, { runId: string }> }).data;
    };
    const evidence = await get("evidence");
    expect(Object.entries(evidence).map(([task, e]) => [task, e.runId])).toEqual([
      [WEB, "ws_w"],
      [APP, "ws_w2"],
    ]);
    const reviews = await get("reviews");
    expect(Object.keys(reviews)).toEqual([WEB]);
    expect(asked).toEqual([APP, "acme/app#9"]);
  });
});

test("the board's spend and runs routes read by the card's name", async () => {
  const w = world();
  w.run("ws_1", { state: "completed" }, w.one);
  w.renamed();
  const store = new SpendStore(w.sql);
  store.record({ ...w.spend("ws_1"), userId: 42, payer: "org" });
  const spent = await handleSpend(new Request("https://p/internal/spend/sessions"), store);
  expect(Object.keys(((await spent.json()) as { data: object }).data)).toEqual([WEB]);
  const log = new EventLog(w.sql, () => "acme");
  const storage = { sql: w.sql, kv: { get: () => undefined, put() {}, delete: () => false, list: () => [] } };
  const url = "https://p/internal/runs/?evidence";
  const delegations = undefined as unknown as DelegationStore;
  const answer = await runsAt(new Request(url), new RunStore(w.sql), log, delegations, storage);
  expect(Object.keys(((await answer.json()) as { data: object }).data)).toEqual([WEB]);
});
