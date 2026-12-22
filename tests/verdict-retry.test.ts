import { describe, expect, spyOn, test } from "bun:test";
import type { VerdictRecord } from "@/core/verdict/record.ts";
import { syncOrg } from "@/worker/cloud-sync.ts";
import { reviewed } from "./fixtures/review-acting.ts";

/** flaky is a world whose verdict store fails its first `failures` appends. */
async function flaky(failures: number, writer = { profile: "prof_ada" }) {
  const r = await reviewed({}, undefined, undefined, writer);
  const stored: VerdictRecord[] = [];
  let appends = 0;
  Object.assign(r.deps.internal, {
    verdicts: async () => [...stored],
    appendVerdict: async (record: VerdictRecord) => {
      if (++appends <= failures) throw new Error("append failed");
      stored.push(record);
      return record;
    },
  });
  const state = () => r.reviewers()[0]?.review?.verdictRecord;
  const tick = async () => {
    const quiet = spyOn(console, "error").mockImplementation(() => {});
    await syncOrg(r.deps).finally(() => quiet.mockRestore());
  };
  return { r, stored, state, tick, appends: () => appends };
}

describe("saving a verdict record until it lands (#326)", () => {
  test("a save that fails once is retried by the next sweep, after the review was acted on", async () => {
    const w = await flaky(1);
    w.r.say("fake_2", "merge");
    await w.tick();
    expect(w.r.action()).toMatchObject({ stage: "done", outcome: "merge" });
    // At most one try a tick.
    expect([w.appends(), w.stored.length, w.state()]).toEqual([1, 0, "due"]);
    await w.tick();
    expect([w.appends(), w.stored.length, w.state()]).toEqual([2, 1, "saved"]);
    await w.tick();
    expect(w.appends()).toBe(2);
    expect(w.r.merges()).toHaveLength(1);
  });

  test("the verdict is stamped due when it is read, so a review without the stamp is an earlier one", async () => {
    const w = await flaky(Infinity);
    w.r.say("fake_2", "human");
    await w.tick();
    expect(w.state()).toBe("due");
  });

  test("a saved record is not tried again", async () => {
    const w = await flaky(0);
    w.r.say("fake_2", "merge");
    await w.tick();
    await w.tick();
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

  test("reviews still to act on come before reviews that only owe a record", async () => {
    const w = await flaky(Infinity);
    w.r.say("fake_2", "human");
    await w.tick();
    const owing = w.r.reviewers()[0]!;
    const review = { ...owing.review!, action: undefined };
    const waiting = { ...owing, id: "ws_waiting", intentKey: "waiting", review };
    w.r.store.add(waiting);
    w.r.store.update(waiting.id, { move: { state: "completed", endedBy: "adapter", reason: "r" } });
    const listed = await w.r.deps.internal.unacted(w.r.deps.adapter.id);
    expect(listed.map((run) => run.id)).toEqual(["ws_waiting", owing.id]);
  });
});
