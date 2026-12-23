import { expect, test } from "bun:test";
import { definitionOf, envelopeOf, factoryOf, factoryStampOf } from "@/core/definition/build.ts";
import { SPAWN_CHARS } from "@/core/definition/types.ts";
import { stampOf } from "@/core/definition/hash.ts";
import { startTerms } from "@/core/delegation/start-terms.ts";
import { viewOf, viewText } from "@/core/delegation/view.ts";
import { parseFactory } from "@/factory/factory-file.ts";
import { currentStamp, type StampSources } from "@/hosted/definition-stamp.ts";
import { checkStamp } from "@/worker/start-check.ts";

const worker = (front: string) => `---\n${front}\n---\nbody\n`;
const files = {
  factory: [
    'schemaVersion: "0.2.0"',
    "name: Acme",
    "repositories:\n  - {owner: acme, name: app}",
    "workerDefaults: {model: m1}",
  ].join("\n"),
  workers: { boss: worker("workerRole: foreman"), writer: worker("spawnableBy: [writer, boss]") },
  directories: ["workers"],
  workerDirectories: {},
};
const sources = (factory?: StampSources["factory"]): StampSources => ({
  read: async () => ({ config: {}, sourceHash: `wboard.yml:${"0".repeat(64)}` }) as never,
  payer: async () => ({ offers: ["org"], default: "org" }),
  factory,
});
const none = async () => ({ found: false }) as const;

/** shown is the receipt a delegation made under `definition` reads as. */
function shown(definition: Awaited<ReturnType<typeof currentStamp>>): string {
  const made = startTerms({
    task: "acme/app#1",
    model: "m1",
    models: ["m1"],
    payer: "org",
    profile: "prof_1",
    budgetCents: 100,
    now: 0,
    definition,
  });
  if (!made.ok) throw new Error(made.refusal.reason);
  const effective = made.view.terms;
  return viewText(viewOf({ id: "dlg_1", status: "granted", delegator: "ada", effective } as never));
}

test("a factory's definition hash is the one captured before the receipt facts", () => {
  const parsed = parseFactory(files, "acme/app");
  if (!parsed.ok) throw new Error("refused");
  const review = { mechanism: "wboard" as const, pairing: { m1: "m1" }, maxRounds: 2, alwaysHuman: ["docs/**"] };
  const base = definitionOf({
    modelsDefault: "m1",
    review: { ...review, autoMerge: false, deploys: false, publishes: false },
  });
  const envelope = envelopeOf({ modelsAllow: ["m1"], payer: { offers: ["org"], default: "org" } });
  const definition = { ...base, factory: factoryOf(parsed.factory) };
  const stamp = stampOf({ definition, envelope, factory: factoryStampOf(parsed.factory) }, []);
  expect(stamp.definitionHash).toBe(["f8774f5c2955d1369e9473a90d7e6c61", "d3fd8cbfa281e1bf3ba19e03d7c1f52d"].join(""));
});

test("the receipt names the bare foreman and each spawnableBy list as written", async () => {
  const stamp = await currentStamp(
    sources(async () => ({ found: true, sha: "a", files, sources: [] })),
    "acme/app#1",
  );
  expect(stamp.factory).toMatchObject({
    foreman: "boss",
    spawnableBy: [{ worker: "writer", names: ["writer", "boss"] }],
  });
  expect(checkStamp(stamp)).toBeUndefined();
  const text = shown(stamp);
  expect(text).toContain("foreman boss: mapped to the coordinator preset, which routes nothing");
  expect(text).toContain("spawnableBy, recorded and not enforced by wboard: writer [writer, boss]");
});

test("no factory, a switch that is off and a failed read stay apart", async () => {
  const found = await currentStamp(sources(none), "acme/app#1");
  const off = await currentStamp(sources(), "acme/app#1");
  expect(found.noFactory).toBe(true);
  expect("noFactory" in off).toBe(false);
  expect(found.definitionHash).toBe(off.definitionHash);
  expect(checkStamp(found)).toBeUndefined();
  expect(shown(found)).toContain("no repository factory governed");
  expect(shown(off)).not.toContain("factory");
  const failed = async () => Promise.reject(new Error("502"));
  expect(currentStamp(sources(failed), "acme/app#1")).rejects.toThrow("502");
});

test("a malformed receipt fact is refused", async () => {
  const stamp = await currentStamp(sources(none), "acme/app#1");
  const factory = { name: "A", specVersion: "0.2.0", ignored: [] };
  expect(checkStamp({ ...stamp, factory })).toContain("noFactory");
  const { noFactory: _none, ...bare } = stamp;
  expect(checkStamp({ ...bare, factory: { ...factory, foreman: "No Such" } })).toContain("foreman");
  const spawnableBy = [{ worker: "a", names: ["x y"] }];
  expect(checkStamp({ ...bare, factory: { ...factory, spawnableBy } })).toContain("spawnableBy");
});

test("noFactory is only ever true, and the lists are bounded", async () => {
  const stamp = await currentStamp(sources(none), "acme/app#1");
  expect(checkStamp({ ...stamp, noFactory: "yes" as never })).toContain("noFactory");
  const { noFactory: _none, ...bare } = stamp;
  const check = (extra: object) =>
    checkStamp({ ...bare, factory: { name: "A", specVersion: "0.2.0", ignored: [], ...extra } });
  const entry = { worker: "a", names: ["b"] };
  const many = <T>(item: T, count: number): T[] => Array.from({ length: count }, () => item);
  expect(check({ spawnableBy: many(entry, 32) })).toBeUndefined();
  expect(check({ spawnableBy: many(entry, 33) })).toContain("spawnableBy");
  expect(check({ spawnableBy: [{ worker: "a", names: many("b", 33) }] })).toContain("spawnableBy");
  expect(check({ spawnableBy: [{ worker: "No Such", names: [] }] })).toContain("spawnableBy");
  expect(check({ spawnableBy: [null] })).toContain("spawnableBy");
  const long = many({ worker: "a".repeat(64), names: many("b".repeat(64), 4) }, 16);
  expect(check({ spawnableBy: long })).toContain("spawnableBy");
  expect(check({ spawnableByOmitted: 32 })).toBeUndefined();
  expect(check({ spawnableByOmitted: 33 })).toContain("omitted");
  expect(check({ spawnableByOmitted: 1, spawnableBy: [entry] })).toContain("omitted");
});

test("an oversized spawnableBy is left out whole and counted, with the same definition input", () => {
  const names = Array.from({ length: 32 }, (_, i) => `worker-${i}`);
  const role = (name: string) => ({ name, kind: "custom", model: "m1", promptHash: "a", spawnableBy: names });
  const parsed = { specVersion: "0.2.0", name: "A", repositories: [], coordinator: "", ignored: ["x-note"] };
  const big = { ...parsed, roles: names.map(role) };
  const kept = factoryStampOf(big);
  expect(kept.spawnableByOmitted).toBe(32);
  expect("spawnableBy" in kept).toBe(false);
  expect(JSON.stringify(kept).length).toBeLessThan(SPAWN_CHARS);
  expect(factoryOf(big).roles.every((r) => r.spawnableBy?.length === 32)).toBe(true);
  const text = shown({ definitionHash: "a", envelopeHash: "b", sourceHashes: [], factory: kept });
  expect(text).toContain("spawnableBy: 32 entries, too long to record");
  expect(text).toContain("ignored factory fields: x-note");
});
