import { expect, test } from "bun:test";
import { startFixer } from "@/backend/review-policy/fixer.ts";
import { startReview } from "@/backend/review-policy/reviewer.ts";
import { signingKey } from "@/core/delegation/sign.ts";
import type { PresenceInput } from "@/presence/types.ts";
import { type CloudDeps, cloudStart } from "@/hosted/cloud-start.ts";
import type { Session } from "@/hosted/session.ts";
import type { PresenceClient } from "@/presence/client.ts";
import { DelegationEvents } from "@/worker/delegation-events.ts";
import { guardFor } from "@/worker/delegation-guard.ts";
import { DelegationStore } from "@/worker/delegations.ts";
import { EventLog } from "@/worker/event-log.ts";
import type { Internal } from "@/worker/internal.ts";
import { reserveStart } from "@/worker/reserve.ts";
import { RunEvents } from "@/worker/run-events.ts";
import { selfGrant } from "@/worker/self-grant.ts";
import { SessionStore } from "@/worker/sessions.ts";
import { ADA } from "./fixtures/delegation-fixture.ts";
import { FakeAdapter } from "./fixtures/fake-adapter.ts";
import { memorySql } from "./fixtures/memory-sql.ts";
import { PR, world as reviewWorld } from "./fixtures/review-world.ts";

const TASK = "acme/app#7";

/** startWorld is a cloud Start over real stores: nothing injects a delegation, so Start must grant its own. */
function startWorld() {
  const now = { at: 1_000_000 };
  const sql = memorySql();
  const log = new EventLog(
    sql,
    () => "acme",
    () => now.at,
  );
  const key = signingKey("start-secret");
  const delegations = new DelegationStore(sql, new DelegationEvents(log), key, () => now.at);
  const runs = new RunEvents(
    log,
    () => ADA,
    () => undefined,
  );
  const store = new SessionStore(
    sql,
    () => now.at,
    runs,
    guardFor(() => delegations),
  );
  const parts: Pick<Internal, "grantSelf" | "reserve" | "update" | "recordSpend"> = {
    grantSelf: async (request) => selfGrant(delegations, key, "acme", ADA, request, now.at),
    reserve: async (record) => reserveStart(store, record),
    update: async (id, change) => store.update(id, change),
    recordSpend: async () => {},
  };
  const internal = parts as Internal;
  const presence = { put: async (input: PresenceInput) => input, release: async () => {} } as unknown as PresenceClient;
  const session: Session = { login: "ada", userId: 42, csrf: "c", accessToken: "gh", expiresAt: now.at + 1 };
  const models = async () => ({ models: [{ id: "claude-sonnet-5-5", name: "Sonnet" }] });
  const deps: CloudDeps = { session, adapter: new FakeAdapter(), internal, presence, models, now: () => now.at };
  return { deps, store, delegations, log };
}

test("a cloud Start with no delegation given grants its own, and the run and its events carry it", async () => {
  const { deps, store, delegations, log } = startWorld();
  await cloudStart(deps, TASK, "claude-sonnet-5-5");
  const [run] = store.forTask(TASK);
  expect(run?.delegation).toMatch(/^dlg_/);
  expect(delegations.get(run!.delegation!)).toMatchObject({ status: "granted", kind: "self" });
  const claimed = log.range(0, 100).find((event) => event.kind === "run_claimed");
  expect(claimed?.subject.delegation_id).toBe(run!.delegation!);
});

test("a repeated cloud Start grants once and starts nothing new", async () => {
  const { deps, store, delegations } = startWorld();
  await cloudStart(deps, TASK, "claude-sonnet-5-5");
  await cloudStart(deps, TASK, "claude-sonnet-5-5");
  expect(store.forTask(TASK)).toHaveLength(1);
  expect(delegations.forTask(TASK)).toHaveLength(1);
});

test("a Start without SESSION_SECRET fails closed and registers nothing", async () => {
  const { deps, store, delegations } = startWorld();
  deps.internal.grantSelf = async (request) => selfGrant(delegations, null, "acme", ADA, request);
  await expect(cloudStart(deps, TASK, "claude-sonnet-5-5")).rejects.toThrow("SESSION_SECRET");
  expect(store.forTask(TASK)).toEqual([]);
});

test("a writer from before delegations spawns no reviewer and no fixer", async () => {
  const w = reviewWorld();
  const legacy = { ...w.writer, delegation: undefined, legacy: true };
  expect(await startReview(w.deps, legacy, PR)).toBeUndefined();
  expect(w.reviewers()).toEqual([]);
  w.deps.internal.get = async () => legacy;
  const reviewer = {
    ...w.writer,
    id: "ws_rv",
    nativeId: "r_1",
    review: { pullRequest: PR, round: 1, writer: w.writer.id },
    usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, activeSeconds: 0, cents: 10 },
  };
  const access = { token: "t", expiresAt: undefined };
  expect(await startFixer(w.deps, reviewer, "findings", access)).toBe("the writer predates delegations");
});
