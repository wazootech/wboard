import { expect, test } from "bun:test";
import { DEFAULT_REVIEW_POLICY, type ReviewPolicy } from "@/backend/review-policy/policy.ts";
import { definitionOf, envelopeOf, sourceOf } from "@/core/definition/build.ts";
import { canonicalInput, stampOf } from "@/core/definition/hash.ts";
import { SHIPPED_DEFAULTS } from "@/core/delegation/resolve.ts";
import type { DefinitionInput, EnvelopeInput } from "@/core/definition/types.ts";

const review: ReviewPolicy = { ...DEFAULT_REVIEW_POLICY, pairing: { opus: "m1", sonnet: "m2" }, alwaysHuman: ["a/**"] };
const payer = { offers: ["org", "personal"] as ("org" | "personal")[], default: "org" as const };
const bytes = new TextEncoder().encode("file");

function stamp(r: ReviewPolicy = review, allow: string[] = ["m1"], src: string[] = [sourceOf("a.yml", bytes)]) {
  const definition = definitionOf({ modelsDefault: "m1", review: r });
  const envelope = envelopeOf({ modelsAllow: allow, payer });
  return { definition, envelope, stamp: stampOf({ definition, envelope }, src) };
}

test("key order and path separators never change a hash", () => {
  const reordered = { ...review, pairing: { sonnet: "m2", opus: "m1" } };
  expect(stamp(reordered).stamp).toEqual(stamp().stamp);
  expect(sourceOf("a\\b.yml", bytes)).toBe(sourceOf("a/b.yml", bytes));
});

test("a review change moves only the definition hash; an allowlist change only the envelope hash", () => {
  const base = stamp().stamp;
  const review2 = stamp({ ...review, maxRounds: 3 }).stamp;
  expect(review2.definitionHash).not.toBe(base.definitionHash);
  expect(review2.envelopeHash).toBe(base.envelopeHash);
  const allow2 = stamp(review, ["m1", "m2"]).stamp;
  expect(allow2.envelopeHash).not.toBe(base.envelopeHash);
  expect(allow2.definitionHash).toBe(base.definitionHash);
});

test("a changed shipped limit moves only the envelope hash", () => {
  const { definition, envelope, stamp: base } = stamp();
  expect(envelope.maxBudgetCents).toBe(SHIPPED_DEFAULTS.budgetCeilingCents);
  const src = [sourceOf("a.yml", bytes)];
  const changes: EnvelopeInput[] = [
    { ...envelope, maxBudgetCents: envelope.maxBudgetCents + 1 },
    { ...envelope, maxExpiryMs: envelope.maxExpiryMs + 1 },
    { ...envelope, maxWriteRuns: envelope.maxWriteRuns + 1 },
    { ...envelope, ceilingBits: { ...envelope.ceilingBits, merge: !envelope.ceilingBits.merge } },
  ];
  for (const changed of changes) {
    const next = stampOf({ definition, envelope: changed }, src);
    expect(next.envelopeHash).not.toBe(base.envelopeHash);
    expect(next.definitionHash).toBe(base.definitionHash);
  }
});

test("source lists are bounded as a whole, and a path has one hash", () => {
  const a = sourceOf("a".repeat(60), bytes);
  const b = sourceOf("b".repeat(60), bytes);
  const { definition, envelope } = stamp();
  expect(() => stampOf({ definition, envelope }, [a, b])).toThrow();
  const small = ["a", "b", "c"].map((p) => sourceOf(p, bytes));
  expect(() => stampOf({ definition, envelope }, small)).not.toThrow();
  const two = [sourceOf("x.yml", bytes), sourceOf("x.yml", new TextEncoder().encode("other"))];
  expect(() => stampOf({ definition, envelope }, two)).toThrow();
});

test("changed source bytes change only the source entry", () => {
  const base = stamp().stamp;
  const next = stamp(review, ["m1"], [sourceOf("a.yml", new TextEncoder().encode("other"))]).stamp;
  expect(next.definitionHash).toBe(base.definitionHash);
  expect(next.envelopeHash).toBe(base.envelopeHash);
  expect(next.sourceHashes).not.toEqual(base.sourceHashes);
});

test("two layouts of one definition give one resolved hash and two source hashes", () => {
  const a = stamp({ ...review, alwaysHuman: ["a/**", "b/**"] }, ["m1"], [sourceOf("x.yml", bytes)]);
  const b = stamp(
    { ...review, pairing: { sonnet: "m2", opus: "m1" }, alwaysHuman: ["b/**", "a/**", "a/**"] },
    ["m1"],
    [sourceOf("y.yml", new TextEncoder().encode("layout 2"))],
  );
  expect(a.stamp.definitionHash).toBe(b.stamp.definitionHash);
  expect(a.stamp.sourceHashes).not.toEqual(b.stamp.sourceHashes);
});

test("fields that are not inputs are ignored when passed in a wider object", () => {
  const extras = {
    person: "ethan",
    payerChosen: "personal",
    modelPicked: "m9",
    harness: "codex",
    budgetCents: 1,
    expiresAt: 5,
    bits: { edit: true },
    maxWriteRunsRequested: 9,
    secretNames: ["S"],
  };
  const wideReview = { ...review, ...extras } as ReviewPolicy;
  const widePayer = { ...payer, ...extras };
  const wide = stampOf(
    {
      definition: definitionOf({ modelsDefault: "m1", review: wideReview, ...extras } as never),
      envelope: envelopeOf({ modelsAllow: ["m1"], payer: widePayer, ...extras } as never),
    },
    [sourceOf("a.yml", bytes)],
  );
  expect(wide).toEqual(stamp().stamp);
});

const DEFINITION_KEYS = [
  "alwaysHuman",
  "autoMerge",
  "deploys",
  "maxRounds",
  "mechanism",
  "modelsDefault",
  "pairing",
  "publishes",
  "schema",
];
const ENVELOPE_KEYS = [
  "ceilingBits",
  "maxBudgetCents",
  "maxExpiryMs",
  "maxWriteRuns",
  "modelsAllow",
  "payerDefault",
  "payerOffers",
  "schema",
];

test("input key lists equal the golden lists, and share only schema", () => {
  const { definition, envelope } = stamp();
  expect(Object.keys(definition).sort()).toEqual(DEFINITION_KEYS);
  expect(Object.keys(envelope).sort()).toEqual(ENVELOPE_KEYS);
  const shared = DEFINITION_KEYS.filter((key) => ENVELOPE_KEYS.includes(key));
  expect(shared).toEqual(["schema"]);
  expect(Object.keys(envelope.ceilingBits).sort()).toEqual(["edit", "externalWrite", "merge", "network", "shell"]);
});

test("a planted secret appears in no canonical input and changes no hash", () => {
  const plant = {
    token: "SECRET-SENTINEL",
    key: "SECRET-SENTINEL",
    credentialRef: "SECRET-SENTINEL",
    env: "SECRET-SENTINEL",
  };
  const planted = stamp({ ...review, ...plant } as ReviewPolicy);
  const wideDefinition = definitionOf({
    modelsDefault: "m1",
    review: { ...review, ...plant } as ReviewPolicy,
    ...plant,
  } as never);
  const wideEnvelope = envelopeOf({ modelsAllow: ["m1"], payer: { ...payer, ...plant }, ...plant } as never);
  expect(canonicalInput(wideDefinition)).not.toContain("SECRET-SENTINEL");
  expect(canonicalInput(wideEnvelope)).not.toContain("SECRET-SENTINEL");
  const src = [sourceOf("a.yml", bytes)];
  expect(stampOf({ definition: wideDefinition, envelope: wideEnvelope }, src)).toEqual(stamp().stamp);
  expect(planted.stamp).toEqual(stamp().stamp);
});

test("an input holding a key outside its field list throws", () => {
  const { definition, envelope } = stamp();
  expect(() => canonicalInput({ ...definition, token: "x" } as DefinitionInput)).toThrow();
  expect(() => canonicalInput({ ...envelope, token: "x" } as EnvelopeInput)).toThrow();
});

test("a float, a non-plain object or an ill-formed string throws", () => {
  const { definition, envelope } = stamp();
  expect(() => canonicalInput({ ...definition, maxRounds: 1.5 })).toThrow();
  expect(() => canonicalInput({ ...envelope, ceilingBits: new Date() } as unknown as EnvelopeInput)).toThrow();
  expect(() => canonicalInput({ ...definition, modelsDefault: "\ud800" })).toThrow();
});

test("schema is part of every input, and a new schema changes both hashes", () => {
  const { definition, envelope, stamp: base } = stamp();
  expect(canonicalInput(definition)).toContain('"schema":1');
  expect(canonicalInput(envelope)).toContain('"schema":1');
  const next = stampOf({ definition: { ...definition, schema: 2 }, envelope: { ...envelope, schema: 2 } }, [
    sourceOf("a.yml", bytes),
  ]);
  expect(next.definitionHash).not.toBe(base.definitionHash);
  expect(next.envelopeHash).not.toBe(base.envelopeHash);
});

test("sourceOf refuses a colon and an over-long path", () => {
  expect(() => sourceOf("a:b", bytes)).toThrow();
  expect(() => sourceOf("a".repeat(200), bytes)).toThrow();
});
