import { describe, expect, test } from "bun:test";
import { newRecord } from "@/backend/records.ts";
import { startReview } from "@/backend/review-policy/reviewer.ts";
import { roundAfter } from "@/backend/review-policy/rounds.ts";
import { GITHUB } from "@/core/scm/github.ts";
import type { VerdictRecord } from "@/core/verdict/record.ts";
import { syncOrg } from "@/worker/cloud-sync.ts";
import { RepositoryRegistry } from "@/worker/repository-registry.ts";
import { reserveStart } from "@/worker/reserve.ts";
import { saveRun } from "@/worker/run-tables.ts";
import { SEEDED } from "./fixtures/memory-sql.ts";
import { reviewed } from "./fixtures/review-acting.ts";
import { PR, TASK, world } from "./fixtures/review-world.ts";
import { session } from "./fixtures/run-world.ts";

type World = ReturnType<typeof world>;

const APP = "acme/app";
const WEB = "acme/web";

/** see records repository `id` under `name`, as the run `runId` read it, and returns wboard's ID. */
function see(w: World, id: string, name: string, runId: string) {
  const registry = new RepositoryRegistry(w.sql, () => w.now.at);
  const sighting = { provider: GITHUB, id, name, providerCreatedAt: 1, readAt: w.now.at, runId, askedName: name };
  return registry.record(sighting).repo;
}

const rowOf = (w: World, runId: string) => new RepositoryRegistry(w.sql).byRun(runId)?.repo;

/** earlier saves an ended review of pull request 9 under a repository name, with a registry row when `id` is given. */
function earlier(w: World, run: string, name: string, round: number, at: number, id?: string) {
  const review = { pullRequest: `https://github.com/${name}/pull/9`, round, writer: "ws_before" };
  const over = { id: run, task: `${name}#7`, intentKey: `review|${name}/pull/9|${round}`, startedAt: at, review };
  saveRun(w.sql, session({ ...over, state: "completed" }), true);
  if (id) see(w, id, name, run);
}

/** reported is a world whose writer reported done, with its repository's row when `id` is given. */
async function reported(id?: string) {
  const w = world();
  const repo = id ? see(w, id, APP, w.writer.id) : undefined;
  w.finish();
  await syncOrg(w.deps);
  return { ...w, repo };
}

describe("reviewers, fixers and restarts keep the repository of the run they follow (#250)", () => {
  test("a reviewer, its fixer and a restart take the writer's, and a Start under the new name meets them", async () => {
    const w = await reviewed();
    const repo = see(w, "1", APP, w.writer.id);
    // The first reviewer started before the writer had a row, so it has none, and none by name.
    const first = w.reviewers()[0]!;
    expect(rowOf(w, first.id)).toBeUndefined();
    const usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, activeSeconds: 0 };
    const move = { state: "failed" as const, endedBy: "adapter" as const, reason: "no show" };
    w.store.update(first.id, { move, usage: { ...usage, cents: 5 } });
    await startReview(w.deps, w.store.get(w.writer.id)!, PR, w.store.get(first.id));
    const again = w.reviewers().at(-1)!;
    expect([again.retryOf, rowOf(w, again.id)]).toEqual([first.id, repo]);
    w.say(again.nativeId, "iterate");
    await syncOrg(w.deps);
    const fixer = w.fixers()[0]!;
    expect(rowOf(w, fixer.id)).toBe(repo!);
    // Renamed: the new name's runs are these, and a Start that read the repository finds the live fixer.
    see(w, "1", WEB, "ws_later");
    expect(w.store.forTask(`${WEB}#7`).map((run) => run.id)).toContain(fixer.id);
    const pilot = { userId: 42, login: "ada" };
    const wanted = newRecord(
      { pilot, task: `${WEB}#7`, model: "m", payer: "org", delegation: SEEDED },
      w.adapter,
      w.now.at,
    );
    const start = reserveStart(w.store, wanted, undefined, repo);
    expect(start).toMatchObject({ kind: "conflict", holder: { id: fixer.id } });
  });

  test("a fixer meets a live run of its repository under the new name", async () => {
    const w = await reported("1");
    const reviewer = w.reviewers()[0]!;
    const live = { id: "ws_web", task: `${WEB}#7`, intentKey: "web", state: "running" as const };
    saveRun(w.sql, session(live), true);
    see(w, "1", WEB, "ws_web");
    w.store.update(reviewer.id, { move: { state: "completed", endedBy: "adapter", reason: "ITERATE" } });
    const fixes = { pullRequest: PR, round: 1, reviewer: reviewer.id };
    // Under a delegation with no runs of its own, only the followed row says which repository this is.
    w.sql.exec(
      "INSERT INTO delegations (id, work_item, status, delegator, expires_at, detail) VALUES ('dlg_new', ?, 'granted', 'a', 0, '{}')",
      TASK,
    );
    const wanted = session({ id: "ws_fix", task: TASK, intentKey: "fix", fixes, delegation: "dlg_new" });
    expect(reserveStart(w.store, wanted)).toMatchObject({ kind: "conflict", holder: { id: "ws_web" } });
  });

  test("a reviewer of a writer with a row has one from its first sync", async () => {
    const w = await reported("1");
    expect(rowOf(w, w.reviewers()[0]!.id)).toBe(w.repo!);
  });
});

describe("only runs that surely are a pull request's use up its rounds (#250)", () => {
  test("another repository's reviews of the name neither count nor hand this one their reviewer", async () => {
    const w = world();
    earlier(w, "ws_a", APP, 1, 1, "2");
    earlier(w, "ws_b", APP, 2, 2, "2");
    see(w, "1", APP, w.writer.id);
    w.finish();
    await syncOrg(w.deps);
    const mine = w.reviewers().at(-1)!;
    expect([mine.review?.round, mine.review?.writer, mine.state]).toEqual([1, w.writer.id, "running"]);
    expect(mine.intentKey).toEndWith(`|${w.writer.id}`);
  });

  test("the sweep still owes a review when another repository's holds its key", () => {
    const w = world();
    earlier(w, "ws_a", APP, 1, 1, "2");
    see(w, "1", APP, w.writer.id);
    const usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, activeSeconds: 0 };
    const move = { state: "completed" as const, endedBy: "adapter" as const, reason: "done" };
    w.store.update(w.writer.id, { move, done: PR, usage: { ...usage, cents: 1 } });
    expect(w.store.unreviewed("fake").map((run) => run.id)).toEqual([w.writer.id]);
  });

  test("another repository's fixer of the name is not handed to this one", async () => {
    const w = await reviewed();
    see(w, "1", APP, w.writer.id);
    const key = "fix|acme/app/pull/9|1";
    const fixes = { pullRequest: PR, round: 1, reviewer: "ws_theirs" };
    saveRun(w.sql, session({ id: "ws_fix", intentKey: key, state: "completed", fixes, startedAt: 1 }), true);
    see(w, "2", APP, "ws_fix");
    see(w, "1", APP, w.reviewers()[0]!.id);
    w.say(w.reviewers()[0]!.nativeId, "iterate");
    await syncOrg(w.deps);
    const mine = w.fixers().filter((run) => run.id !== "ws_fix");
    expect(mine.map((run) => run.intentKey)).toEqual([`${key}|${w.reviewers()[0]!.id}`]);
  });

  test.each([false, true])(
    "writers of two work items share one pull request's review, as before (row: %p)",
    async (rowed) => {
      const w = await reported();
      // A row on the review alone says nothing about the second writer.
      if (rowed) see(w, "1", APP, w.reviewers()[0]!.id);
      const base = { id: "ws_8", task: "acme/app#8", intentKey: "eight", state: "completed" as const };
      const second = session({ ...base, done: PR, endedAt: w.now.at, delegation: SEEDED });
      w.store.add(second);
      const shared = await startReview(w.deps, second, PR);
      expect(shared?.id).toBe(w.reviewers()[0]!.id);
      expect(w.store.forTask("acme/app#8").map((run) => run.id)).toEqual(["ws_8"]);
    },
  );

  /** guessed is a writer with no row, on a name whose repository has two reviews under another name. */
  async function guessed(startedAt: number) {
    const w = world();
    earlier(w, "ws_a", WEB, 1, startedAt, "1");
    earlier(w, "ws_b", WEB, 2, startedAt, "1");
    see(w, "1", APP, "ws_sighted");
    w.finish();
    await syncOrg(w.deps);
    await syncOrg(w.deps);
    const held = w.store.forTask(TASK, w.writer.id).filter((run) => run.review && !run.guessed);
    return { ...w, held };
  }

  test("guessed rounds used up send it to a person, and use no round of its own", async () => {
    const w = await guessed(1);
    expect(w.held).toHaveLength(1);
    expect(w.held[0]).toMatchObject({ state: "failed", review: { round: 1, unused: true } });
    expect(w.held[0]?.reason).toContain("used every round");
    const later = { ...w.writer, startedAt: w.now.at + 10, endedAt: w.now.at + 20 };
    expect(roundAfter(later, PR, w.store.forTask(TASK, w.writer.id))).toBe(1);
  });

  test("a guessed review started after the writer ended is sent to a person, once", async () => {
    const w = await guessed(2_000_000);
    expect(w.held).toHaveLength(1);
    expect(w.held[0]?.reason).toContain("started after the work ended");
  });
});

/** passed is a review under `acme/app` that is about to say merge, its writer and reviewer rows of repository 1. */
async function passed() {
  const w = await reviewed();
  see(w, "1", APP, w.writer.id);
  const reviewer = w.reviewers()[0]!;
  see(w, "1", APP, reviewer.id);
  /** other adds a reviewer under the new name that started after this one, with or without a verdict. */
  const other = (verdict?: "iterate" | "merge") => {
    const review = { pullRequest: `https://github.com/${WEB}/pull/9`, round: 2, writer: "ws_x", verdict };
    const over = { id: "ws_web", task: `${WEB}#7`, intentKey: "web", startedAt: reviewer.startedAt + 1, review };
    saveRun(w.sql, session({ ...over, state: "completed", adapter: "elsewhere" }), true);
    see(w, "1", WEB, "ws_web");
  };
  const act = async (verdict: "iterate" | "merge") => {
    w.say(reviewer.nativeId, verdict);
    await syncOrg(w.deps);
    return w.action();
  };
  return { ...w, reviewer, other, act };
}

describe("a verdict under another name of the repository only objects (#250)", () => {
  test("with none, the pass merges", async () => {
    const w = await passed();
    expect((await w.act("merge"))?.outcome).toBe("merge");
  });

  test("a newer run asking for changes under the new name stops the older pass", async () => {
    const w = await passed();
    w.other("iterate");
    expect(await w.act("merge")).toMatchObject({ outcome: "human", reason: expect.stringContaining("another name") });
    expect(w.merges()).toEqual([]);
  });

  test("so does a newer saved verdict record there", async () => {
    const w = await passed();
    w.other();
    const saved = w.deps.internal.verdicts!;
    const record = { id: "vrd_w", pullRequest: `${WEB}#9`, status: "fail", recordedAt: w.now.at + 10_000 };
    w.deps.internal.verdicts = async (task) =>
      task === `${WEB}#7` ? [record as unknown as VerdictRecord] : saved(task);
    expect((await w.act("merge"))?.outcome).toBe("human");
  });

  test("a newer pass there stops nothing", async () => {
    const w = await passed();
    w.other("merge");
    const record = { id: "vrd_w", pullRequest: `${WEB}#9`, status: "pass", recordedAt: w.now.at + 10_000 };
    const saved = w.deps.internal.verdicts!;
    w.deps.internal.verdicts = async (task) =>
      task === `${WEB}#7` ? [record as unknown as VerdictRecord] : saved(task);
    expect((await w.act("merge"))?.outcome).toBe("merge");
  });

  test("a pass found there counts for nothing", async () => {
    const w = await passed();
    w.other("merge");
    const record = { id: "vrd_w", pullRequest: `${WEB}#9`, status: "pass", verifier: { runId: w.reviewer.id } };
    const saved = w.deps.internal.verdicts!;
    w.deps.internal.verdicts = async (task) =>
      task === `${WEB}#7` ? [record as unknown as VerdictRecord] : saved(task);
    w.deps.internal.appendVerdict = async (made) => made;
    w.now.at += 3_600_000;
    expect((await w.act("merge"))?.outcome).not.toBe("merge");
  });
});
