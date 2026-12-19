import { expect, test } from "bun:test";
import { newRecord } from "@/backend/records.ts";
import { cloudStart } from "@/hosted/cloud-start.ts";
import { cloudTerms } from "@/hosted/cloud-terms.ts";
import { type HostStartDeps, hostStart } from "@/hosted/host-start.ts";
import { startGrant } from "@/worker/start-grant.ts";
import { signedDelegation } from "./fixtures/delegation-fixture.ts";
import { FakeAdapter } from "./fixtures/fake-adapter.ts";
import { startWorld } from "./fixtures/start-world.ts";

const TASK = "acme/app#7";
const MODEL = "claude-sonnet-5-5";
const HOUR = 3_600_000;
const BOB = { userId: 43, login: "bob" };
const ADA = { userId: 42, login: "ada" };

function wanted(world: ReturnType<typeof startWorld>, over: { model?: string; payer?: "org" | "personal" } = {}) {
  const { model = MODEL, payer = "org" } = over;
  const run = newRecord({ pilot: ADA, task: TASK, model, payer }, world.deps.adapter, world.now.at);
  return { run, models: [MODEL, "other"] };
}

/** finish ends the run, so the next Start is not blocked by a live holder. */
function finish(world: ReturnType<typeof startWorld>, cents = 0) {
  const usage = {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    activeSeconds: 0,
    cents,
  };
  for (const run of world.store.live()) world.store.update(run.id, { usage, move: { state: "completed" } });
}

test("a second Start reuses the open delegation, also after an hour boundary", async () => {
  const w = startWorld();
  await cloudStart(w.deps, TASK, MODEL);
  const [first] = w.store.forTask(TASK);
  finish(w);
  w.now.at += HOUR + 120_000;
  await cloudStart(w.deps, TASK, MODEL);
  const runs = w.store.forTask(TASK);
  expect(runs).toHaveLength(2);
  expect(runs[1]?.delegation).toBe(first!.delegation!);
  expect(w.delegations.forTask(TASK)).toHaveLength(1);
});

test("a model outside allow or a bigger cap is refused, and grants and adds nothing", async () => {
  const w = startWorld();
  await cloudStart(w.deps, TASK, MODEL);
  finish(w);
  w.now.at += 120_000;
  const wide = wanted(w, { model: "other" });
  expect(startGrant(w.grants, wide)).toMatchObject({ kind: "changed", changed: ["model"] });
  const big = wanted(w);
  big.run.budgetCents = 10_000_000;
  expect(startGrant(w.grants, big)).toMatchObject({ kind: "changed", changed: ["budgetCents"] });
  expect(startGrant(w.grants, wanted(w, { payer: "personal" }))).toMatchObject({ kind: "changed", changed: ["payer"] });
  expect(w.store.forTask(TASK)).toHaveLength(1);
  expect(w.delegations.forTask(TASK)).toHaveLength(1);
});

test("starting with new terms supersedes the open delegation, both ways", async () => {
  const w = startWorld();
  await cloudStart(w.deps, TASK, MODEL);
  const [first] = w.store.forTask(TASK);
  finish(w);
  w.now.at += 120_000;
  const request = { ...wanted(w), supersedes: first!.delegation! };
  const result = startGrant(w.grants, request);
  expect(result.kind).toBe("new");
  const [old, next] = w.delegations.forTask(TASK);
  expect(old).toMatchObject({ status: "superseded", supersededBy: next!.id });
  expect(next).toMatchObject({ status: "granted", supersedes: old!.id });
});

test("grant refuses a second open delegation without supersedes", async () => {
  const w = startWorld();
  await cloudStart(w.deps, TASK, MODEL);
  const [open] = w.delegations.forTask(TASK);
  const other = signedDelegation("start-secret", "acme", "dlg_other", TASK, w.now.at);
  expect(() => w.delegations.grant(other, open!.delegator)).toThrow("already has an open delegation");
});

test("expired and retracted delegations take no run; the next Start grants a fresh one", async () => {
  const w = startWorld();
  await cloudStart(w.deps, TASK, MODEL);
  finish(w);
  w.now.at += 2 * 24 * HOUR;
  await cloudStart(w.deps, TASK, MODEL);
  finish(w);
  const [, second] = w.delegations.forTask(TASK);
  expect(second?.status).toBe("granted");
  w.delegations.retract(second!.id, second!.delegator, "stop");
  w.now.at += 120_000;
  await cloudStart(w.deps, TASK, MODEL);
  expect(w.delegations.forTask(TASK)).toHaveLength(3);
});

test("another person's Start on an open delegation is refused", async () => {
  const w = startWorld();
  await cloudStart(w.deps, TASK, MODEL);
  finish(w);
  w.now.at += 120_000;
  const run = newRecord({ pilot: BOB, task: TASK, model: MODEL, payer: "org" }, w.deps.adapter, w.now.at);
  expect(() => startGrant(w.grants, { run, models: [MODEL] })).toThrow("belongs to someone else");
});

test("a double click yields one delegation and one run", async () => {
  const w = startWorld();
  await cloudStart(w.deps, TASK, MODEL);
  await cloudStart(w.deps, TASK, MODEL);
  expect(w.store.forTask(TASK)).toHaveLength(1);
  expect(w.delegations.forTask(TASK)).toHaveLength(1);
});

test("a host Start continues under the open delegation", async () => {
  const w = startWorld();
  const hosts: HostStartDeps = { ...w.deps, adapter: new FakeAdapter() };
  await hostStart(hosts, { login: "ada", machine: "box", harness: "claude-code" }, TASK);
  const [first] = w.store.forTask(TASK);
  finish(w);
  w.now.at += HOUR + 120_000;
  await hostStart(hosts, { login: "ada", machine: "box", harness: "claude-code" }, TASK);
  expect(w.store.forTask(TASK).at(-1)?.delegation).toBe(first!.delegation!);
  expect(w.delegations.forTask(TASK)).toHaveLength(1);
});

test("a preview shows continues with the counts", async () => {
  const w = startWorld();
  await cloudStart(w.deps, TASK, MODEL);
  finish(w);
  const preview = startGrant(w.grants, { ...wanted(w), preview: true });
  expect(preview).toMatchObject({ kind: "terms", continues: { writeRuns: 1, max: 3 } });
});

test("cloudTerms carries continues to the page", async () => {
  const w = startWorld();
  await cloudStart(w.deps, TASK, MODEL);
  finish(w);
  const reply = await cloudTerms(w.deps, undefined, { runner: "cloud", task: TASK, harness: MODEL });
  expect(reply.continues).toMatchObject({ writeRuns: 1, max: 3 });
});

test("after a costly run, the refused retry is previewed, then superseded with fresh terms", async () => {
  const w = startWorld();
  await cloudStart(w.deps, TASK, MODEL);
  const [first] = w.store.forTask(TASK);
  finish(w, 1);
  w.now.at += 120_000;
  const refused = await cloudTerms(w.deps, undefined, { runner: "cloud", task: TASK, harness: MODEL });
  expect(refused).toMatchObject({ changed: ["budgetCents"], continues: { delegation: first!.delegation! } });
  const supersedes = first!.delegation!;
  const fresh = await cloudTerms(w.deps, undefined, { runner: "cloud", task: TASK, harness: MODEL, supersedes });
  expect(fresh.continues).toBeUndefined();
  await cloudStart(w.deps, TASK, MODEL, undefined, undefined, { termsHash: fresh.termsHash, supersedes });
  const [old, next] = w.delegations.forTask(TASK);
  expect(old?.status).toBe("superseded");
  expect(next?.status).toBe("granted");
  expect(w.store.forTask(TASK).filter((r) => r.delegation === next!.id)).toHaveLength(1);
});
