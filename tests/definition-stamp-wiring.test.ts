import { expect, test } from "bun:test";
import { IMPLICIT_POLICY } from "@/backend/org-policy.ts";
import { parseConfig } from "@/config/parse.ts";
import { sourceOf } from "@/core/definition/build.ts";
import { signatureOf, termsHash, verified } from "@/core/delegation/sign.ts";
import type { Delegation } from "@/core/delegation/types.ts";
import { viewOf } from "@/core/delegation/view.ts";
import { fetchBoardConfigWithSource } from "@/hosted/board-config.ts";
import { CLOUD_RUNNER, cloudStart } from "@/hosted/cloud-start.ts";
import { cloudTerms } from "@/hosted/cloud-terms.ts";
import { currentStamp } from "@/hosted/definition-stamp.ts";
import { type HostStartDeps, hostStart } from "@/hosted/host-start.ts";
import { FakeAdapter } from "./fixtures/fake-adapter.ts";
import { startWorld } from "./fixtures/start-world.ts";

const TASK = "acme/app#7";
const MODEL = "claude-sonnet-5-5";
const OTHER = "claude-opus-5-5";
const HOST = { login: "ada", machine: "box", harness: "claude-code" };
const stampFor = (text: string, extra: object = {}, payer = IMPLICIT_POLICY) =>
  currentStamp({
    read: async () => ({
      config: parseConfig({ org: "acme", sources: [{ project: 1 }], ...extra }),
      sourceHash: sourceOf(".github/wboard.yml", new TextEncoder().encode(text)),
    }),
    payer: async () => payer,
  });
const fail = { move: { state: "failed", endedBy: "adapter", reason: "test" } } as const;

test("a later config change leaves a stored grant's stamps alone, and it still verifies", async () => {
  const w = startWorld();
  w.deps.stamp = () => stampFor("a: 1");
  await cloudStart(w.deps, TASK, MODEL);
  const before = structuredClone(w.delegations.forTask(TASK)[0]!.granted);
  await stampFor("a: 2", { models: { allow: [MODEL] } }, { offers: ["org"], default: "org" });
  const after = w.delegations.forTask(TASK)[0]!;
  expect(after.granted).toEqual(before);
  expect(verified(w.grants.key!, after)).toBe(true);
});

test("a delegation stored with three nulls verifies, reserves a run and reads as not stamped", async () => {
  const w = startWorld();
  await cloudStart(w.deps, TASK, MODEL);
  const stored = w.delegations.forTask(TASK)[0]!;
  const legacy = JSON.parse(JSON.stringify(stored)) as Delegation;
  expect(legacy.granted).toMatchObject({ definitionHash: null, sourceHashes: null, envelopeHash: null });
  legacy.termsHash = termsHash(legacy.granted);
  legacy.signature = signatureOf(w.grants.key!, legacy);
  expect(verified(w.grants.key!, legacy)).toBe(true);
  expect(viewOf(legacy).labels.definition).toBe("not stamped (granted before #194)");
  expect(w.store.forTask(TASK)).toHaveLength(1);
});

test("grants that differ in person, payer, picked model and budget share the definition hash", async () => {
  const hashes: (string | null)[] = [];
  for (const [userId, login, payer, model] of [
    [42, "ada", "org", MODEL],
    [43, "bob", "personal", OTHER],
  ] as const) {
    const w = startWorld();
    w.deps.stamp = () => stampFor("a: 1");
    w.deps.session = { ...w.deps.session, login, userId };
    w.deps.models = async () => ({
      models: [
        { id: MODEL, name: "S" },
        { id: OTHER, name: "O" },
      ],
    });
    await cloudStart(w.deps, TASK, model, payer);
    hashes.push(w.delegations.forTask(TASK)[0]!.granted.definitionHash);
  }
  expect(hashes[0]).not.toBeNull();
  expect(hashes[1]).toBe(hashes[0]!);
});

test("the key's model list does not move the envelope hash", async () => {
  const hashes: (string | null)[] = [];
  for (const ids of [[MODEL], [MODEL, OTHER]]) {
    const w = startWorld();
    w.deps.stamp = () => stampFor("a: 1");
    w.deps.models = async () => ({ models: ids.map((id) => ({ id, name: id })) });
    await cloudStart(w.deps, TASK, MODEL);
    hashes.push(w.delegations.forTask(TASK)[0]!.granted.envelopeHash);
  }
  expect(hashes[0]).not.toBeNull();
  expect(hashes[1]).toBe(hashes[0]!);
});

test("the preview's terms hash is the one a Start grants under, stamp included", async () => {
  const w = startWorld();
  w.deps.stamp = () => stampFor("a: 1");
  const shown = await cloudTerms(w.deps, undefined, { runner: CLOUD_RUNNER, task: TASK, harness: MODEL });
  expect(shown.terms?.definitionHash).toMatch(/^[0-9a-f]{64}$/);
  await cloudStart(w.deps, TASK, MODEL, "org", undefined, { termsHash: shown.termsHash });
  expect(w.delegations.forTask(TASK)[0]!.termsHash).toBe(shown.termsHash!);
});

test("a host Start stamps its grant, and a continued Start keeps the old stamps", async () => {
  const w = startWorld();
  const hosts: HostStartDeps = { ...w.deps, adapter: new FakeAdapter() };
  let text = "a: 1";
  hosts.stamp = () => stampFor(text);
  await hostStart(hosts, HOST, TASK);
  const [first] = w.delegations.forTask(TASK);
  expect(first!.granted.definitionHash).toMatch(/^[0-9a-f]{64}$/);
  await w.store.update(w.store.forTask(TASK)[0]!.id, fail);
  text = "a: 2";
  await hostStart(hosts, HOST, TASK);
  expect(w.delegations.forTask(TASK)).toHaveLength(1);
  expect(w.delegations.forTask(TASK)[0]!.granted).toEqual(first!.granted);
});

test("a Start under a named delegation reads no stamp", async () => {
  const w = startWorld();
  await cloudStart(w.deps, TASK, MODEL);
  const id = w.delegations.forTask(TASK)[0]!.id;
  await w.store.update(w.store.forTask(TASK)[0]!.id, fail);
  let reads = 0;
  w.deps.stamp = async () => {
    reads++;
    throw new Error("config unreadable");
  };
  await cloudStart(w.deps, TASK, MODEL, "org", id);
  expect(reads).toBe(0);
});

test("the raw bytes are hashed: a byte order mark changes the hash", async () => {
  const yaml = new TextEncoder().encode("sources:\n  - project: 1\n");
  const bom = new Uint8Array([0xef, 0xbb, 0xbf, ...yaml]);
  const read = (bytes: Uint8Array) =>
    fetchBoardConfigWithSource("acme", undefined, async () => new Response(bytes, { status: 200 }));
  const [plain, marked] = [await read(yaml), await read(bom)];
  expect(plain.sourceHash).toBe(sourceOf(".github/wboard.yml", yaml));
  expect(marked.sourceHash).toBe(sourceOf(".github/wboard.yml", bom));
  expect(marked.sourceHash).not.toBe(plain.sourceHash);
});
