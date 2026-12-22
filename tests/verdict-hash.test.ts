import { expect, test } from "bun:test";
import type { VerdictId } from "@/core/verdict/ids.ts";
import type { VerdictRecord } from "@/core/verdict/record.ts";
import { verdictContentHash } from "@/core/verdict/hash.ts";
import type { Finding } from "@/core/verdict/types.ts";
import { producer, record } from "./verdict-fixture.ts";

test("the hash ignores id", () => {
  expect(verdictContentHash(record({ id: "vrd_2" as VerdictId }))).toBe(verdictContentHash(record()));
});

test("the hash is stable under key order", () => {
  const r = record();
  const shuffled = Object.fromEntries(Object.entries(r).reverse()) as typeof r;
  expect(verdictContentHash(shuffled)).toBe(verdictContentHash(r));
});

test("an absent optional hashes as null, and a set one changes the hash", () => {
  const base = verdictContentHash(record());
  expect(verdictContentHash(record({ pullRequest: undefined }))).toBe(base);
  expect(verdictContentHash(record({ pullRequest: "1" }))).not.toBe(base);
});

test("a stray field on the object is not hashed", () => {
  const extra = { ...record(), stray: "finding text" } as ReturnType<typeof record>;
  expect(verdictContentHash(extra)).toBe(verdictContentHash(record()));
});

/** evidenceChanges is one record change per evidence sub-field. */
function evidenceChanges(): object[] {
  const entry = { kind: "review", pointer: "ws_rev", grade: 2, stoppedAt: "read the diff", checks: ["ci"] };
  const control = { mutation: "m", observedFailure: "f" };
  const variants = [
    { kind: "ci" },
    { pointer: "other" },
    { grade: 3 },
    { stoppedAt: "else" },
    { checks: [] },
    { formal: { trust: "a" } },
    { negativeControl: control },
    { negativeControl: { ...control, mutation: "m2" } },
    { negativeControl: { ...control, observedFailure: "f2" } },
  ];
  return variants.map((v) => ({ evidence: [{ ...entry, ...v }] }));
}

test("changing any one field changes the hash", () => {
  const base = verdictContentHash(record());
  const top: Record<Exclude<keyof VerdictRecord, "id">, object> = {
    org: { org: "o" },
    workItem: { workItem: "w" },
    pullRequest: { pullRequest: "1" },
    workItemRef: { workItemRef: "w" },
    changeRef: { changeRef: "c" },
    delegationId: { delegationId: "d" },
    patchIdentity: { patchIdentity: null },
    headSha: { headSha: "x" },
    baseSha: { baseSha: "x" },
    gitPatchId: { gitPatchId: "g" },
    definitionHash: { definitionHash: "d" },
    checkpointId: { checkpointId: "c" },
    supersedes: { supersedes: "vrd_0" },
    carry: { carry: { fromVerdict: "vrd_0", oldHead: "a", newHead: "b", oldBase: "c", newBase: "d" } },
    authorRunId: { authorRunId: "ws_x" },
    authorAgentProfile: { authorAgentProfile: "x" },
    authorPersonProfile: { authorPersonProfile: "prof_x" },
    verifier: { verifier: producer({ outputHash: "x" }) },
    countersignerProfile: { countersignerProfile: "prof_c" },
    sameFamily: { sameFamily: "unknown" },
    status: { status: "fail" },
    inconclusiveReason: { inconclusiveReason: "needs_person" },
    findings: { findings: [{ severity: "nit" }] },
    findingTotals: { findingTotals: { blocking: 0, minor: 0, nit: 1 } },
    checks: { checks: [] },
    coverage: { coverage: { covers: [], syncHash: "s", syncBase: "b" } },
    evidence: { evidence: [] },
    requirement: { requirement: { minGrade: 3, coverage: "every_changed_path", negativeControlFor: [] } },
    recordedAt: { recordedAt: 2 },
  };
  const nested = [
    { verifier: producer({ kind: "human" }) },
    { verifier: producer({ agentProfile: "x" as never }) },
    { verifier: producer({ personProfile: null }) },
    { verifier: producer({ runId: "ws_other" }) },
    { verifier: producer({ placement: "local" }) },
    { verifier: producer({ family: "f" }) },
    { verifier: producer({ harness: "h" }) },
    { findings: [{ severity: "minor" }] },
    { findings: [{ severity: "nit", path: "a.ts" }] },
    { findings: [{ severity: "nit", line: 3 }] },
    { findings: [{ severity: "nit", textHash: "t" }] },
    { coverage: { covers: ["a.ts"], syncHash: "other", syncBase: "b" } },
    { coverage: { covers: ["a.ts"], syncHash: "s", syncBase: "other" } },
    { requirement: { minGrade: 2, coverage: { paths: ["a.ts"] }, negativeControlFor: [] } },
    { requirement: { minGrade: 2, coverage: "every_changed_path", negativeControlFor: ["ci"] } },
    ...evidenceChanges(),
  ];
  for (const change of [...Object.values(top), ...nested]) {
    expect(verdictContentHash({ ...record(), ...change } as ReturnType<typeof record>)).not.toBe(base);
  }
});

test("a Finding can hold only metadata and a hash, never text", () => {
  const allowed: Record<keyof Finding, true> = { severity: true, path: true, line: true, textHash: true };
  expect(Object.keys(allowed).sort()).toEqual(["line", "path", "severity", "textHash"]);
});
