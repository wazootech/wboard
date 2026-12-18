import type { NativeStatus } from "@/backend/contract.ts";
import { DEFAULT_REVIEW_POLICY } from "@/backend/review-policy/policy.ts";
import type { DelegationId } from "@/core/delegation/types.ts";
import type { ReviewSettings } from "@/backend/review-policy/reviewer.ts";
import { newRecord } from "@/backend/records.ts";
import type { SessionRecord } from "@/core/session.ts";
import type { SessionSpend } from "@/core/spend.ts";
import type { SyncDeps } from "@/worker/cloud-sync.ts";
import type { Internal } from "@/worker/internal.ts";
import { reserveStart } from "@/worker/reserve.ts";
import { SessionStore } from "@/worker/sessions.ts";
import { FakeAdapter } from "./fake-adapter.ts";
import { fakeGitHub } from "./fake-github.ts";
import { memorySql, SEEDED } from "./memory-sql.ts";

/** TASK is the writer's task in the review world. */
export const TASK = "acme/app#7";
/** PR is the pull request the writer reports done. */
export const PR = "https://github.com/acme/app/pull/9";
/** world is a registry with one writer session on TASK, a fake backend, and review on with the default policy. */
export function world(writer: Partial<SessionRecord> = {}, settings: Partial<ReviewSettings> = {}) {
  const now = { at: 1_000_000 };
  const store = new SessionStore(memorySql(), () => now.at);
  const adapter = new FakeAdapter();
  const spend: SessionSpend[] = [];
  /** ceiling is the delegation's budget ceiling in cents, independent of the writer's own cap. */
  const ceiling = { cents: writer.budgetCents ?? 500 };
  const internal: Internal = {
    start: async ({ run }) => reserveStart(store, { ...run, delegation: SEEDED }),
    reserve: async (record) => reserveStart(store, { delegation: SEEDED, ...record }),
    delegationSpend: async (id) => store.spendFor(id as DelegationId, ceiling.cents),
    update: async (id, change) => store.update(id, change),
    live: async () => store.live(),
    get: async (id) => store.get(id),
    forTask: async (task) => store.forTask(task),
    unreviewed: async (adapter) => store.unreviewed(adapter),
    unacted: async (adapter) => store.unacted(adapter),
    lease: async () => true,
    recordSpend: async (line) => void spend.push(line),
  };
  const github = fakeGitHub();
  const review: ReviewSettings = {
    policy: DEFAULT_REVIEW_POLICY,
    payer: "org",
    fetch: github.fetcher,
    allowedModels: async () => [],
    ...settings,
  };
  const deps: SyncDeps = { adapter, internal, now: () => now.at, review };
  const pilot = { userId: 42, login: "ada" };
  const base = newRecord(
    { pilot, task: TASK, model: "claude-sonnet-5-5", payer: "org", delegation: SEEDED },
    adapter,
    now.at,
  );
  const record = { ...base, nativeId: "w_1", state: "running" as const, ...writer };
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
  return { store, adapter, spend, ceiling, deps, github, finish, reviewers, writer: record, now };
}
