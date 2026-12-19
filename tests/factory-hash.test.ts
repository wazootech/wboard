import { expect, test } from "bun:test";
import { DEFAULT_REVIEW_POLICY } from "@/backend/review-policy/policy.ts";
import {
  definitionOf,
  envelopeOf,
  factoryOf,
  factorySourceOf,
  factoryStampOf,
  sourceOf,
} from "@/core/definition/build.ts";
import { canonicalInput, stampOf } from "@/core/definition/hash.ts";
import { startTerms } from "@/core/delegation/start-terms.ts";
import { termsHash } from "@/core/delegation/sign.ts";
import { checkStamp } from "@/worker/start-check.ts";
import type { ParsedFactory } from "@/factory/types.ts";

const LEAK = "sentinel-9f3a-leak";
const TERMS_HASH_NO_FACTORY = ["4a4d092a108a6dc6e65d6c9ba463d3b1", "4c6e8684af94f334f84552c82342ff1d"].join("");
const payer = { offers: ["org", "personal"] as ("org" | "personal")[], default: "org" as const };
const bytes = new TextEncoder().encode("file");
const base = definitionOf({ modelsDefault: "m1", review: DEFAULT_REVIEW_POLICY });
const envelope = envelopeOf({ modelsAllow: ["m1"], payer });
const sources = [sourceOf("wboard.yml", bytes)];

const parsed: ParsedFactory = {
  specVersion: "0.2.0",
  name: "Acme",
  repositories: ["b/two", "a/one"],
  coordinator: "boss",
  ignored: ["description"],
  roles: [
    { name: "writer", kind: "custom", model: "m1", promptHash: "a".repeat(64), spawnableBy: ["boss"] },
    { name: "boss", kind: "foreman", model: "m1", promptHash: "b".repeat(64), spawnableBy: null },
  ],
};

test("a no-factory input hashes to the literal captured from main", () => {
  const stamp = stampOf({ definition: base, envelope }, sources);
  expect(stamp.definitionHash).toBe(["facd85d70eceb725ede00b085a263b9f", "ac8fe6dc9baacce01aa0245859c768fd"].join(""));
  expect(stamp.envelopeHash).toBe(["0eaefcd246eb6ce0351e09aeaf20826d", "61b47cb90c4480b78880622a1da6ea14"].join(""));
  expect("factory" in base).toBe(false);
  expect("factory" in stamp).toBe(false);
});

test("a factory changes only the definition hash and adds one source entry", () => {
  const before = stampOf({ definition: base, envelope }, sources);
  const file = factorySourceOf([
    ["workers/writer/worker.md", "2".repeat(64)],
    ["factory.yaml", "1".repeat(64)],
  ]);
  const after = stampOf(
    { definition: { ...base, factory: factoryOf(parsed) }, envelope, factory: factoryStampOf(parsed) },
    [...sources, file],
  );
  expect(after.envelopeHash).toBe(before.envelopeHash);
  expect(after.definitionHash).not.toBe(before.definitionHash);
  expect(after.sourceHashes).toEqual([...sources, file].sort());
  expect(file).toMatch(/^factory:[0-9a-f]{64}$/);
  expect(after.factory).toEqual({ name: "Acme", specVersion: "0.2.0", ignored: ["description"] });
});

test("factory input is sorted, and the source list ignores file order", () => {
  const input = factoryOf(parsed);
  expect(input.roles.map((r) => r.name)).toEqual(["boss", "writer"]);
  expect(input.repositories).toEqual(["a/one", "b/two"]);
  const a = factorySourceOf([
    ["a", "1"],
    ["b", "2"],
  ]);
  expect(
    factorySourceOf([
      ["b", "2"],
      ["a", "1"],
    ]),
  ).toBe(a);
  expect(
    factorySourceOf([
      ["a", "1"],
      ["b", "3"],
    ]),
  ).not.toBe(a);
  expect(canonicalInput({ ...base, factory: input })).toBe(canonicalInput({ ...base, factory: factoryOf(parsed) }));
});

const args = {
  task: "a/one#1",
  model: "m1",
  models: ["m1"],
  payer: "org" as const,
  budgetCents: 100,
  profile: "p" as never,
  now: 0,
};

test("a sentinel appears nowhere in the input, the stamp, the source entry or the terms", () => {
  const leaky = {
    ...parsed,
    description: LEAK,
    extra: { "x-note": LEAK },
    roles: parsed.roles.map((r) => ({ ...r, body: LEAK, "x-note": LEAK })),
  } as ParsedFactory;
  const factory = factoryOf(leaky);
  const stamp = stampOf({ definition: { ...base, factory }, envelope, factory: factoryStampOf(leaky) }, [
    ...sources,
    factorySourceOf([["factory.yaml", "1".repeat(64)]]),
  ]);
  const terms = startTerms({ ...args, definition: stamp });
  const json = JSON.stringify([stamp, canonicalInput({ ...base, factory }), terms]);
  expect(json).not.toContain(LEAK);
  expect(json).toContain("Acme");
});

test("terms hash is unchanged without a factory and changes with one", () => {
  const plain = stampOf({ definition: base, envelope }, sources);
  const old = startTerms({ ...args, definition: plain });
  const none = startTerms(args);
  if (!old.ok || !none.ok) throw new Error("refused");
  expect("factory" in old.view.terms).toBe(false);
  expect(old.view.termsHash).toBe(termsHash({ ...old.view.terms }));
  expect(old.view.termsHash).toBe(TERMS_HASH_NO_FACTORY);
  const withFactory = stampOf({ definition: base, envelope, factory: factoryStampOf(parsed) }, sources);
  const next = startTerms({ ...args, definition: withFactory });
  if (!next.ok) throw new Error("refused");
  expect(next.view.terms.factory).toEqual(factoryStampOf(parsed));
  expect(next.view.termsHash).not.toBe(old.view.termsHash);
});

test("checkStamp accepts a sound factory stamp and refuses a malformed one", () => {
  const stamp = stampOf({ definition: base, envelope, factory: factoryStampOf(parsed) }, sources);
  expect(checkStamp(stamp)).toBeUndefined();
  expect(checkStamp({ ...stamp, factory: "x" as never })).toBeDefined();
  expect(
    checkStamp({ ...stamp, factory: { name: "a", specVersion: "0.2.0", ignored: Array(21).fill("x") } }),
  ).toBeDefined();
  expect(checkStamp({ ...stamp, factory: { name: "a".repeat(81), specVersion: "0.2.0", ignored: [] } })).toBeDefined();
  expect(checkStamp({ ...stamp, factory: { name: "a", specVersion: 2 as never, ignored: [] } })).toBeDefined();
  expect(checkStamp({ ...stamp, factory: { name: "", specVersion: "0.2.0", ignored: [] } })).toBeDefined();
  expect(checkStamp({ ...stamp, factory: { name: "a", specVersion: "", ignored: [] } })).toBeDefined();
  const extra = { name: "a", specVersion: "0.2.0", ignored: [], roles: ["x"] };
  expect(checkStamp({ ...stamp, factory: extra as never })).toBeDefined();
});
