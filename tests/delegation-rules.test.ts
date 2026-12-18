import { expect, test } from "bun:test";

import { bitNames, ceilingAllows, labelOf, PRESETS, presetOf } from "@/core/delegation/bits.ts";
import { acceptsNewRuns, EVENT_FOR, isExpired, isTerminal, transition } from "@/core/delegation/lifecycle.ts";
import type { Action } from "@/core/delegation/lifecycle.ts";
import { applyNarrowing, checkNarrowing } from "@/core/delegation/narrow.ts";
import { resolveTerms, SHIPPED_DEFAULTS } from "@/core/delegation/resolve.ts";
import type { Envelope } from "@/core/delegation/resolve.ts";
import type { DelegationStatus, DelegationTerms, Preset } from "@/core/delegation/types.ts";

const HOUR = 3_600_000;
const env: Envelope = {
  ceilingBits: PRESETS.supervised,
  maxBudgetCents: 1000,
  maxExpiryMs: 48 * HOUR,
  maxWriteRuns: 5,
  models: ["m1", "m2"],
};

function terms(): DelegationTerms {
  const r = resolveTerms({}, env, 0);
  if (!r.ok) throw new Error("defaults must resolve");
  return {
    workItem: "o/r#1",
    repo: "o/r",
    payer: { value: { payer: "org", owner: "org" }, layer: "org-policy" },
    ...r.terms,
    definitionHash: null,
    sourceHashes: null,
    envelopeHash: null,
    fallbackPayers: [],
    secretNames: [],
    exitPredicate: null,
  };
}

test("each preset maps to its exact bit set", () => {
  expect(bitNames(PRESETS.observe)).toEqual([]);
  expect(bitNames(PRESETS.edit)).toEqual(["edit"]);
  expect(bitNames(PRESETS.supervised)).toEqual(["edit", "externalWrite"]);
  expect(bitNames(PRESETS.autonomous)).toEqual(["edit", "shell", "network", "externalWrite", "merge"]);
  for (const name of Object.keys(PRESETS) as Preset[]) expect(labelOf(PRESETS[name])).toBe(name);
});

test("a non-matching set is labelled custom with its bits", () => {
  const bits = { ...PRESETS.supervised, shell: true, network: true };
  expect(presetOf(bits)).toBeNull();
  expect(labelOf(bits)).toBe("custom: edit, shell, network, externalWrite");
});

test("the ceiling check is a subset test", () => {
  expect(ceilingAllows(PRESETS.supervised, PRESETS.edit)).toBe(true);
  expect(ceilingAllows(PRESETS.supervised, PRESETS.supervised)).toBe(true);
  expect(ceilingAllows(PRESETS.supervised, PRESETS.autonomous)).toBe(false);
  expect(ceilingAllows(PRESETS.edit, { ...PRESETS.observe, externalWrite: true })).toBe(false);
});

test("every default is finite and cascades by layer", () => {
  expect(Number.isFinite(SHIPPED_DEFAULTS.budgetCeilingCents)).toBe(true);
  expect(Number.isFinite(SHIPPED_DEFAULTS.expiryMs)).toBe(true);
  expect(Number.isFinite(SHIPPED_DEFAULTS.maxWriteRuns)).toBe(true);
  const base = resolveTerms({}, env, 100);
  if (!base.ok) throw new Error("unexpected refusal");
  expect(base.terms.budgetCeilingCents).toEqual({ value: 500, layer: "shipped-default" });
  expect(base.terms.expiresAt.value).toBe(100 + 24 * HOUR);
  const r = resolveTerms(
    {
      orgPolicy: { maxWriteRuns: 4 },
      person: { maxWriteRuns: 2, budgetCeilingCents: 300 },
      oneRun: { budgetCeilingCents: 200 },
    },
    env,
    0,
  );
  if (!r.ok) throw new Error("unexpected refusal");
  expect(r.terms.budgetCeilingCents).toEqual({ value: 200, layer: "one-run" });
  expect(r.terms.maxWriteRuns).toEqual({ value: 2, layer: "person" });
});

test("an out-of-envelope value is refused with the term named, never clamped", () => {
  const refused = (oneRun: object) => {
    const r = resolveTerms({ oneRun }, env, 0);
    return r.ok ? null : r.refusal.term;
  };
  expect(refused({ budgetCeilingCents: 1001 })).toBe("budgetCeilingCents");
  expect(refused({ expiresAt: 49 * HOUR })).toBe("expiresAt");
  expect(refused({ expiresAt: Infinity })).toBe("expiresAt");
  expect(refused({ maxWriteRuns: 6 })).toBe("maxWriteRuns");
  expect(refused({ bits: PRESETS.autonomous })).toBe("bits");
  expect(refused({ model: { allow: ["m3"], chosen: "m3" } })).toBe("model");
  expect(refused({ model: { allow: ["m1"], chosen: "m2" } })).toBe("model");
});

test("narrowing is accepted for each term", () => {
  const t = terms();
  expect(checkNarrowing(t, "budgetCeilingCents", 100).ok).toBe(true);
  expect(checkNarrowing(t, "expiresAt", t.expiresAt.value - 1).ok).toBe(true);
  expect(checkNarrowing(t, "bits", PRESETS.edit).ok).toBe(true);
  expect(checkNarrowing(t, "maxWriteRuns", 1).ok).toBe(true);
  expect(checkNarrowing(t, "model", { allow: ["m1"], chosen: "m1" }).ok).toBe(true);
  const applied = applyNarrowing(t, "budgetCeilingCents", 100);
  expect(applied.ok && applied.terms.budgetCeilingCents).toEqual({ value: 100, layer: "shipped-default" });
  expect(t.budgetCeilingCents.value).toBe(500);
});

test("widening is refused for each term", () => {
  const t = terms();
  expect(checkNarrowing(t, "budgetCeilingCents", 501).ok).toBe(false);
  expect(checkNarrowing(t, "expiresAt", t.expiresAt.value + 1).ok).toBe(false);
  expect(checkNarrowing(t, "bits", PRESETS.autonomous).ok).toBe(false);
  expect(checkNarrowing(t, "maxWriteRuns", 4).ok).toBe(false);
  expect(checkNarrowing(t, "model", { allow: ["m1", "m3"], chosen: "m1" }).ok).toBe(false);
  expect(checkNarrowing(t, "budgetCeilingCents", Infinity).ok).toBe(false);
});

test("the lifecycle table allows only the drawn transitions", () => {
  const legal: [DelegationStatus, Action, DelegationStatus][] = [
    ["draft", "confirm", "granted"],
    ["draft", "retract", "retracted"],
    ["granted", "park", "parked"],
    ["granted", "supersede", "superseded"],
    ["granted", "expire", "expired"],
    ["granted", "retract", "retracted"],
    ["parked", "clear", "granted"],
    ["parked", "supersede", "superseded"],
    ["parked", "expire", "expired"],
    ["parked", "retract", "retracted"],
  ];
  const statuses: DelegationStatus[] = ["draft", "granted", "parked", "superseded", "retracted", "expired"];
  const actions = Object.keys(EVENT_FOR) as Action[];
  for (const from of statuses) {
    for (const action of actions) {
      const want = legal.find((l) => l[0] === from && l[1] === action)?.[2] ?? null;
      expect(transition(from, action)).toBe(want);
    }
  }
  expect(statuses.filter(isTerminal)).toEqual(["superseded", "retracted", "expired"]);
  expect(statuses.filter(acceptsNewRuns)).toEqual(["granted"]);
});

test("expiry fails closed at expiresAt exactly", () => {
  expect(isExpired(99, 100)).toBe(false);
  expect(isExpired(100, 100)).toBe(true);
});
