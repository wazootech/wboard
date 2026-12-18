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
import { newRecord } from "@/backend/records.ts";
import { type HostStartDeps, hostStart } from "@/hosted/host-start.ts";
import { TermsChanged } from "@/hosted/start-reserve.ts";
import { type StartGrantDeps, startGrant } from "@/worker/start-grant.ts";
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
  const kvMap = new Map<string, unknown>();
  const kv = {
    get: <T>(name: string) => kvMap.get(name) as T | undefined,
    put: <T>(name: string, value: T) => void kvMap.set(name, value),
    delete: (name: string) => kvMap.delete(name),
  };
  const grants: StartGrantDeps = { delegations, sessions: store, key, org: "acme", kv, now: () => now.at };
  const parts: Pick<Internal, "start" | "reserve" | "update" | "recordSpend"> = {
    start: async (request) => startGrant(grants, request),
    reserve: async (record) => reserveStart(store, record),
    update: async (id, change) => store.update(id, change),
    recordSpend: async () => {},
  };
  const internal = parts as Internal;
  const presence = { put: async (input: PresenceInput) => input, release: async () => {} } as unknown as PresenceClient;
  const session: Session = { login: "ada", userId: 42, csrf: "c", accessToken: "gh", expiresAt: now.at + 1 };
  const models = async () => ({ models: [{ id: "claude-sonnet-5-5", name: "Sonnet" }] });
  const deps: CloudDeps = { session, adapter: new FakeAdapter(), internal, presence, models, now: () => now.at };
  return { deps, store, delegations, log, grants, now };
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
  const { deps, store, delegations, grants } = startWorld();
  const unsigned = { ...grants, key: null };
  deps.internal.start = async (request) => startGrant(unsigned, request);
  await expect(cloudStart(deps, TASK, "claude-sonnet-5-5")).rejects.toThrow("SESSION_SECRET");
  expect(store.forTask(TASK)).toEqual([]);
  expect(delegations.forTask(TASK)).toEqual([]);
});

test("the run's profile is the pilot's, and the grant is by that profile", async () => {
  const { deps, store, delegations } = startWorld();
  await cloudStart(deps, TASK, "claude-sonnet-5-5");
  const [run] = store.forTask(TASK);
  expect(run?.profile).toMatch(/^prof_/);
  expect(delegations.get(run!.delegation!)).toMatchObject({ grantedBy: run!.profile, delegator: run!.profile });
});

test("a Start that hits a reservation conflict leaves no orphan delegation", async () => {
  const { deps, store, delegations, now } = startWorld();
  await cloudStart(deps, TASK, "claude-sonnet-5-5");
  now.at += 120_000; // a new intent window, so this is a second Start, not a repeat
  await expect(cloudStart(deps, TASK, "claude-sonnet-5-5")).rejects.toThrow("already has a cloud session");
  expect(store.forTask(TASK)).toHaveLength(1);
  expect(delegations.forTask(TASK)).toHaveLength(1);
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

const MODEL = "claude-sonnet-5-5";
const ADA_PILOT = { userId: 42, login: "ada" };

/** shown asks the real grant for the terms a Start would show, as the page does before the click. */
async function shown(deps: CloudDeps) {
  const run = newRecord({ pilot: ADA_PILOT, task: TASK, model: MODEL, payer: "org" }, deps.adapter, deps.now());
  const result = await deps.internal.start({ run, models: [MODEL], preview: true });
  if (result.kind !== "terms") throw new Error("expected terms");
  return result;
}

test("a cloud Start on the shown termsHash grants those terms", async () => {
  const { deps, store, delegations } = startWorld();
  const terms = await shown(deps);
  expect(terms.labels.bits).toBe("supervised");
  await cloudStart(deps, TASK, MODEL, "org", undefined, { termsHash: terms.termsHash });
  const [run] = store.forTask(TASK);
  expect(delegations.get(run!.delegation!)?.termsHash).toBe(terms.termsHash);
});

test("a stale termsHash starts nothing and returns the new terms", async () => {
  const { deps, store, delegations } = startWorld();
  const error = await cloudStart(deps, TASK, MODEL, "org", undefined, { termsHash: "stale" }).catch((e) => e);
  expect(error).toBeInstanceOf(TermsChanged);
  expect(error.view.termsHash).toBe((await shown(deps)).termsHash);
  expect(store.forTask(TASK)).toEqual([]);
  expect(delegations.forTask(TASK)).toEqual([]);
});

test("a model the org does not allow is refused before any grant", async () => {
  const { grants } = startWorld();
  const run = newRecord({ pilot: ADA_PILOT, task: TASK, model: "other", payer: "org" }, new FakeAdapter(), 1);
  expect(() => startGrant(grants, { run, models: [MODEL] })).toThrow("other is not allowed");
  expect(grants.delegations.forTask(TASK)).toEqual([]);
});

test("a host Start grants its own delegation through the real grant", async () => {
  const { deps, store, delegations } = startWorld();
  const hosts: HostStartDeps = { ...deps, adapter: new FakeAdapter() };
  await hostStart(hosts, { login: "ada", machine: "box", harness: "claude-code" }, TASK);
  const [run] = store.forTask(TASK);
  expect(delegations.get(run!.delegation!)).toMatchObject({ status: "granted", kind: "self" });
  expect(run?.profile).toMatch(/^prof_/);
});
