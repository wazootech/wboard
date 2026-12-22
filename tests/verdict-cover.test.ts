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
  r.say("fake_2", "merge", "", 50, null);
  await syncOrg(r.deps);
  // Every record's reviewer run is in the registry, as in production: a later record reads its round there.
  const runs = new Map<string, RunRecord>();
  const get = r.deps.internal.get;
  r.deps.internal.get = async (id) => runs.get(id) ?? get(id);
  return { r, stored, store, runs };
}

/** later records the review again as a new reviewer run with `review` changed. */
async function later(w: Awaited<ReturnType<typeof world>>, id: string, review: Partial<RunRecord["review"]> = {}) {
  const run = w.r.reviewers()[0] as RunRecord;
  const next = { ...run, id, review: { ...run.review!, ...review } };
  w.runs.set(id, next);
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

describe("what the record keeps of the review (#323)", () => {
  const ITEM = { severity: "minor" as const, path: "src/a.ts", line: 3 };

  test("finding counts, the output hash and the patch identity are the reviewer's own", async () => {
    const w = await world();
    const outputHash = "c".repeat(64);
    const patchIdentity = `wbdiff-v1:sha256:${"d".repeat(64)}`;
    const findings = { blocking: 0, minor: 1, nit: 2, items: [ITEM] };
    const v = await later(w, "ws_found", { findings, outputHash, patchIdentity });
    expect(v?.findingTotals).toEqual({ blocking: 0, minor: 1, nit: 2 });
    expect(v?.findings).toEqual([ITEM]);
    expect(v?.verifier.outputHash).toBe(outputHash);
    expect(v?.patchIdentity).toBe(patchIdentity);
    expect(v?.checks.map((c) => c.name)).toEqual(["required_checks"]);
    const none = await later(w, "ws_none", { patchIdentity: undefined });
    expect(none?.patchIdentity).toBeNull();
  });

  test("a clean merge with no findings is a pass, not notes unknown", async () => {
    const w = await world();
    const findings = { blocking: 0, minor: 0, nit: 0, items: [] };
    expect((await later(w, "ws_clean", { findings }))?.status).toBe("pass");
  });

  test("green checks hold, the writer's delegation is kept, and the card labels follow the record", async () => {
    const w = await world();
    const get = w.r.deps.internal.get;
    Object.assign(w.r.deps.internal, {
      get: async (id: string) => ({ ...(await get(id))!, delegation: "dlg_one" }),
    });
    const clean = (await later(w, "ws_pass", { findings: { blocking: 0, minor: 0, nit: 0, items: [] } }))!;
    expect(clean.checks).toEqual([{ name: "required_checks", status: "holds" }]);
    expect(clean.delegationId).toBe("dlg_one");
    const card = cardRecord(clean, true);
    expect([card.notesUnknown, card.notes]).toEqual([false, undefined]);
    const unknown = cardRecord((await later(w, "ws_unknown", { findings: undefined }))!, true);
    expect([unknown.notesUnknown, unknown.notes]).toEqual([true, "run"]);
  });

  test("a review missing an input it needs records nothing", async () => {
    for (const missing of ["head", "baseSha", "syncHash", "syncBase"] as const) {
      const w = await world();
      const before = w.stored.length;
      await expect(later(w, "ws_gap", { [missing]: undefined })).rejects.toThrow("no inputs for ws_gap");
      expect(w.stored).toHaveLength(before);
    }
  });

  test("a writer with no profile records nothing", async () => {
    const w = await world();
    const get = w.r.deps.internal.get;
    Object.assign(w.r.deps.internal, {
      get: async (id: string) => ({ ...(await get(id))!, profile: undefined }),
    });
    await expect(later(w, "ws_anon")).rejects.toThrow("no inputs for ws_anon");
    expect(w.stored).toHaveLength(1);
  });

  test("a verdict on one pull request never supersedes another's on the same issue", async () => {
    const w = await world();
    const first = w.stored[0]!;
    const other = await later(w, "ws_other", { pullRequest: "https://github.com/acme/app/pull/99" });
    expect(other?.pullRequest).toBe("acme/app#99");
    expect(other?.supersedes).toBeUndefined();
    const again = await later(w, "ws_again", { round: 2 });
    expect(again?.supersedes).toBe(first.id);
    // A third round follows the second, not the first that was already superseded.
    expect((await later(w, "ws_third", { round: 3 }))?.supersedes).toBe(again!.id);
  });

  test("a late record from an older round never supersedes a newer round's (#326)", async () => {
    const w = await world();
    const second = await later(w, "ws_two", { round: 2 });
    await expect(later(w, "ws_late", { round: 1 })).rejects.toThrow("ws_late is an older round");
    expect(w.stored.at(-1)).toBe(second!);
    // A current record whose run cannot be read has no known round, so nothing supersedes it.
    w.runs.delete("ws_two");
    await expect(later(w, "ws_three", { round: 3 })).rejects.toThrow("older round");
  });

  test("the record names the org the store belongs to, which refuses any other", async () => {
    const w = await world(true);
    Object.assign(w.r.deps.internal, { org: "acme" });
    expect((await later(w, "ws_org", { round: 2 }))?.org).toBe("acme");
    Object.assign(w.r.deps.internal, { org: "other" });
    await expect(later(w, "ws_elsewhere", { round: 3 })).rejects.toThrow("its org is not the log's");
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
    const review = { pullRequest: card!.pullRequest, round: 2 };
    const running = { id: "ws_round2", task: TASK, state: "running", startedAt: 1, pilot: "ada", review };
    const runs = { reviewRuns: () => [running], get: () => undefined } as unknown as RunStore;
    expect((await board(w.r, w.store, runs))?.record).toBeUndefined();
    await later(w, "ws_round2", { round: 2 });
    expect(w.store.latest(TASK, first.pullRequest)).toMatchObject({ supersedes: first.id });
    // Once recorded, round 2's card shows its record, and notes are unavailable when the run is gone.
    const done = { ...running, state: "completed" };
    const gone = { reviewRuns: () => [done], get: () => undefined } as unknown as RunStore;
    expect((await board(w.r, w.store, gone))?.record).toMatchObject({
      reviewerRunId: "ws_round2",
      notes: "unavailable",
    });
  });
});
