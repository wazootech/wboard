import { expect, spyOn, test } from "bun:test";
import { IMPLICIT_POLICY } from "@/backend/org-policy.ts";
import { orgReviewPolicy } from "@/backend/review-policy/policy.ts";
import { definitionOf, envelopeOf, sourceOf } from "@/core/definition/build.ts";
import { stampOf } from "@/core/definition/hash.ts";
import { cloudStart } from "@/hosted/cloud-start.ts";
import { type HostStartDeps, hostStart } from "@/hosted/host-start.ts";
import { TermsChanged } from "@/hosted/start-reserve.ts";
import { exportPage } from "@/worker/export-log.ts";
import { FakeAdapter } from "./fixtures/fake-adapter.ts";
import { startWorld } from "./fixtures/start-world.ts";

const TASK = "acme/app#7";
const MODEL = "claude-sonnet-5-5";
const HOST = { login: "ada", machine: "box", harness: "claude-code" };
const usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, activeSeconds: 0, cents: 0 };
const fail = { usage, move: { state: "failed", endedBy: "adapter", reason: "test" } } as const;

type World = ReturnType<typeof startWorld>;

/** stamp hashes a definition whose only variable is the review round limit and the model default. */
const stamp =
  (rounds: number, model = "a") =>
  async () => {
    const definition = definitionOf({ modelsDefault: model, review: { ...orgReviewPolicy(), maxRounds: rounds } });
    const envelope = envelopeOf({ modelsAllow: [], payer: IMPLICIT_POLICY });
    return stampOf({ definition, envelope }, [sourceOf(".github/wboard.yml", new TextEncoder().encode(model))]);
  };

const eventsOf = (w: World) =>
  (exportPage(w.log, "acme", `prof_${"a".repeat(8)}-aaaa-aaaa-aaaa-${"a".repeat(12)}`, 0, 1000, w.now.at) ?? "")
    .split("\n")
    .filter(Boolean)
    .slice(1)
    .map(
      (line) =>
        JSON.parse(line) as { kind: string; definition_hash: string | null; subject: { run_id: string | null } },
    );

test("a stricter definition that differs only by a lower maxRounds still refuses", async () => {
  const w = startWorld();
  w.deps.stamp = stamp(3);
  await cloudStart(w.deps, TASK, MODEL);
  await w.store.update(w.store.forTask(TASK)[0]!.id, fail);
  w.now.at += 120_000;
  w.deps.stamp = stamp(1);
  const error = await cloudStart(w.deps, TASK, MODEL).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(TermsChanged);
  expect((error as TermsChanged).changed).toEqual(["definition"]);
});

test("a Start with no stamp warns once and takes a run that carries the old pin", async () => {
  const w = startWorld();
  w.deps.stamp = stamp(3);
  await cloudStart(w.deps, TASK, MODEL);
  await w.store.update(w.store.forTask(TASK)[0]!.id, fail);
  w.now.at += 120_000;
  w.deps.stamp = undefined;
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    await cloudStart(w.deps, TASK, MODEL);
    expect(warn).toHaveBeenCalledTimes(1);
  } finally {
    warn.mockRestore();
  }
  const runs = w.store.forTask(TASK);
  expect(runs).toHaveLength(2);
  expect(runs[0]!.definition).toBeDefined();
  expect(runs[1]!.definition).toEqual(runs[0]!.definition);
});

test("every event of a pinned run carries its hash, through start, completion and settlement", async () => {
  const w = startWorld();
  w.deps.stamp = stamp(3);
  await cloudStart(w.deps, TASK, MODEL);
  const run = w.store.forTask(TASK)[0]!;
  await w.store.update(run.id, { move: { state: "running" } });
  await w.store.update(run.id, { usage, move: { state: "completed" } });
  const spend = { ...usage, session: "fake_1", task: TASK, userId: 42, login: "ada", payer: "org", model: MODEL };
  // @ts-expect-error the fixture spend carries only the fields settled reads
  w.runs.settled({ ...spend, harness: "x", startedAt: w.now.at, endedAt: w.now.at });
  const own = eventsOf(w).filter((e) => e.subject.run_id === run.id);
  const kinds = own.map((e) => e.kind);
  for (const kind of ["run_claimed", "budget_reserved", "attempt_started", "budget_settled", "spend_recorded"])
    expect(kinds).toContain(kind);
  for (const e of own) expect(e.definition_hash).toBe(run.definition!.hash);
});

test("a host Start under a changed definition is refused and takes no second run", async () => {
  const w = startWorld();
  const hosts: HostStartDeps = { ...w.deps, adapter: new FakeAdapter(), stamp: stamp(3) };
  await hostStart(hosts, HOST, "acme/app#8");
  await w.store.update(w.store.forTask("acme/app#8")[0]!.id, fail);
  w.now.at += 120_000;
  const error = await hostStart({ ...hosts, stamp: stamp(3, "b") }, HOST, "acme/app#8").catch((e: unknown) => e);
  expect(error).toBeInstanceOf(TermsChanged);
  expect((error as TermsChanged).changed).toEqual(["definition"]);
  expect(w.store.forTask("acme/app#8")).toHaveLength(1);
});
