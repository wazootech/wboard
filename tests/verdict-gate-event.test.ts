import { describe, expect, test } from "bun:test";
import type { CardReview } from "@/backend/review-policy/card.ts";
import type { ReviewAction } from "@/backend/review-policy/record.ts";
import type { Projected } from "@/core/log/inputs.ts";
import { verifyRange } from "@/core/log/verify.ts";
import { cardRecord } from "@/core/verdict/card-record.ts";
import { genesisHash } from "@/core/log/hash.ts";
import { reviewEvents } from "@/worker/review-events.ts";
import { ACT_STALE_MS } from "@/worker/review-followup.ts";
import { RunEvents } from "@/worker/run-events.ts";
import { handleRuns, RUNS_PATH } from "@/worker/runs-route.ts";
import { DIFF } from "./fixtures/fake-github.ts";
import { PROFILE, session } from "./fixtures/run-world.ts";
import { TASK } from "./fixtures/review-world.ts";
import { AT_NEW_HEAD, NEW_HEAD, ready } from "./fixtures/verdict-gate-world.ts";

/** logged is a ready MERGE review whose run changes are logged, and whose appends `fail` can break. */
async function logged(start: () => ReturnType<typeof ready> = ready) {
  const r = await start();
  const events = new RunEvents(
    r.log,
    () => PROFILE,
    () => undefined,
  );
  const fail = { times: 0 };
  const append = r.log.append.bind(r.log);
  r.log.append = (draft) => {
    if (draft.kind === "gate_decided" && fail.times-- > 0) throw new Error("log down");
    return append(draft);
  };
  Object.assign(r.store, { log: events });
  const all = () => r.log.range(0, 500);
  const gates = () => all().filter((e) => e.kind === "gate_decided");
  return { ...r, fail, all, gates };
}

/** board is the task's card as the board's route gives it, joined with the stored record. */
async function board(r: Awaited<ReturnType<typeof logged>>): Promise<CardReview | undefined> {
  const recordFor = (task: string, pull: string) => {
    const found = r.verdicts.latest(task, pull);
    return found && cardRecord(found, false);
  };
  const request = new Request(`https://presence.internal${RUNS_PATH}?reviews`);
  const response = await handleRuns(request, r.store, undefined, undefined, undefined, recordFor);
  return ((await response.json()) as Projected<Record<string, CardReview>>).data[TASK];
}

describe("gate_decided names what it decided from (#326)", () => {
  test("the record, the definition check and the model family", async () => {
    const r = await logged();
    await r.tick();
    const [record] = r.records();
    const [event] = r.gates();
    expect(event?.subject.verdict_id).toBe(record!.id);
    expect(event?.detail).toEqual({ outcome: "merge", definition: "matched", same_family: record!.sameFamily });
    expect(event?.failure_reason).toBeNull();
    expect(verifyRange(r.all(), genesisHash("acme"))).toMatchObject({ ok: true });
  });

  test("a record is named when its notes or its writer send the pull request to a person", async () => {
    const noted = async () => {
      const r = await ready();
      r.say("fake_2", "merge", "", 50, null);
      return r;
    };
    const orphaned = async () => {
      const r = await ready();
      // The writer's run is gone only after its record was saved.
      const { get, appendVerdict } = r.deps.internal;
      let saved = false;
      r.deps.internal.appendVerdict = async (...args) => ((saved = true), appendVerdict!(...args));
      r.deps.internal.get = async (id) => (saved && id === r.writer.id ? undefined : get(id));
      return r;
    };
    for (const start of [noted, orphaned]) {
      const r = await logged(start);
      await r.tick();
      expect(r.gates()[0]?.detail).toMatchObject({ outcome: "human" });
      expect(r.gates()[0]?.subject.verdict_id).toBe(r.records()[0]!.id);
    }
  });

  test("a changed definition and an unsettled seal reach the log as their own failure reasons", async () => {
    const redefined = await logged();
    const { get, appendVerdict } = redefined.deps.internal;
    let saved = false;
    redefined.deps.internal.appendVerdict = async (...args) => ((saved = true), appendVerdict!(...args));
    redefined.deps.internal.get = async (id) => {
      const run = await get(id);
      return saved && run?.id === redefined.writer.id ? { ...run, definition: { hash: "h2", envelope: "e2" } } : run;
    };
    const unsealed = await logged();
    unsealed.seals[unsealed.writer.id] = [];
    for (const [r, code] of [
      [redefined, "definition_stale"],
      [unsealed, "evidence_unsettled"],
    ] as const) {
      await r.tick();
      expect([r.gates()[0]?.failure_reason, r.merged()]).toEqual([code, []]);
      expect(r.gates()[0]?.subject.verdict_id).toBe(r.records()[0]!.id);
    }
  });

  test("a refused merge is logged with the record it was decided from and the refusal (#438)", async () => {
    const r = await logged();
    const bits = { edit: true, shell: true, network: true, externalWrite: true, merge: false };
    r.grant({ bits: { value: bits, layer: "one-run" } });
    await r.tick();
    const [event] = r.gates();
    expect(event?.detail).toMatchObject({ outcome: "human", merge_refused: "no_merge" });
    expect([event?.failure_reason, r.merged()]).toEqual(["merge_gate_blocked", []]);
    expect(event?.subject.verdict_id).toBe(r.records()[0]!.id);
    expect(r.action()?.failureReason).toBeNull();
  });

  test("a carried verdict is the one named, and the card says it was carried", async () => {
    const r = await logged();
    r.gh.options.pull = AT_NEW_HEAD;
    await r.tick();
    const carried = r.records().at(-1)!;
    expect(carried.carry?.newHead).toBe(NEW_HEAD);
    expect(r.gates()[0]?.subject.verdict_id).toBe(carried.id);
    expect((await board(r))?.record?.carriedFrom).toBe(carried.carry!.oldHead.slice(0, 7));
  });

  test("a changed patch leaves the card saying the verdict is stale, and why", async () => {
    const r = await logged();
    Object.assign(r.gh.options, { pull: AT_NEW_HEAD, diff: DIFF.replace("x = 1", "x = 2") });
    await r.tick();
    expect((await board(r))?.record?.stale).toBe("the patch changed since the review");
  });

  test("an append that fails once still records the decision once, and merges once", async () => {
    const r = await logged();
    r.fail.times = 1;
    await r.tick();
    expect([r.merged().length, r.gates().length]).toEqual([1, 1]);
    expect(r.gates()[0]?.detail).toMatchObject({ outcome: "merge" });
    expect(r.action()).toMatchObject({ stage: "done", outcome: "merge" });
  });

  test("an append that keeps failing keeps the claim, so the sweep records it once and acts no more", async () => {
    const r = await logged();
    r.fail.times = 2;
    await r.tick();
    expect([r.action()?.stage, r.gates().length]).toEqual(["acting", 0]);
    await r.tick(ACT_STALE_MS + 1);
    await r.tick();
    expect([r.merged().length, r.gates().length]).toEqual([1, 1]);
    expect(r.gates()[0]?.subject.verdict_id).toBe(r.records()[0]!.id);
  });
});

const REVIEW = { pullRequest: "https://github.com/acme/app/pull/1", round: 1, writer: "ws_0" };

/** decided is the gate_decided draft of an action that finished as `over` says. */
function decided(over: Partial<ReviewAction>) {
  const action: ReviewAction = { stage: "done", claim: "c", outcome: "human", reason: "x", at: 1, ...over };
  const after = session({ review: { ...REVIEW, action } });
  return reviewEvents(session({}), after)[0]!.over;
}

describe("the event's failure reason and family (#326)", () => {
  test("the gate's code is logged, and a reason line's words are not read as one", () => {
    for (const code of ["evidence_unsettled", "definition_stale", "checks_unavailable"] as const)
      expect(decided({ failureReason: code }).failure_reason).toBe(code);
    for (const reason of ["evidence_unsettled: x always needs a person", "definition_stale: x"])
      expect(decided({ reason, failureReason: null }).failure_reason).toBe("merge_gate_blocked");
  });

  test("a claim from before the code keeps evidence_unsettled, for a person's outcome only", () => {
    expect(decided({ reason: "evidence_unsettled: pending" }).failure_reason).toBe("evidence_unsettled");
    const sent = decided({ reason: "evidence_unsettled: x", outcome: "iterate" });
    expect(sent.failure_reason).toBe("review_send_back");
  });

  test("an unknown family is logged, and a decision without a record names none", () => {
    expect(decided({ sameFamily: "unknown" }).detail).toEqual({ outcome: "human", same_family: "unknown" });
    expect(decided({ sameFamily: false }).detail).toMatchObject({ same_family: false });
    expect(decided({}).detail).toEqual({ outcome: "human" });
    expect(decided({}).subject).toEqual({ verdict_id: null });
  });
});

describe("a file name is not read as the gate's code or a stale verdict (#326)", () => {
  for (const name of ["evidence_unsettled: x", "verdict_stale: x"])
    test(name, async () => {
      const r = await logged(() => ready({ files: [{ filename: `${name}/factory.yaml`, sha: "1".repeat(40) }] }));
      await r.tick();
      expect(r.action()?.reason).toStartWith(name);
      expect(r.gates()[0]?.failure_reason).toBe("merge_gate_blocked");
      expect((await board(r))?.stale).toBeUndefined();
    });
});
