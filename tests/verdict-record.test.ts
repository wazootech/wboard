import { describe, expect, test } from "bun:test";
import type { ReviewRecord } from "@/backend/review-policy/record.ts";
import type { CheckpointSeal } from "@/core/seal/types.ts";
import type { VerdictRecord } from "@/core/verdict/record.ts";
import { syncOrg } from "@/worker/cloud-sync.ts";
import { CI_WAIT_MS } from "@/worker/review-act.ts";
import { recordVerdict, sealAt } from "@/worker/verdict-record.ts";
import { HEAD_SHA } from "./fixtures/fake-github.ts";
import { reviewed } from "./fixtures/review-acting.ts";
import { scope, seal } from "./fixtures/seal-fixtures.ts";

const SENTINEL = "SENTINEL-finding-text-xyz";

/** recording is a world whose Internal keeps verdicts in a list; `fail` makes every append throw. */
async function recording(over: { fail?: boolean } = {}) {
  const r = await reviewed({}, undefined, undefined, { profile: "prof_ada" });
  const stored: VerdictRecord[] = [];
  let appends = 0;
  Object.assign(r.deps.internal, {
    verdicts: async () => [...stored],
    appendVerdict: async (record: VerdictRecord) => {
      appends += 1;
      if (over.fail) throw new Error("append failed");
      stored.push(record);
      return record;
    },
  });
  return { r, stored, appends: () => appends };
}

const VERDICTS = ["merge", "iterate", "human"] as const;

describe("recording the verdict object (#323)", () => {
  for (const verdict of VERDICTS) {
    test(`a completed ${verdict} review records one verdict, however often it is acted on`, async () => {
      const { r, stored } = await recording();
      r.say("fake_2", verdict, verdict === "merge" ? "" : SENTINEL);
      await syncOrg(r.deps);
      await syncOrg(r.deps);
      await syncOrg(r.deps);
      expect(stored).toHaveLength(1);
      expect(stored[0]?.verifier.placement).toBe("cloud");
      expect(JSON.stringify(stored)).not.toContain(SENTINEL);
      const status = { merge: "pass", iterate: "fail", human: "inconclusive" } as const;
      expect(stored[0]?.status).toBe(status[verdict]);
    });
  }

  test("a failing append is logged, waits, and goes to a person past the window", async () => {
    const { r, stored, appends } = await recording({ fail: true });
    const log = console.error;
    const lines: unknown[][] = [];
    console.error = (...args: unknown[]) => void lines.push(args);
    try {
      r.say("fake_2", "merge");
      await syncOrg(r.deps);
      expect([appends(), r.action()]).toEqual([1, undefined]);
      r.now.at += CI_WAIT_MS + 1;
      await syncOrg(r.deps);
    } finally {
      console.error = log;
    }
    expect(stored).toEqual([]);
    expect(lines.some((l) => l[0] === "wboard verdict:")).toBe(true);
    expect(r.action()).toMatchObject({
      outcome: "human",
      reason: "there is no saved verdict record: none was saved for this review",
    });
    expect(r.merges()).toEqual([]);
  });

  test("an unreadable pull request records not_checked CI, never holds", async () => {
    const { r, stored } = await recording();
    r.gh.options.pull = { state: "closed" };
    r.say("fake_2", "merge");
    r.now.at += CI_WAIT_MS + 1;
    await syncOrg(r.deps);
    const ci = stored[0]?.checks.find((c) => c.name === "required_checks");
    expect(ci?.status).toBe("not_checked");
  });

  test("a run from before findings and outputHash records notes_unknown for a MERGE", async () => {
    const { r, stored } = await recording();
    r.say("fake_2", "merge", "", 50, null);
    await syncOrg(r.deps);
    const review: ReviewRecord | undefined = r.reviewers()[0]?.review;
    expect(review?.findings).toBeUndefined();
    expect(stored[0]?.checks.some((c) => c.name === "notes_unknown")).toBe(true);
  });

  test("the checkpoint is the seal at the reviewed head, else null", async () => {
    const at = (endRef: string, over: Partial<CheckpointSeal> = {}) =>
      seal({ runId: "w", scopes: [scope({ endRef })], ...over });
    expect(sealAt([], HEAD_SHA)).toBeNull();
    const old = at("a".repeat(40), { id: "seal_old" });
    expect(sealAt([old], HEAD_SHA)).toBeNull();
    const now = at(HEAD_SHA, { id: "seal_now" });
    expect(sealAt([old, now], HEAD_SHA)).toBe("seal_now");
    const newer = at(HEAD_SHA, { id: "seal_newer", supersedesSealId: "seal_now" });
    expect(sealAt([old, now, newer], HEAD_SHA)).toBe("seal_newer");
    // Order does not decide: the seal a later one replaced is never picked.
    expect(sealAt([newer, now], HEAD_SHA)).toBe("seal_newer");
  });

  test("a second round supersedes the first round's verdict", async () => {
    const { r, stored } = await recording();
    r.say("fake_2", "human", SENTINEL);
    await syncOrg(r.deps);
    expect(stored).toHaveLength(1);
    const first = stored[0]!;
    // A later reviewer run on the same pull request is a new verdict that supersedes the current one.
    const run = r.reviewers()[0]!;
    const next = { ...run, id: "ws_second", kind: "local" as const, review: { ...run.review!, round: 2 } };
    await recordVerdict(r.deps, next);
    expect(stored).toHaveLength(2);
    expect(stored[1]).toMatchObject({ supersedes: first.id, verifier: { placement: "local" } });
    await recordVerdict(r.deps, next);
    expect(stored).toHaveLength(2);
  });
});
