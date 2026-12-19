import { expect, test } from "bun:test";
import { IMPLICIT_POLICY } from "@/backend/org-policy.ts";
import { parseConfig } from "@/config/parse.ts";
import { sourceOf } from "@/core/definition/build.ts";
import { definitionLabel } from "@/core/delegation/view.ts";
import { termsHash } from "@/core/delegation/sign.ts";
import { checkDraft } from "@/core/log/schema.ts";
import { cloudStart } from "@/hosted/cloud-start.ts";
import { currentStamp } from "@/hosted/definition-stamp.ts";
import { checkStamp } from "@/worker/start-check.ts";
import { startWorld } from "./fixtures/start-world.ts";

const TASK = "acme/app#7";
const config = (extra: object = {}) => parseConfig({ org: "acme", sources: [{ project: 1 }], ...extra });
const read =
  (text: string, extra: object = {}) =>
  async () => ({
    config: config(extra),
    sourceHash: sourceOf(".github/wboard.yml", new TextEncoder().encode(text)),
  });
const stampFor = (text: string, extra: object = {}, payer = IMPLICIT_POLICY) =>
  currentStamp({ read: read(text, extra), payer: async () => payer });

test("a grant stores all three stamps, and the terms hash covers them", async () => {
  const { deps, delegations } = startWorld();
  deps.stamp = () => stampFor("a: 1");
  await cloudStart(deps, TASK, "claude-sonnet-5-5");
  const [granted] = delegations.forTask(TASK);
  const { definitionHash, sourceHashes, envelopeHash } = granted!.granted;
  expect(definitionHash).toMatch(/^[0-9a-f]{64}$/);
  expect(envelopeHash).toMatch(/^[0-9a-f]{64}$/);
  expect(sourceHashes).toHaveLength(1);
  expect(granted!.termsHash).toBe(termsHash(granted!.granted));
  expect(termsHash({ ...granted!.granted, definitionHash: null })).not.toBe(granted!.termsHash);
});

test("a delegation granted with no stamp keeps nulls, reads as not stamped and reserves a run", async () => {
  const { deps, delegations, store, log } = startWorld();
  await cloudStart(deps, TASK, "claude-sonnet-5-5");
  const [old] = delegations.forTask(TASK);
  expect(old!.granted).toMatchObject({ definitionHash: null, sourceHashes: null, envelopeHash: null });
  expect(old!.termsHash).toBe(termsHash(old!.granted));
  expect(store.forTask(TASK)).toHaveLength(1);
  expect(old!.granted.definitionHash).toBeNull();
  const event = log.range(0, 100).find((e) => e.kind === "delegation_granted")!;
  expect(event.detail.envelope_hash).toBeNull();
  expect(event.detail.sources).toBeNull();
  expect(definitionLabel(null)).toBe("not stamped (granted before #194)");
  expect(definitionLabel("3fa9c2aaaa")).toBe("definition 3fa9c2…");
});

test("the log carries definition_hash, envelope_hash and sources, and passes the draft check", async () => {
  const { deps, delegations, log } = startWorld();
  deps.stamp = () => stampFor("a: 1");
  await cloudStart(deps, TASK, "claude-sonnet-5-5");
  const [d] = delegations.forTask(TASK);
  const event = log.range(0, 100).find((e) => e.kind === "delegation_granted")!;
  expect(event.definition_hash).toBe(d!.granted.definitionHash!);
  expect(event.detail.envelope_hash).toBe(d!.granted.envelopeHash!);
  expect(event.detail.sources).toBe(d!.granted.sourceHashes!.join(","));
  expect(() => checkDraft({ ...event, detail: { ...event.detail, sources: "x".repeat(201) } })).toThrow();
});

test("grants that differ in payer and task share the definition hash", async () => {
  const a = startWorld();
  a.deps.stamp = () => stampFor("a: 1");
  await cloudStart(a.deps, TASK, "claude-sonnet-5-5");
  const b = startWorld();
  b.deps.stamp = () => stampFor("a: 1");
  await cloudStart(b.deps, TASK, "claude-sonnet-5-5", "personal");
  expect(a.delegations.forTask(TASK)[0]!.granted.definitionHash).toBe(
    b.delegations.forTask(TASK)[0]!.granted.definitionHash,
  );
});

test("a byte change that touches only sources changes sourceHashes, not definitionHash", async () => {
  const one = await stampFor("a: 1");
  const two = await stampFor("a: 2");
  expect(two.sourceHashes).not.toEqual(one.sourceHashes);
  expect(two.definitionHash).toBe(one.definitionHash);
  expect(two.envelopeHash).toBe(one.envelopeHash);
});

test("the envelope follows the configured allowlist and payer policy, never the key's model list", async () => {
  const base = await stampFor("a: 1");
  expect((await stampFor("a: 1", { models: { allow: ["claude-sonnet-5-5"] } })).envelopeHash).not.toBe(
    base.envelopeHash,
  );
  expect((await stampFor("a: 1", {}, { offers: ["org"], default: "org" })).envelopeHash).not.toBe(base.envelopeHash);
});

test("a malformed stamp is refused", () => {
  const ok = { definitionHash: "a".repeat(64), envelopeHash: "b".repeat(64), sourceHashes: ["p:1"] };
  expect(checkStamp(ok)).toBeUndefined();
  expect(checkStamp(null as unknown as undefined)).toBeDefined();
  expect(checkStamp({ ...ok, definitionHash: "a".repeat(65) })).toBeDefined();
  expect(checkStamp({ ...ok, sourceHashes: ["a", "b", "c"] })).toBeDefined();
  expect(checkStamp({ ...ok, sourceHashes: ["x".repeat(201)] })).toBeDefined();
  expect(checkStamp({ ...ok, definitionHash: 1 as unknown as string })).toBeDefined();
});
