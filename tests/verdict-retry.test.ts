import { describe, expect, spyOn, test } from "bun:test";
import type { VerdictRecord } from "@/core/verdict/record.ts";
import type { RunUpdate } from "@/worker/run-update.ts";
import { syncOrg } from "@/worker/cloud-sync.ts";
import { CI_WAIT_MS } from "@/worker/review-act.ts";
import { DEPLOY_SETTLE_MS } from "@/worker/review-followup.ts";
import { NoRecord, recordVerdict } from "@/worker/verdict-record.ts";
import { type FakeGitHubOptions, HEAD_SHA } from "./fixtures/fake-github.ts";
import { reviewed } from "./fixtures/review-acting.ts";
import { scope, seal } from "./fixtures/seal-fixtures.ts";

/** quietly runs one call with its expected error logs muted. */
async function quietly(run: () => Promise<unknown>): Promise<void> {
  const quiet = spyOn(console, "error").mockImplementation(() => {});
  await run().finally(() => quiet.mockRestore());
}

/** flaky is a world whose verdict store fails its first `failures` appends. */
async function flaky(failures: number, writer = { profile: "prof_ada" }, github: FakeGitHubOptions = {}) {
  const r = await reviewed(github, undefined, undefined, writer);
  const stored: VerdictRecord[] = [];
  const tried: VerdictRecord[] = [];
  Object.assign(r.deps.internal, {
    verdicts: async () => [...stored],
    appendVerdict: async (record: VerdictRecord) => {
      if (tried.push(record) <= failures) throw new Error("append failed");
      stored.push(record);
      return record;
    },
  });
  const review = () => r.reviewers()[0]!.review!;
  const state = () => review().verdictRecord;
  const tick = () => quietly(() => syncOrg(r.deps));
  return { r, stored, tried, review, state, tick, appends: () => tried.length };
}

const RUNNING = [{ status: "in_progress", conclusion: null }];
const CLOSED = { pull: { state: "closed" } };
const PUSHED = { pull: { head: { sha: "e".repeat(40), ref: "wboard-7", repo: { full_name: "acme/app" } } } };

describe("a retry stores what the first try would have (#326)", () => {
  const cases: [string, FakeGitHubOptions, FakeGitHubOptions, string][] = [
    ["after the merge", {}, CLOSED, "holds"],
    ["after a push", {}, PUSHED, "holds"],
    ["after a close, with red CI", { runs: [{ status: "completed", conclusion: "failure" }] }, CLOSED, "broken"],
    ["after CI that was still pending passed", { runs: RUNNING }, { runs: undefined }, "not_checked"],
  ];
  for (const [name, before, after, ci] of cases)
    test(name, async () => {
      // With CI pending the review records nothing until the window has passed; else it also tries, and waits, first.
      const tries = before.runs === RUNNING ? 1 : 2;
      const w = await flaky(tries, undefined, before);
      w.r.say("fake_2", "merge");
      await w.tick();
      // Past the window the review is acted on though its save failed, and the sweep retries it.
      w.r.now.at += CI_WAIT_MS + 1;
      await w.tick();
      expect([w.appends(), w.state(), w.r.action()?.stage]).toEqual([tries, "due", "done"]);
      Object.assign(w.r.gh.options, after);
      w.r.now.at += 60_000;
      const calls = w.r.gh.calls.length;
      await w.tick();
      expect(w.stored).toEqual([w.tried[0]!]);
      expect(w.stored[0]?.checks[0]).toEqual({ name: "required_checks", status: ci as "holds" });
      expect(w.stored[0]?.coverage.covers.length).toBeGreaterThan(0);
      expect([w.state(), w.review().firstRead]).toEqual(["saved", undefined]);
      // The retry reads nothing from the pull request.
      expect(w.r.gh.calls.slice(calls).filter((c) => c.url.includes("/pulls/9/files"))).toEqual([]);
    });

  test("a pull request closed before the first read still records what an uncut review covered", async () => {
    const w = await flaky(0);
    w.r.say("fake_2", "merge");
    Object.assign(w.r.gh.options, CLOSED);
    await w.tick();
    expect(w.stored).toHaveLength(1);
    expect(w.stored[0]?.checks[0]).toEqual({ name: "required_checks", status: "not_checked" });
    expect(w.stored[0]?.coverage.covers).toEqual(["src/x.ts"]);
  });

  test("the seal is the first read's, even when a later capture supersedes it", async () => {
    const w = await flaky(1);
    const at = (id: string, over = {}) => seal({ id, scopes: [scope({ endRef: HEAD_SHA })], ...over });
    const seals = [at("seal_first")];
    w.r.deps.internal.sealsFor = async () => seals;
    w.r.say("fake_2", "human");
    await w.tick();
    seals.push(at("seal_later", { supersedesSealId: "seal_first" }));
    await w.tick();
    expect(w.stored.map((v) => v.checkpointId)).toEqual(["seal_first"]);
  });

  test("the first read is kept once: a later one never replaces it", async () => {
    const w = await flaky(Infinity);
    w.r.say("fake_2", "human");
    await w.tick();
    const first = w.review().firstRead!;
    const firstRead = { ...first, ci: "red" as const, at: first.at + 1 };
    await w.r.deps.internal.update(w.r.reviewers()[0]!.id, { recording: { firstRead } });
    expect(w.review().firstRead).toEqual(first);
  });

  const lost = {
    "the save throws": () => Promise.reject(new Error("registry down")),
    "the registry refuses it": () => Promise.resolve(undefined),
  };
  for (const [name, fail] of Object.entries(lost))
    test(`while the first read cannot be kept because ${name}, the review is not claimed`, async () => {
      const w = await flaky(0);
      const update = w.r.deps.internal.update;
      w.r.deps.internal.update = (id, change: RunUpdate) => (change.recording?.firstRead ? fail() : update(id, change));
      w.r.say("fake_2", "human");
      await w.tick();
      expect([w.appends(), w.state(), w.r.action()]).toEqual([0, "due", undefined]);
      w.r.deps.internal.update = update;
      await w.tick();
      expect([w.appends(), w.state(), w.r.action()?.outcome]).toEqual([1, "saved", "human"]);
    });

  test("a first read never kept goes to a person past the window, and is never recorded", async () => {
    const w = await flaky(0);
    const update = w.r.deps.internal.update;
    w.r.deps.internal.update = (id, change: RunUpdate) =>
      change.recording?.firstRead ? lost["the save throws"]() : update(id, change);
    w.r.say("fake_2", "merge");
    await w.tick();
    w.r.now.at += CI_WAIT_MS + 1;
    await w.tick();
    expect([w.r.action()?.outcome, w.r.merges().length]).toEqual(["human", 0]);
    w.r.deps.internal.update = update;
    await w.tick();
    expect([w.appends(), w.state()]).toEqual([0, "never"]);
  });
});

describe("saving a verdict record until it lands (#326)", () => {
  test("a save that fails once is retried before the review is claimed, and then merges", async () => {
    const w = await flaky(1);
    w.r.say("fake_2", "merge");
    await w.tick();
    // At most one try a tick.
    expect([w.appends(), w.stored.length, w.state(), w.r.action()]).toEqual([1, 0, "due", undefined]);
    await w.tick();
    expect([w.appends(), w.stored.length, w.state()]).toEqual([2, 1, "saved"]);
    expect(w.r.action()).toMatchObject({ stage: "done", outcome: "merge" });
    await w.tick();
    expect(w.appends()).toBe(2);
    expect(w.r.merges()).toHaveLength(1);
  });

  test("a retry that fails never stops the deploy check", async () => {
    const w = await flaky(0);
    const append = w.r.deps.internal.appendVerdict!;
    // The record lands and the merge goes ahead, but it is never noted as saved, so it stays owed.
    w.r.deps.internal.appendVerdict = async (record, context) => {
      await append(record, context);
      throw new Error("the answer was lost");
    };
    w.r.say("fake_2", "merge");
    await w.tick();
    expect([w.r.action()?.outcome, w.state()]).toEqual(["merge", "due"]);
    w.r.deps.internal.verdicts = () => Promise.reject(new Error("registry down"));
    w.r.now.at += DEPLOY_SETTLE_MS;
    await w.tick();
    expect([w.r.action()?.deploy, w.state()]).toEqual(["passed", "due"]);
  });

  test("the verdict is stamped due when it is read, so a review without the stamp is an earlier one", async () => {
    const w = await flaky(Infinity);
    w.r.say("fake_2", "human");
    await w.tick();
    expect(w.state()).toBe("due");
  });

  test("a review from before the stamp is still recorded", async () => {
    const w = await flaky(0);
    const update = w.r.deps.internal.update;
    w.r.deps.internal.update = (id, change: RunUpdate) => {
      const { verdictRecord: _stamp, ...review } = change.review ?? {};
      return update(id, change.review ? { ...change, review: review as RunUpdate["review"] } : change);
    };
    w.r.say("fake_2", "merge");
    await w.tick();
    expect([w.stored.length, w.state()]).toEqual([1, undefined]);
  });

  test("a settled record never changes, and is not tried again", async () => {
    const w = await flaky(0);
    w.r.say("fake_2", "merge");
    await w.tick();
    await w.tick();
    await w.r.deps.internal.update(w.r.reviewers()[0]!.id, { recording: { state: "never" } });
    expect([w.appends(), w.state()]).toEqual([1, "saved"]);
  });

  test("a refusal no retry can change is marked never and tried once", async () => {
    const w = await flaky(0, { profile: "" });
    w.r.say("fake_2", "human");
    await w.tick();
    await w.tick();
    expect([w.appends(), w.state()]).toEqual([0, "never"]);
    expect(await w.r.deps.internal.unacted(w.r.deps.adapter.id)).toEqual([]);
  });

  test("a review that names no writer, a foreign pull request and a refused record are never recorded", async () => {
    const w = await flaky(0);
    w.r.say("fake_2", "human");
    await w.tick();
    const run = w.r.reviewers()[0]!;
    const as = (id: string, review: object) =>
      recordVerdict(w.r.deps, { ...run, id, review: { ...run.review!, ...review } });
    await expect(as("ws_alone", { writer: "" })).rejects.toBeInstanceOf(NoRecord);
    await expect(as("ws_far", { pullRequest: "https://github.com/other/repo/pull/1" })).rejects.toBeInstanceOf(
      NoRecord,
    );
    const get = w.r.deps.internal.get;
    w.r.deps.internal.get = async (id) => ({ ...(await get(id))!, profile: "prof\nada" });
    await expect(as("ws_bad", {})).rejects.toBeInstanceOf(NoRecord);
  });

  test("reviews to act on come first, then the records least recently tried", async () => {
    const w = await flaky(Infinity);
    w.r.say("fake_2", "human");
    await w.tick();
    const owing = w.r.reviewers()[0]!;
    const add = (id: string, over: object) => {
      w.r.store.add({ ...owing, id, intentKey: id, review: { ...owing.review!, ...over } });
      w.r.store.update(id, { move: { state: "completed", endedBy: "adapter", reason: "r" } });
    };
    add("ws_waiting", { action: undefined });
    add("ws_untried", {});
    const listed = async () => (await w.r.deps.internal.unacted(w.r.deps.adapter.id)).map((run) => run.id);
    expect(await listed()).toEqual(["ws_waiting", owing.id, "ws_untried"]);
    await w.r.deps.internal.update(owing.id, { recording: { triedAt: w.r.now.at } });
    expect(await listed()).toEqual(["ws_waiting", "ws_untried", owing.id]);
  });

  test("a retry marks its time", async () => {
    const w = await flaky(Infinity);
    w.r.say("fake_2", "human");
    await w.tick();
    w.r.now.at += 5_000;
    await w.tick();
    expect(w.review().recordTriedAt).toBe(w.r.now.at);
  });
});
