import { expect, test } from "bun:test";
import { IMPLICIT_POLICY } from "@/backend/org-policy.ts";
import { newRecord } from "@/backend/records.ts";
import { parseConfig } from "@/config/parse.ts";
import { sourceOf } from "@/core/definition/build.ts";
import { cloudStart } from "@/hosted/cloud-start.ts";
import { currentStamp } from "@/hosted/definition-stamp.ts";
import { type HostStartDeps, hostStart } from "@/hosted/host-start.ts";
import { TermsChanged } from "@/hosted/start-reserve.ts";
import { exportPage } from "@/worker/export-log.ts";
import { reserveStart } from "@/worker/reserve.ts";
import { FakeAdapter } from "./fixtures/fake-adapter.ts";
import { startWorld } from "./fixtures/start-world.ts";

const TASK = "acme/app#7";
const MODEL = "claude-sonnet-5-5";
const HOST = { login: "ada", machine: "box", harness: "claude-code" };
const MESSAGE = "the definition changed since grant; start with new terms";
const stampFor = (modelDefault: string) =>
  currentStamp({
    read: async () => ({
      config: parseConfig({ org: "acme", sources: [{ project: 1 }], models: { default: modelDefault } }),
      sourceHash: sourceOf(".github/wboard.yml", new TextEncoder().encode(modelDefault)),
    }),
    payer: async () => IMPLICIT_POLICY,
  });
const usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, activeSeconds: 0, cents: 0 };
const fail = { usage, move: { state: "failed", endedBy: "adapter", reason: "test" } } as const;

type World = ReturnType<typeof startWorld>;

async function restart(w: World, model: string) {
  w.now.at += 120_000;
  w.deps.stamp = () => stampFor(model);
  return cloudStart(w.deps, TASK, MODEL);
}

test("a run carries its delegation's hash and so does its run_claimed event", async () => {
  const w = startWorld();
  await restart(w, "a");
  const [run] = w.store.forTask(TASK);
  const granted = w.delegations.forTask(TASK)[0]!.granted;
  expect(run!.definition).toEqual({ hash: granted.definitionHash!, envelope: granted.envelopeHash! });
  const page = exportPage(w.log, "acme", `prof_${"a".repeat(8)}-aaaa-aaaa-aaaa-${"a".repeat(12)}`, 0, 1000, w.now.at);
  const events = (page ?? "")
    .split("\n")
    .filter(Boolean)
    .slice(1)
    .map((line) => JSON.parse(line) as { kind: string; definition_hash: string | null });
  expect(events.find((e) => e.kind === "run_claimed")?.definition_hash).toBe(granted.definitionHash!);
});

test("a changed definition refuses the Start; a superseding Start grants new terms linked both ways", async () => {
  const w = startWorld();
  await restart(w, "a");
  await w.store.update(w.store.forTask(TASK)[0]!.id, fail);
  const old = w.delegations.forTask(TASK)[0]!;
  const error = await restart(w, "b").catch((e: unknown) => e);
  expect(error).toBeInstanceOf(TermsChanged);
  expect((error as TermsChanged).changed).toEqual(["definition"]);
  expect((error as TermsChanged).reason).toBe(MESSAGE);
  expect(w.store.forTask(TASK)).toHaveLength(1);
  expect(w.delegations.forTask(TASK)).toHaveLength(1);
  w.deps.stamp = () => stampFor("b");
  await cloudStart(w.deps, TASK, MODEL, "org", undefined, { supersedes: old.id });
  const prev = w.delegations.get(old.id)!;
  const next = w.delegations.forTask(TASK).find((d) => d.id !== old.id)!;
  expect(next.granted.definitionHash).not.toBe(prev.granted.definitionHash);
  expect(next.supersedes).toBe(prev.id);
  expect(w.delegations.get(prev.id)?.supersededBy).toBe(next.id);
  expect(w.store.forTask(TASK).map((r) => r.definition?.hash)).toEqual([
    prev.granted.definitionHash!,
    next.granted.definitionHash!,
  ]);
});

test("a run copies its delegation's factory at reserve, and has none when the terms hold none", async () => {
  const factory = { name: "Acme", specVersion: "0.2.0", ignored: ["description"] };
  const w = startWorld();
  w.deps.stamp = async () => ({ ...(await stampFor("a")), factory });
  await cloudStart(w.deps, TASK, MODEL);
  expect(w.store.forTask(TASK)[0]!.definition?.factory).toEqual(factory);
  const plain = startWorld();
  plain.deps.stamp = () => stampFor("a");
  await cloudStart(plain.deps, TASK, MODEL);
  const bare = plain.store.forTask(TASK)[0]!.definition;
  expect(bare).toBeDefined();
  expect("factory" in bare!).toBe(false);
});

test("a Start under a null pin takes a run with no definition", async () => {
  const w = startWorld();
  await cloudStart(w.deps, TASK, MODEL);
  await w.store.update(w.store.forTask(TASK)[0]!.id, fail);
  await restart(w, "b");
  const runs = w.store.forTask(TASK);
  expect(runs).toHaveLength(2);
  expect(runs[0]!.definition).toBeUndefined();
  expect(runs[1]!.definition).toBeUndefined();
});

test("a reviewer and a fixer copy the pin, and a changed definition does not stop them", async () => {
  const w = startWorld();
  const spawnableBy = [{ worker: "writer", names: ["boss"] }];
  const factory = { name: "Acme", specVersion: "0.2.0", ignored: ["description"], foreman: "boss", spawnableBy };
  w.deps.stamp = async () => ({ ...(await stampFor("a")), factory });
  await cloudStart(w.deps, TASK, MODEL);
  const first = w.store.forTask(TASK)[0]!;
  expect(first.definition?.factory).toEqual(factory);
  await w.store.update(first.id, fail);
  w.deps.stamp = () => stampFor("changed");
  const base = newRecord(
    { pilot: { userId: 42, login: "ada" }, task: TASK, model: MODEL, payer: "org" },
    w.deps.adapter,
    w.now.at + 1,
  );
  const common = { ...base, delegation: first.delegation };
  const reviewer = { ...common, id: "rev1", intentKey: "rev1", review: {} };
  // @ts-expect-error the fixture records carry only the fields reserveStart reads
  reserveStart(w.store, reviewer, w.delegations);
  await w.store.update("rev1", { move: { state: "completed" } });
  const fixer = { ...common, id: "fix1", intentKey: "fix1", fixes: { reviewer: "rev1" } };
  // @ts-expect-error the fixture records carry only the fields reserveStart reads
  reserveStart(w.store, fixer, w.delegations);
  expect(w.store.get("rev1")?.definition).toEqual(first.definition);
  expect(w.store.get("fix1")?.definition).toEqual(first.definition);
});

test("a host Start and a cloud Start both send the stamp", async () => {
  const w = startWorld();
  const seen: unknown[] = [];
  const start = w.deps.internal.start;
  w.deps.internal.start = async (request) => (seen.push(request.definition), start(request));
  w.deps.stamp = () => stampFor("a");
  await cloudStart(w.deps, TASK, MODEL);
  const hosts: HostStartDeps = { ...w.deps, adapter: new FakeAdapter() };
  await hostStart(hosts, HOST, "acme/app#8");
  expect(seen).toHaveLength(2);
  for (const stamp of seen) expect(stamp).toMatchObject({ definitionHash: expect.stringMatching(/^[0-9a-f]{64}$/) });
});

test("the check takes no version selector: it compares the pin with the stamp the request carries", async () => {
  const source = await Bun.file(new URL("../src/worker/start-continue.ts", import.meta.url)).text();
  expect(source).not.toMatch(/latest/i);
});

test("a run copies that its repository had no factory", async () => {
  const w = startWorld();
  w.deps.stamp = async () => ({ ...(await stampFor("a")), noFactory: true });
  await cloudStart(w.deps, TASK, MODEL);
  expect(w.store.forTask(TASK)[0]!.definition?.noFactory).toBe(true);
});
