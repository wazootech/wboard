import { Glob } from "bun";
import { expect, test } from "bun:test";
import { authoredPathsHash, contentHashOf } from "@/core/seal/hash.ts";
import { CAPTURE_DEADLINE_MS } from "@/core/seal/rollup.ts";
import type { CheckpointSeal, SealScope } from "@/core/seal/types.ts";
import type { RunRecord } from "@/core/run.ts";
import { EventLog } from "@/worker/event-log.ts";
import { saveRun } from "@/worker/run-tables.ts";
import type { ReadEvent } from "@/core/log/types.ts";
import { rebuildSettlements } from "@/worker/seal-rebuild.ts";
import { createSealTables } from "@/worker/seal-rows.ts";
import { SealEvents } from "@/worker/seal-events.ts";
import { SealStore } from "@/worker/seal-store.ts";
import { NOW } from "./fixtures/event-draft.ts";
import { memorySql } from "./fixtures/memory-sql.ts";
import { session } from "./fixtures/run-world.ts";

const PATHS = ["src/secret-path.ts", "docs/other-path.md"];

const scope = (over: Partial<SealScope> = {}): SealScope => ({
  repository: "acme/app",
  branch: "wboard-7",
  baselineRef: null,
  diffBase: "base1",
  endRef: "head1",
  patchIdentity: "wbdiff-v1:sha256:aa",
  authoredPaths: PATHS,
  authoredPathsHash: authoredPathsHash(PATHS),
  attribution: "three_dot_compare",
  observed: "pushed_refs_only",
  status: "ready",
  failure: null,
  ...over,
});

let n = 0;
function seal(scopes: SealScope[], over: Partial<CheckpointSeal> = {}): CheckpointSeal {
  n += 1;
  const base: CheckpointSeal = {
    id: `seal_${n}`,
    org: "acme",
    delegationId: "dlg_seeded",
    runId: "ws_1",
    attemptId: "ws_1.1",
    parentSealId: null,
    supersedesSealId: null,
    definitionHash: null,
    providerEnd: "reported",
    scopes,
    noScopeReason: null,
    capturedAt: NOW + 1000 + n,
    contentHash: "",
    ...over,
  };
  return { ...base, contentHash: contentHashOf(base) };
}

function world(over: Partial<RunRecord> = {}) {
  const sql = memorySql();
  const log = new EventLog(
    sql,
    () => "acme",
    () => NOW,
  );
  const store = new SealStore(sql, new SealEvents(log), () => NOW);
  const run = session({ state: "completed", endedBy: "adapter", endedAt: NOW + 500, ...over });
  saveRun(sql, run, true);
  const kinds = () => log.range(0, 100).map((e) => e.kind);
  return { sql, log, store, run, kinds };
}

test("a stored seal logs created, sealed and settled, and no event holds a path", () => {
  const { store, log, kinds } = world();
  store.capture(seal([scope()]));
  expect(kinds()).toEqual(["checkpoint_created", "checkpoint_sealed", "checkpoint_settlement_recorded"]);
  const events = log.range(0, 100);
  expect(events[0]?.detail.path_count).toBe(2);
  expect(events[0]?.actor).toEqual({ kind: "system", profile_id: null, agent_profile_id: null });
  expect(events[2]?.terminal_code).toBe("completed");
  const text = JSON.stringify(events);
  for (const path of PATHS) expect(text).not.toContain(path);
});

test("a repeat with equal scopes writes nothing; a changed scope supersedes, readable both ways", () => {
  const { store, kinds } = world();
  const first = store.capture(
    seal([scope({ status: "missing", failure: "github_unavailable", endRef: null, patchIdentity: null })]),
  );
  expect(kinds()).toEqual(["checkpoint_created", "checkpoint_settlement_recorded"]);
  const again = store.capture(
    seal([scope({ status: "missing", failure: "github_unavailable", endRef: null, patchIdentity: null })]),
  );
  expect(again.id).toBe(first.id);
  expect(store.forRun("ws_1")).toHaveLength(1);
  const second = store.capture(seal([scope()]));
  expect(second.supersedesSealId).toBe(first.id);
  expect(store.supersededBy(first.id)?.id).toBe(second.id);
  expect(store.forRun("ws_1").map((s) => s.id)).toEqual([first.id, second.id]);
  expect(kinds().slice(2)).toEqual(["checkpoint_sealed", "checkpoint_settlement_recorded"]);
});

test("two scopes are refused, and the table refuses an update or a delete", () => {
  const { store, sql } = world();
  expect(() => store.capture(seal([scope(), scope({ repository: "acme/lib" })]))).toThrow("one scope");
  store.capture(seal([scope()]));
  expect(() => sql.exec("UPDATE seals SET run_id = 'x'")).toThrow("append-only");
  expect(() => sql.exec("DELETE FROM seals")).toThrow("append-only");
});

test("no source file updates or deletes seals", async () => {
  for await (const path of new Glob("src/**/*.ts").scan(".")) {
    const text = await Bun.file(path).text();
    expect(text).not.toMatch(/UPDATE seals|DELETE FROM seals|REPLACE INTO seals/i);
  }
});

test("settlement is not_applicable for a legacy run, a reviewer, and a run from before the table", () => {
  const legacy = world({ legacy: true });
  expect(legacy.store.settlement(legacy.run).state).toBe("not_applicable");
  const row = world();
  const reviewer = { ...row.run, review: { writer: "ws_0" } } as unknown as RunRecord;
  expect(row.store.settlement(reviewer).state).toBe("not_applicable");
  const old = { ...row.run, endedAt: NOW - 1 };
  expect(row.store.settlement(old).state).toBe("not_applicable");
  expect(row.store.settlement(row.run).state).toBe("pending");
});

test("rebuild from events and the table equals the live read", () => {
  const cases: [string, SealScope][] = [
    ["settled", scope()],
    ["failed", scope({ status: "error", failure: "diff_incomplete" })],
    [
      "provider_completed",
      scope({ status: "missing", failure: "github_unavailable", endRef: null, patchIdentity: null }),
    ],
  ];
  for (const [state, s] of cases) {
    const { store, log, run } = world();
    store.capture(seal([s]));
    const live = store.settlement(run, NOW + 1000);
    const rebuilt = store.rebuild(log.range(0, 100))[run.id];
    expect(rebuilt).toEqual(live as never);
    expect(rebuilt?.state).toContain(
      state === "failed" ? "settlement_failed" : state === "settled" ? "evidence_settled" : state,
    );
  }
});

test("rebuild recovers a partial run from a two-scope seal and a partial event", () => {
  const two = seal([scope(), scope({ repository: "acme/lib", status: "missing", failure: "github_unavailable" })]);
  const event = {
    seq: 1,
    kind: "checkpoint_settlement_recorded",
    subject: { run_id: "ws_1", checkpoint_id: two.id },
    detail: { state: "provider_completed", partial: true, ready_count: 1, scope_count: 2 },
  } as unknown as ReadEvent;
  const rebuilt = rebuildSettlements([event], [two])["ws_1"];
  expect(rebuilt?.partial).toBe(true);
  expect(rebuilt?.state).toBe("provider_completed");
});

test("a seal for another org is refused", () => {
  const { store } = world();
  expect(() => store.capture(seal([scope()], { org: "OTHER" }))).toThrow("org");
});

test("a run that ends after the registry opens settles on its first seal request", () => {
  const sql = memorySql();
  createSealTables(sql, NOW - 10_000);
  const log = new EventLog(
    sql,
    () => "acme",
    () => NOW,
  );
  const store = new SealStore(sql, new SealEvents(log), () => NOW + 50_000);
  const run = session({ state: "completed", endedBy: "adapter", endedAt: NOW - 2_000 });
  saveRun(sql, run, true);
  store.capture(seal([scope()], { capturedAt: NOW - 1_000 }));
  expect(store.settlement(run, NOW).state).toBe("evidence_settled");
});

test("unsettled lists ended write runs with no seal or a missing one", () => {
  const { store, sql, run } = world();
  expect(store.unsettled("fake", 0).map((r) => r.id)).toEqual([run.id]);
  expect(store.unsettled("other", 0)).toEqual([]);
  store.capture(seal([scope({ status: "missing", failure: "github_unavailable", endRef: null, patchIdentity: null })]));
  expect(store.unsettled("fake", 0)).toHaveLength(1);
  store.capture(seal([scope()]));
  expect(store.unsettled("fake", 0)).toEqual([]);
  expect(sql.exec("SELECT COUNT(*) AS c FROM seals").toArray()[0]?.c).toBe(2);
});

test("a late missing capture seals and fails; a failed append rolls the row back", () => {
  const { store, sql, log, run } = world({ endedAt: NOW - CAPTURE_DEADLINE_MS });
  expect(run.endedAt).toBeLessThan(NOW);
  // since() is NOW, so this run is pre-release for settlement, but capture still logs by its own clock.
  store.capture(seal([scope({ status: "missing", failure: "github_unavailable", endRef: null, patchIdentity: null })]));
  expect(log.range(0, 100).map((e) => e.kind)).toContain("checkpoint_sealed");
  const bad = world();
  const huge = seal([scope({ repository: "x".repeat(300) })]);
  expect(() => bad.store.capture(huge)).toThrow();
  expect(bad.store.forRun("ws_1")).toEqual([]);
  expect(sql.exec("SELECT COUNT(*) AS c FROM seals").toArray()[0]?.c).toBe(1);
});

test("a late failing recapture logs the move to settlement_failed, and rebuild equals live", () => {
  const { store, log, run } = world();
  store.capture(seal([scope({ status: "missing", failure: "github_unavailable", endRef: null, patchIdentity: null })]));
  const late = (run.endedAt ?? NOW) + CAPTURE_DEADLINE_MS + 1;
  store.capture(seal([scope({ status: "error", failure: "diff_incomplete" })], { capturedAt: late }));
  const settled = log.range(0, 100).filter((e) => e.kind === "checkpoint_settlement_recorded");
  expect(settled).toHaveLength(2);
  const live = store.settlement(run, late);
  expect(live.state).toBe("settlement_failed");
  expect(store.rebuild(log.range(0, 100))[run.id]).toEqual(live as never);
});

const MISSING = { status: "missing", failure: "github_unavailable", endRef: null, patchIdentity: null } as const;

test("a seal with a wrong content hash, or for an unknown run, is refused (#417)", () => {
  const { store, kinds } = world();
  expect(() => store.capture({ ...seal([scope()]), contentHash: "wrong" })).toThrow("content hash");
  expect(() => store.capture(seal([scope()], { runId: "ws_unknown" }))).toThrow("no run ws_unknown");
  expect(store.forRun("ws_1")).toEqual([]);
  expect(kinds()).toEqual([]);
});

test("a forced recapture that reads nothing never replaces a ready seal (#417)", () => {
  const { store } = world();
  const ready = store.capture(seal([scope()]));
  const result = store.capture(seal([scope(MISSING)]), true);
  expect(result.id).toBe(ready.id);
  expect(store.forRun("ws_1")).toHaveLength(1);
});

test("ready_count counts only the ready scopes (#417)", () => {
  const { store, log } = world();
  store.capture(seal([scope(MISSING)]));
  const settled = log.range(0, 100).find((e) => e.kind === "checkpoint_settlement_recorded");
  expect(settled).toBeDefined();
  expect(settled!.detail).toMatchObject({ ready_count: 0, scope_count: 1 });
});

test("ready_count is the number of ready scopes, not zero (#417)", () => {
  const { store, log } = world();
  store.capture(seal([scope()]));
  const settled = log.range(0, 100).find((e) => e.kind === "checkpoint_settlement_recorded");
  expect(settled!.detail).toMatchObject({ ready_count: 1, scope_count: 1 });
});

test("a forced recapture replaces a seal that is not ready (#417)", () => {
  const { store } = world();
  const failed = store.capture(seal([scope({ status: "error", failure: "diff_incomplete" })]));
  const result = store.capture(seal([scope(MISSING)]), true);
  expect(result.id).not.toBe(failed.id);
  expect(result.supersedesSealId).toBe(failed.id);
  expect(store.forRun("ws_1")).toHaveLength(2);
});

test("capture takes providerEnd and attemptId from the run, and refuses another delegation", () => {
  const ends: [Partial<RunRecord>, CheckpointSeal["providerEnd"]][] = [
    [{ endedBy: "stop" }, "stopped"],
    [{ endedBy: "lease-expiry" }, "lease_expired"],
    [{ endedBy: "adapter" }, "reported"],
  ];
  for (const [over, providerEnd] of ends) {
    const { store, run } = world(over);
    const stored = store.capture(seal([scope()], { providerEnd: "reported", attemptId: "forged" }));
    expect(stored.providerEnd).toBe(providerEnd);
    expect(stored.attemptId).toBe(run.attempts.at(-1)?.id ?? null);
    expect(stored.contentHash).toBe(contentHashOf(stored));
  }
  const other = world();
  expect(() => other.store.capture(seal([scope()], { delegationId: "dlg_other" }))).toThrow("delegation");
});
