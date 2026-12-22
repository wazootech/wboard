import { describe, expect, test } from "bun:test";
import type { RunRecord } from "@/core/run.ts";
import { GITHUB } from "@/core/scm/github.ts";
import type { CardEvidence } from "@/core/seal/view.ts";
import type { SessionSpend } from "@/core/spend.ts";
import { cardKeys, spendOnCards } from "@/worker/card-key.ts";
import type { DelegationStore } from "@/worker/delegations.ts";
import { EventLog } from "@/worker/event-log.ts";
import { RepositoryRegistry } from "@/worker/repository-registry.ts";
import { createRunTables, saveRun } from "@/worker/run-tables.ts";
import { handleRuns } from "@/worker/runs-route.ts";
import { runsAt } from "@/worker/seal-route.ts";
import { RunStore } from "@/worker/runs.ts";
import { handleSpend, SpendStore } from "@/worker/spend.ts";
import { memorySql } from "./fixtures/memory-sql.ts";
import { session } from "./fixtures/run-world.ts";

const APP = "acme/app#7";
const WEB = "acme/web#7";

/** world has repository 1's run under `acme/app`; `renamed` sees it as `acme/Web`, and `reused` gives the name away. */
function world() {
  const sql = memorySql();
  createRunTables(sql);
  const repos = new RepositoryRegistry(sql, () => 1000);
  const see = (id: string, name: string, readAt: number) =>
    repos.record({ provider: GITHUB, id, name, askedName: name, readAt, providerCreatedAt: 1 }).repo;
  const one = see("1", "acme/app", 10);
  const run = (id: string, over: Partial<RunRecord> = {}, repo?: typeof one) => {
    const record = session({ id, intentKey: id, task: APP, nativeId: `sesn_${id}`, startedAt: Date.now(), ...over });
    saveRun(sql, record, true, repo);
    return record;
  };
  const renamed = () => see("1", "acme/Web", 20);
  const reused = () => see("2", "acme/app", 30);
  const spend = (runId: string): SessionSpend =>
    ({ session: `sesn_${runId}`, task: APP, cents: 5, startedAt: Date.now() }) as SessionSpend;
  return { sql, one, run, see, renamed, reused, spend };
}

describe("a card's records follow its repository (#250)", () => {
  test("a run's key is its repository's last seen name, until another repository has that name", () => {
    const w = world();
    w.run("ws_1", {}, w.one);
    w.run("ws_old");
    const key = (id: string) => cardKeys(w.sql)(id, APP);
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
    expect(cardKeys(w.sql)("ws_1", APP)).toBeUndefined();
    expect(spendOnCards(w.sql, [w.spend("ws_1")])).toEqual([]);
  });

  test("spend moves with its run, and a session that is no run's stays", () => {
    const w = world();
    w.run("ws_1", {}, w.one);
    w.renamed();
    const moved = spendOnCards(w.sql, [w.spend("ws_1"), w.spend("hook")]);
    expect(moved.map((s) => [s.session, s.task])).toEqual([
      ["sesn_ws_1", WEB],
      ["sesn_hook", APP],
    ]);
    const store = new SpendStore(w.sql);
    expect(store.onCards([w.spend("ws_1")])[0]?.task).toBe(WEB);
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
