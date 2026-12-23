import type { NativeStatus } from "@/backend/contract.ts";
import type { DelegationId, DelegationTerms } from "@/core/delegation/types.ts";
import type { ReviewSettings } from "@/backend/review-policy/reviewer.ts";
import { type TestSettings, testSettings } from "./review-settings.ts";
import { newRecord } from "@/backend/records.ts";
import type { RunRecord } from "@/core/run.ts";
import type { SessionSpend } from "@/core/spend.ts";
import type { SyncDeps } from "@/worker/cloud-sync.ts";
import type { Internal } from "@/worker/internal.ts";
import { reserveStart } from "@/worker/reserve.ts";
import { RunStore } from "@/worker/runs.ts";
import { FakeAdapter } from "./fake-adapter.ts";
import { fakeGitHub, HEAD_SHA } from "./fake-github.ts";
import type { CheckpointSeal } from "@/core/seal/types.ts";
import { scope, seal } from "./seal-fixtures.ts";
import { signingKey } from "@/core/delegation/sign.ts";
import { DelegationEvents } from "@/worker/delegation-events.ts";
import { DelegationStore } from "@/worker/delegations.ts";
import { EventLog } from "@/worker/event-log.ts";
import { mergeCheckFor } from "@/worker/merge-grant.ts";
import { openVerdicts } from "@/worker/verdict-route.ts";
import { ADA, MERGE_TERMS, signedDelegation } from "./delegation-fixture.ts";
import { memorySql, SEEDED } from "./memory-sql.ts";

/** GRANTED is the id of the real delegation a world holds when it is given a write-run maximum. */
export const GRANTED = "dlg_granted" as DelegationId;

/** TASK is the writer's task in the review world. */
export const TASK = "acme/app#7";
/** PR is the pull request the writer reports done. */
export const PR = "https://github.com/acme/app/pull/9";
/** world is a registry with one writer session on TASK, a fake backend, and review on with the default policy. */
export function world(writer: Partial<RunRecord> = {}, settings: TestSettings = {}, limits?: { maxWriteRuns: number }) {
  const now = { at: 1_000_000 };
  const sql = memorySql();
  const merging = mergeCheckFor(() => delegations);
  // ada has a profile here, so a new run is stamped with its identity.
  const kv = new Map<string, unknown>([["github-profile:42", "prof_ada"]]);
  const accounts = { get: <T>(k: string) => kv.get(k) as T, put() {}, delete: () => false };
  const store = new RunStore(sql, () => now.at, undefined, undefined, merging, accounts);
  // With limits, runs sit under a real granted delegation, so reserving checks the write-run maximum (#299).
  const log = new EventLog(
    sql,
    () => "acme",
    () => now.at,
  );
  const delegations = new DelegationStore(sql, new DelegationEvents(log), signingKey("s"), () => now.at);
  const under = limits ? GRANTED : SEEDED;
  /** grant replaces the world's delegation with a real signed one, which by default allows merging. */
  const grant = (over: Partial<DelegationTerms> = {}) => {
    sql.exec("DELETE FROM delegations WHERE id = ?", under);
    const terms = { ...MERGE_TERMS, ...over };
    delegations.grant(signedDelegation("s", "acme", under, TASK, now.at, terms), ADA);
  };
  // A write-run maximum is a term of the grant itself: a narrowed delegation never merges.
  grant(limits && { maxWriteRuns: { value: limits.maxWriteRuns, layer: "one-run" } });
  /** pin is the definition a reservation copies from the delegation onto its run. */
  const pin = { definition: { hash: "def-1", envelope: "env-1" } };
  const checked = limits && delegations;
  const adapter = new FakeAdapter();
  const spend: SessionSpend[] = [];
  /** ceiling is the delegation's budget ceiling in cents, independent of the writer's own cap. */
  const ceiling = { cents: writer.budgetCents ?? 500 };
  /** seals overrides a run's seals by run id; any other run has one settled seal at the fake pull request's head. */
  const seals: Record<string, CheckpointSeal[]> = {};
  const verdicts = openVerdicts(sql, log);
  const internal: Internal = {
    org: "acme",
    verdicts: async (task) => verdicts.forWorkItem(task),
    appendVerdict: async (record, context) => verdicts.append(record, context),
    start: async ({ run }) => reserveStart(store, { ...run, delegation: under }, checked),
    // No delegation is filled in: a reviewer or fixer has one only when the code gives it the writer's (#140).
    reserve: async (record) => reserveStart(store, { ...pin, ...record }, checked),
    delegationSpend: async (id) => store.spendFor(id as DelegationId, ceiling.cents),
    update: async (id, change) => store.update(id, change),
    live: async () => store.live(),
    get: async (id) => store.get(id),
    forTask: async (task, writer) => store.forTask(task, writer),
    unreviewed: async (adapter) => store.unreviewed(adapter),
    unacted: async (adapter) => store.unacted(adapter),
    lease: async () => true,
    recordSpend: async (line) => void spend.push(line),
    sealsSince: async () => 0,
    sealsFor: async (runId) => seals[runId] ?? [seal({ runId, scopes: [scope({ endRef: HEAD_SHA })] })],
  };
  const github = fakeGitHub();
  const review: ReviewSettings = testSettings(github.fetcher, settings);
  const deps: SyncDeps = { adapter, internal, now: () => now.at, review };
  const pilot = { userId: 42, login: "ada" };
  const base = newRecord(
    { pilot, task: TASK, model: "claude-sonnet-5-5", payer: "org", delegation: under },
    adapter,
    now.at,
  );
  // Every run a Start makes names its pilot's profile; a verdict record needs it.
  const record = { ...base, ...pin, profile: "prof_ada", nativeId: "w_1", state: "running" as const, ...writer };
  store.add(record);
  adapter.sessions.set("w_1", {
    spec: { task: TASK, goal: "write", model: record.model, budgetCents: 500, idempotencyKey: record.intentKey },
    status: { state: "running" },
    inbox: [],
    usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, activeSeconds: 0, cents: 120 },
  });
  const finish = (status: NativeStatus = { state: "idle", reason: "end_turn", report: { kind: "done", detail: PR } }) =>
    void (adapter.sessions.get("w_1")!.status = status);
  const reviewers = () => store.forTask(TASK).filter((session) => session.review);
  return {
    sql,
    log,
    verdicts,
    store,
    adapter,
    spend,
    ceiling,
    seals,
    deps,
    github,
    finish,
    reviewers,
    writer: record,
    now,
    delegations,
    delegation: under,
    grant,
  };
}
