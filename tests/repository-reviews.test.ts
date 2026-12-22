import { describe, expect, test } from "bun:test";
import type { ReviewRecord } from "@/backend/review-policy/record.ts";
import { roundAfter } from "@/backend/review-policy/rounds.ts";
import { GITHUB } from "@/core/scm/github.ts";
import { RepositoryRegistry } from "@/worker/repository-registry.ts";
import { saveRun } from "@/worker/run-tables.ts";
import { RunStore } from "@/worker/runs.ts";
import { overrideWorld, PULL, refused } from "./fixtures/override-world.ts";
import { session } from "./fixtures/run-world.ts";

const WEB_PULL = "https://github.com/acme/web/pull/5";

/** renamed is the review world after `acme/app` was renamed, with one newer review run under the new name. */
async function renamed(pullRequest = WEB_PULL) {
  const w = await overrideWorld();
  const review = { pullRequest, round: 2, writer: "ws_0" };
  const over = { id: "ws_2", task: "acme/web#7", intentKey: "r2", startedAt: w.record.startedAt + 1, review };
  saveRun(w.sql, session(over), true);
  const registry = new RepositoryRegistry(w.sql);
  const see = (runId: string, name: string) =>
    registry.record({
      provider: GITHUB,
      id: "1",
      name,
      providerCreatedAt: 1,
      readAt: Date.now(),
      runId,
      askedName: name,
    });
  see(w.record.id, "acme/app");
  see("ws_2", "acme/web");
  return w;
}

/** other adds a run of repository 2, which took the name `acme/app`, newer than the review under it. */
function other(w: Awaited<ReturnType<typeof renamed>>, id: string, review: ReviewRecord | undefined) {
  const over = { id, task: w.record.task, intentKey: id, startedAt: w.record.startedAt + 2, review };
  saveRun(w.sql, session(over), true);
  const sighting = { provider: GITHUB, id: "2", name: "acme/app", providerCreatedAt: 2, readAt: Date.now() + 1 };
  new RepositoryRegistry(w.sql).record({ ...sighting, runId: id, askedName: "acme/app" });
}

describe("reviews of a renamed repository's pull request (#250)", () => {
  test("the work item's runs under an earlier name are its runs", async () => {
    const w = await renamed();
    const store = new RunStore(w.sql);
    expect(store.forTask(w.record.task).map((run) => run.id)).toEqual([w.record.id, "ws_2"]);
  });

  test("a newer review under the new name replaces the decision", async () => {
    await refused(await renamed(), 409, "newer review");
  });

  test("once the old name is another repository's, the newer review under the new name still replaces it", async () => {
    const w = await renamed();
    other(w, "ws_3", undefined);
    await refused(w, 409, "newer review");
  });

  test("a newer review of another repository that took the name blocks nothing", async () => {
    const w = await renamed();
    w.sql.exec("DELETE FROM sessions WHERE id = 'ws_2'");
    other(w, "ws_3", { pullRequest: PULL, round: 2, writer: "ws_0" });
    expect((await w.send("override-gate")).status).toBe(200);
  });

  test("a review only guessed to be newer blocks nothing", async () => {
    const w = await renamed();
    w.sql.exec("DELETE FROM repository_runs WHERE run_id != 'ws_2'");
    // The old name is repository 1's again, so the run under the new name is a guess for a review with no row.
    const sighting = { provider: GITHUB, id: "1", name: "acme/app", providerCreatedAt: 1, readAt: Date.now() + 1 };
    new RepositoryRegistry(w.sql).record({ ...sighting, runId: "ws_seen", askedName: "acme/app" });
    expect((await w.send("override-gate")).status).toBe(200);
  });

  test("its rounds count, so a rename does not start them again", async () => {
    const w = await renamed();
    const runs = new RunStore(w.sql).forTask(w.record.task);
    const ended = runs.map((run) => ({ ...run, startedAt: 1, state: "completed" as const }));
    const writer = session({ id: "ws_w", task: "acme/app#7", startedAt: 2, endedAt: 3 });
    expect(roundAfter(writer, PULL, ended)).toBe(3);
  });

  test("a pull request of another number, or in another repository's link, is not it", async () => {
    for (const other of ["https://github.com/acme/web/pull/6", "https://github.com/acme/other/pull/5"]) {
      const w = await renamed(other);
      expect((await w.send("override-gate")).status).toBe(200);
    }
  });
});
