import { expect, test } from "bun:test";
import type { VerdictId } from "@/core/verdict/ids.ts";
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

test("changing any one field changes the hash", () => {
  const base = verdictContentHash(record());
  const changes = [
    { org: "o" },
    { workItem: "w" },
    { delegationId: "d" },
    { patchIdentity: null },
    { headSha: "x" },
    { baseSha: "x" },
    { gitPatchId: "g" },
    { definitionHash: "d" },
    { checkpointId: "c" },
    { supersedes: "vrd_0" },
    { authorRunId: "ws_x" },
    { authorAgentProfile: "x" },
    { authorPersonProfile: "prof_x" },
    { verifier: producer({ outputHash: "x" }) },
    { verifier: producer({ placement: "local" }) },
    { countersignerProfile: "prof_c" },
    { sameFamily: "unknown" },
    { status: "fail" },
    { inconclusiveReason: "needs_person" },
    { findings: [{ severity: "nit" }] },
    { findingTotals: { blocking: 0, minor: 0, nit: 1 } },
    { checks: [] },
    { coverage: { covers: [], syncHash: "s", syncBase: "b" } },
    { evidence: [] },
    { requirement: { minGrade: 3, coverage: "every_changed_path", negativeControlFor: [] } },
    { recordedAt: 2 },
  ];
  for (const change of changes) {
    expect(verdictContentHash({ ...record(), ...change } as ReturnType<typeof record>)).not.toBe(base);
  }
});

test("a Finding can hold only metadata and a hash, never text", () => {
  const allowed: Record<keyof Finding, true> = { severity: true, path: true, line: true, textHash: true };
  expect(Object.keys(allowed).sort()).toEqual(["line", "path", "severity", "textHash"]);
});
