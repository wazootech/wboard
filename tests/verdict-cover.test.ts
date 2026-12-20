import { describe, expect, test } from "bun:test";
import type { ReviewFacts } from "@/backend/review-policy/facts.ts";
import type { CardReview } from "@/backend/review-policy/card.ts";
import type { Projected } from "@/core/log/inputs.ts";
import type { RunRecord } from "@/core/run.ts";
import type { CheckpointSeal } from "@/core/seal/types.ts";
import { cardRecord } from "@/core/verdict/card-record.ts";
import type { VerdictRecord } from "@/core/verdict/record.ts";
import { syncOrg } from "@/worker/cloud-sync.ts";
import { EventLog } from "@/worker/event-log.ts";
import { handleRuns, RUNS_PATH } from "@/worker/runs-route.ts";
import type { RunStore } from "@/worker/runs.ts";
import { VerdictEvents } from "@/worker/verdict-events.ts";
import { recordVerdict } from "@/worker/verdict-record.ts";
import { VerdictStore } from "@/worker/verdict-store.ts";
import { HEAD_SHA } from "./fixtures/fake-github.ts";
import { memorySql } from "./fixtures/memory-sql.ts";
import { reviewed } from "./fixtures/review-acting.ts";
import { TASK } from "./fixtures/review-world.ts";
import { scope, seal } from "./fixtures/seal-fixtures.ts";

const PATHS = ["a.ts", "b.ts", "c.ts"];
const facts = (paths = PATHS) => ({ ci: "green", paths }) as unknown as ReviewFacts;

/** world is a finished merge review whose records land in a list, with the first one recorded. */
async function world(real = false) {
  const r = await reviewed({}, undefined, undefined, { profile: "prof_ada" });
  const sql = memorySql();
  const log = new EventLog(
    sql,
    () => "acme",
    () => 1000,
  );
  const store = new VerdictStore(sql, new VerdictEvents(log));
  const stored: VerdictRecord[] = [];
  Object.assign(r.deps.internal, {
    verdicts: async (task: string) => (real ? store.forWorkItem(task) : [...stored]),
    appendVerdict: async (record: VerdictRecord, context: Parameters<VerdictStore["append"]>[1]) => {
      stored.push(record);
      return real ? store.append(record, context) : record;
    },
  });
  r.say("fake_2", "merge");
  await syncOrg(r.deps);
  return { r, stored, store };
}

/** later records the review again as a new reviewer run with `review` changed. */
async function later(w: Awaited<ReturnType<typeof world>>, id: string, review: Partial<RunRecord["review"]> = {}) {
  const run = w.r.reviewers()[0] as RunRecord;
  const next = { ...run, id, review: { ...run.review!, ...review } };
  await recordVerdict(w.r.deps, next, facts());
  return w.stored.at(-1);
}

describe("what a cut review covers (#323)", () => {
  test("a cut diff with no covered list records no covered paths", async () => {
    const w = await world();
    const v = await later(w, "ws_cut", { diffCut: true, issueCut: false, truncated: true, covered: undefined });
    expect(v?.coverage.covers).toEqual([]);
  });

  test("a cut diff with a covered list records those paths, and an uncut one all of them", async () => {
    const w = await world();
    const part = await later(w, "ws_part", { diffCut: true, issueCut: false, truncated: true, covered: ["a.ts"] });
    const all = await later(w, "ws_whole", { diffCut: false, issueCut: false, truncated: false, covered: undefined });
    expect(part?.coverage.covers).toEqual(["a.ts"]);
    expect(all?.coverage.covers).toEqual(PATHS);
  });

  test("an older record with only truncated treats a missing covered list as cut", async () => {
    const w = await world();
    const v = await later(w, "ws_old", {
      diffCut: undefined,
      issueCut: undefined,
      truncated: true,
      covered: undefined,
    });
    expect(v?.coverage.covers).toEqual([]);
  });

  test("a cut diff alone does not mark the issue as not checked", async () => {
    const w = await world();
    const diff = await later(w, "ws_diff", { diffCut: true, issueCut: false, truncated: true, covered: ["a.ts"] });
    const issue = await later(w, "ws_issue", { diffCut: false, issueCut: true, truncated: true });
    const unchecked = (v?: VerdictRecord) => v?.checks.some((c) => c.name === "scope_not_checked");
    expect([unchecked(diff), unchecked(issue)]).toEqual([false, true]);
  });
});

describe("the stored checkpoint (#323)", () => {
  const sealAtRef = (endRef: string): CheckpointSeal => seal({ id: "seal_x", runId: "w", scopes: [scope({ endRef })] });
  const checkpoint = async (seals?: CheckpointSeal[]) => {
    const w = await world();
    Object.assign(w.r.deps.internal, { sealsFor: seals && (async () => seals) });
    return (await later(w, "ws_cp", { head: HEAD_SHA }))?.checkpointId;
  };

  test("a seal at the head, a seal at an older head, and no seal store", async () => {
    expect(await checkpoint([sealAtRef(HEAD_SHA)])).toBe("seal_x");
    expect(await checkpoint([sealAtRef("a".repeat(40))])).toBeNull();
    expect(await checkpoint()).toBeNull();
  });
});

describe("rounds through the real store and the card", () => {
  /** board reads the review route with the record join over the real verdict store. */
  async function board(run: Awaited<ReturnType<typeof world>>["r"], store: VerdictStore, runs?: RunStore) {
    const recordFor = (task: string, pull: string, exists: boolean) => {
      const v = store.latest(task, pull);
      return v && cardRecord(v, store.provisional(v), exists);
    };
    const request = new Request(`https://presence.internal${RUNS_PATH}?reviews`);
    const response = await handleRuns(request, runs ?? run.store, undefined, undefined, undefined, recordFor);
    return ((await response.json()) as Projected<Record<string, CardReview>>).data[TASK];
  }

  test("the second round supersedes the first, and the card shows only its own run's record", async () => {
    const w = await world(true);
    const first = w.stored[0]!;
    const card = await board(w.r, w.store);
    expect(card?.record).toMatchObject({ reviewerRunId: first.verifier.runId, notes: "run" });
    expect(card?.record?.producer).toBe(first.verifier.agentProfile);
    // Round 2 is running: the card was built from another run, so round 1's record must not show on it.
    const { record: _, ...bare } = card!;
    const running = { ...bare, runId: "ws_round2", status: "reviewing" } as CardReview;
    const runs = { reviews: () => ({ [TASK]: running }), get: () => undefined } as unknown as RunStore;
    expect((await board(w.r, w.store, runs))?.record).toBeUndefined();
    await later(w, "ws_round2", { round: 2 });
    expect(w.store.latest(TASK, first.pullRequest)).toMatchObject({ supersedes: first.id });
    // Once recorded, round 2's card shows its record, and notes are unavailable when the run is gone.
    const done = { ...running, status: "merged" } as CardReview;
    const gone = { reviews: () => ({ [TASK]: done }), get: () => undefined } as unknown as RunStore;
    expect((await board(w.r, w.store, gone))?.record).toMatchObject({
      reviewerRunId: "ws_round2",
      notes: "unavailable",
    });
  });
});
