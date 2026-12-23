import { describe, expect, test } from "bun:test";
import { syncOrg } from "@/worker/cloud-sync.ts";
import { CI_WAIT_MS } from "@/worker/review-act.ts";
import { decisionOf, recordOverride } from "@/worker/override-store.ts";
import { GREEN, HEAD_SHA } from "./fixtures/fake-github.ts";
import { reviewed } from "./fixtures/review-acting.ts";
import { CANCELLED, RED, waiting } from "./fixtures/review-waiting.ts";
import { TASK } from "./fixtures/review-world.ts";
import { AT_NEW_HEAD } from "./fixtures/verdict-gate-world.ts";

/** standing is the one verdict record nothing supersedes. */
const standing = (w: Awaited<ReturnType<typeof waiting>>) => {
  const all = w.saved();
  return all.find((v) => !all.some((other) => other.supersedes === v.id))!;
};

describe("a passed review whose checks are cancelled waits, and says so (#140)", () => {
  test("one decision names the verdict it waits to act on, however many sweeps overlap", async () => {
    const w = await waiting(3, true);
    const [verdict] = w.saved();
    expect(w.gates()).toHaveLength(1);
    expect(w.gates()[0]).toMatchObject({
      failure_reason: "checks_unavailable",
      subject: { verdict_id: verdict!.id },
      detail: {
        outcome: "waiting",
        checks: "unavailable",
        verdict_status: "pass",
        head_sha: HEAD_SHA,
        patch_identity: verdict!.patchIdentity,
      },
    });
    expect([w.action(), w.merges(), w.fixers()]).toEqual([undefined, [], []]);
    expect(w.store.reviews()[TASK]).toMatchObject({ status: "deciding", reason: expect.stringContaining("checks") });
  });

  test("a second sweep that read before the wait was stored adds no second decision", async () => {
    const w = await waiting();
    await w.deps.internal.update(w.run.id, { waiting: { ...w.run.review!.waiting!, at: w.now.at + 1 } });
    expect(w.gates()).toHaveLength(1);
  });

  test("a pull request that can't be read past the limit still names the verdict it waited on", async () => {
    const w = await waiting();
    w.deps.review!.reader = async () => {
      throw new Error("no token");
    };
    await w.settle(CANCELLED, CI_WAIT_MS);
    expect(w.gates()[1]).toMatchObject({
      detail: { outcome: "human", checks: "unavailable" },
      subject: { verdict_id: standing(w).id },
    });
  });

  test("green checks merge under a new decision that supersedes the waiting one; the old verdict stays", async () => {
    const w = await waiting();
    const [before] = w.saved();
    await w.settle(GREEN);
    const [first, last] = w.gates();
    expect(last).toMatchObject({ detail: { outcome: "merge", checks: "green" } });
    expect(last!.subject.supersedes_seq).toBe(first!.seq);
    const after = w.saved().find((v) => v.supersedes === before!.id)!;
    expect(last!.subject.verdict_id).toBe(after.id);
    expect(w.saved()).toContainEqual(before!);
    expect(w.merges()).toHaveLength(1);
  });

  test("red checks go to a person, naming the verdict", async () => {
    const w = await waiting();
    await w.settle(RED);
    expect(w.gates()[1]).toMatchObject({
      detail: { outcome: "human", checks: "red" },
      subject: { verdict_id: standing(w).id },
    });
    expect([w.merges(), w.fixers()]).toEqual([[], []]);
  });

  test("checks still unavailable past the limit go to a person, naming the verdict, and never merge", async () => {
    const w = await waiting();
    await w.settle(CANCELLED, CI_WAIT_MS);
    const last = w.gates()[1];
    expect(last).toMatchObject({
      detail: { outcome: "human", checks: "unavailable" },
      failure_reason: "checks_unavailable",
    });
    // The record made for the wait is made again without its mark, once.
    expect(w.saved()).toHaveLength(2);
    expect(last!.subject).toMatchObject({ verdict_id: standing(w).id, supersedes_seq: w.gates()[0]!.seq });
    expect(w.merges()).toEqual([]);
  });

  test("an override made while it waits stays the last word: nothing merges, and no decision follows it", async () => {
    const w = await waiting();
    const runs = { get: (id: string) => w.store.get(id), surelyOfItem: () => [], verdictHeads: () => [] };
    const decision = decisionOf(w.log, { ...runs, verdict: () => undefined }, w.run.id);
    const asked = {
      person: `prof_${crypto.randomUUID()}`,
      decisionSeq: decision.event.seq,
      headSha: HEAD_SHA,
      ownRun: true,
    };
    recordOverride(w.log, decision, {
      ...asked,
      patchIdentity: w.saved()[0]!.patchIdentity!,
      reasonCategory: "other",
      why: "by hand",
    });
    w.gh.options.pull = AT_NEW_HEAD;
    await w.settle(CANCELLED);
    expect(w.gates()).toHaveLength(1);
    w.gh.options.pull = undefined;
    await w.settle(GREEN);
    expect(w.action()).toMatchObject({ outcome: "human", overridden: true });
    expect(w.merges()).toEqual([]);
    expect(w.gates()).toHaveLength(1);
  });
});

test("a required check that never appears goes to a person naming the verdict, without a wait to record", async () => {
  const rule = { type: "required_status_checks", parameters: { required_status_checks: [{ context: "e2e" }] } };
  const r = await reviewed({ rules: [rule] });
  r.say("fake_2", "merge");
  await syncOrg(r.deps);
  r.now.at += CI_WAIT_MS + 1;
  await syncOrg(r.deps);
  expect(r.action()).toMatchObject({ outcome: "human", verdictId: r.verdicts.forWorkItem(TASK)[0]!.id });
});
