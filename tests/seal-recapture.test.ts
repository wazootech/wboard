import { expect, test } from "bun:test";
import { contentHashOf } from "@/core/seal/hash.ts";
import type { CheckpointSeal, SealScope } from "@/core/seal/types.ts";
import { EventLog } from "@/worker/event-log.ts";
import { saveRun } from "@/worker/run-tables.ts";
import {
  clearRecapture,
  evidenceOfRun,
  recaptureIds,
  type RecaptureKv,
  requestRecapture,
} from "@/worker/seal-recapture.ts";
import { SealEvents } from "@/worker/seal-events.ts";
import { SealStore } from "@/worker/seal-store.ts";
import { NOW } from "./fixtures/event-draft.ts";
import { memoryKv } from "./fixtures/memory-kv.ts";
import { memorySql } from "./fixtures/memory-sql.ts";
import { session } from "./fixtures/run-world.ts";
import { scope } from "./fixtures/seal-fixtures.ts";

const P = "prof_00000000-0000-0000-0000-000000000001";
const failed: Partial<SealScope> = {
  status: "error",
  failure: "github_unavailable",
  endRef: null,
  patchIdentity: null,
};

function world() {
  const sql = memorySql();
  const log = new EventLog(
    sql,
    () => "acme",
    () => NOW,
  );
  const store = new SealStore(sql, new SealEvents(log), () => NOW);
  const run = session({ state: "completed", endedBy: "adapter", endedAt: NOW + 500 });
  saveRun(sql, run, true);
  const memory = memoryKv();
  const kv: RecaptureKv = {
    ...memory,
    list: <T>({ prefix }: { prefix: string }) =>
      [...memory.map].filter(([key]) => key.startsWith(prefix)) as Iterable<[string, T]>,
  };
  const capture = (scopes: SealScope[], force = false): CheckpointSeal => {
    const base: CheckpointSeal = {
      id: `seal_${store.forRun(run.id).length + 1}`,
      org: "acme",
      delegationId: "dlg_seeded",
      runId: run.id,
      attemptId: null,
      parentSealId: null,
      supersedesSealId: null,
      definitionHash: null,
      providerEnd: "reported",
      scopes,
      noScopeReason: null,
      capturedAt: NOW + 1000,
      contentHash: "",
    };
    return store.capture({ ...base, contentHash: contentHashOf(base) }, force);
  };
  return { store, kv, run, capture, log };
}

test("a recapture of a settled run is refused", () => {
  const { store, kv, run, capture } = world();
  capture([scope()]);
  expect(() => requestRecapture(store, kv, run.id, P, NOW + 1000)).toThrow("only a run whose evidence failed");
  expect(recaptureIds(kv)).toEqual([]);
});

test("a failed run records the request and logs the person, with no body", () => {
  const { store, kv, run, capture, log } = world();
  const seal = capture([scope(failed)]);
  requestRecapture(store, kv, run.id, P, NOW + 1000);
  expect(recaptureIds(kv)).toEqual([run.id]);
  expect(kv.get(`recapture:${run.id}`)).toEqual({ by: P, at: NOW + 1000 });
  const event = log.range(0, 100).find((e) => e.kind === "decision_recorded");
  expect(event?.actor).toEqual({ kind: "human", profile_id: P, agent_profile_id: null });
  expect(event?.subject.checkpoint_id).toBe(seal.id);
  expect(event?.detail).toEqual({ decision: "recapture_requested" });
  expect(event?.sensitive).toBeNull();
});

test("a forced capture of the same failure writes a superseding seal and logs the settlement again", () => {
  const { capture, log } = world();
  const first = capture([scope(failed)]);
  const settled = () => log.range(0, 100).filter((e) => e.kind === "checkpoint_settlement_recorded").length;
  const before = settled();
  expect(capture([scope(failed)]).id).toBe(first.id);
  expect(settled()).toBe(before);
  const again = capture([scope(failed)], true);
  expect(again.supersedesSealId).toBe(first.id);
  expect(settled()).toBe(before + 1);
});

test("a new seal supersedes the failed one and the request is cleared", () => {
  const { store, kv, run, capture } = world();
  const first = capture([scope(failed)]);
  requestRecapture(store, kv, run.id, P, NOW + 1000);
  const second = capture([scope()]);
  clearRecapture(kv, run.id);
  expect(second.supersedesSealId).toBe(first.id);
  expect(store.supersededBy(first.id)?.id).toBe(second.id);
  expect(recaptureIds(kv)).toEqual([]);
});

test("a live delegated write run reads as evidence pending, a live reviewer shows none", () => {
  const { store, run } = world();
  const live = { ...run, state: "running" as const, endedAt: undefined };
  expect(evidenceOfRun(store, live, NOW)?.state).toBe("pending");
  expect(evidenceOfRun(store, { ...live, review: {} as never }, NOW)).toBeUndefined();
  expect(evidenceOfRun(store, { ...live, delegation: undefined }, NOW)).toBeUndefined();
});

test("a repeat request for a failed run logs nothing more", () => {
  const { store, kv, run, capture, log } = world();
  capture([scope(failed)]);
  requestRecapture(store, kv, run.id, P, NOW + 1000);
  requestRecapture(store, kv, run.id, P, NOW + 2000);
  expect(log.range(0, 100).filter((e) => e.kind === "decision_recorded")).toHaveLength(1);
});
